// SPDX-License-Identifier: GPL-3.0-or-later
// USB-C Serial/JTAG carrier for Pocket Link 2 (M5Stack Tab5 usb_link.c).
//
// The Tab5's USB-C port is the ESP32-P4's USB Serial/JTAG controller (USB
// 303a:1001), one CDC-ACM line that carries both console logs and framed
// Pocket Link 2 packets (`F5 50 type len16 payload crc16`).
//
// This module runs beside a LinkHub TCP server on Linux or macOS:
//   - Discovers attached Tab5 USB ports (`auto`) by passively listening for
//     CRC-checked `HELLO` packets so other Espressif boards are never touched.
//   - Auto-pairs an unpaired Tab5 over the cable (`PAIR` with 127.0.0.1:8628)
//     and sends the Hub's 64-byte Link 2 beacon (`BEACON`) every second.
//   - Bridges `OPEN`/`DATA`/`CREDIT`/`CLOSE` packets to 127.0.0.1:<hubPort>.

import { spawnSync } from "node:child_process";
import { closeSync, constants, createReadStream, existsSync, openSync, readdirSync, realpathSync, writeSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { LINK2_PORT } from "../../runtime/spec/link2.ts";
import type { HubStore } from "./hub.ts";
import { encodeBeacon, isLinkId, newKey } from "./protocol.ts";

export const USB_MAX_PAYLOAD = 2048;
export const USB_DEFAULT_WINDOW = 8192;

export const USB_PKT = {
  hello: 0x01,
  attach: 0x02,
  open: 0x10,
  data: 0x11,
  close: 0x12,
  credit: 0x13,
  pair: 0x20,
  beacon: 0x21,
} as const;

export function usbCrc16(bytes: Uint8Array, initial = 0xffff): number {
  let crc = initial;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i]! << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/** Encode one `F5 50` framed packet. */
export function encodeUsbPacket(type: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  if (payload.length > USB_MAX_PAYLOAD) {
    throw new Error(`usb packet payload ${payload.length} exceeds ${USB_MAX_PAYLOAD}`);
  }
  const out = new Uint8Array(5 + payload.length + 2);
  out[0] = 0xf5;
  out[1] = 0x50;
  out[2] = type & 0xff;
  out[3] = payload.length & 0xff;
  out[4] = (payload.length >> 8) & 0xff;
  out.set(payload, 5);
  const crc = usbCrc16(out.subarray(2, 5 + payload.length));
  out[5 + payload.length] = crc & 0xff;
  out[6 + payload.length] = (crc >> 8) & 0xff;
  return out;
}

export interface UsbPacket {
  type: number;
  payload: Uint8Array;
}

/** Streaming demuxer: emits valid CRC-checked `F5 50` packets and ignores
 *  interleaved UTF-8 console logs. */
export class UsbPacketDecoder {
  private state: "f5" | "50" | "type" | "len0" | "len1" | "body" = "f5";
  private type = 0;
  private length = 0;
  private body = new Uint8Array(USB_MAX_PAYLOAD + 2);
  private got = 0;

  push(chunk: Uint8Array, onPacket: (packet: UsbPacket) => void): void {
    for (let i = 0; i < chunk.length; i += 1) {
      const b = chunk[i]!;
      switch (this.state) {
        case "f5":
          if (b === 0xf5) this.state = "50";
          break;
        case "50":
          this.state = b === 0x50 ? "type" : b === 0xf5 ? "50" : "f5";
          break;
        case "type":
          this.type = b;
          this.state = "len0";
          break;
        case "len0":
          this.length = b;
          this.state = "len1";
          break;
        case "len1":
          this.length |= b << 8;
          this.got = 0;
          this.state = this.length > USB_MAX_PAYLOAD ? "f5" : "body";
          break;
        case "body":
          this.body[this.got++] = b;
          if (this.got === this.length + 2) {
            const head = new Uint8Array([this.type, this.length & 0xff, (this.length >> 8) & 0xff]);
            const crc = usbCrc16(this.body.subarray(0, this.length), usbCrc16(head));
            const wire = this.body[this.length]! | (this.body[this.length + 1]! << 8);
            if (wire === crc) {
              onPacket({ type: this.type, payload: this.body.slice(0, this.length) });
            }
            this.state = "f5";
          }
          break;
      }
    }
  }
}

export interface SerialPortStream {
  readonly path: string;
  onData(handler: (chunk: Uint8Array) => void): void;
  onClose(handler: (reason?: string) => void): void;
  write(bytes: Uint8Array): boolean;
  close(): void;
}

/** Configure a CDC-ACM serial port in raw mode without toggling modem control
 *  lines on close (`-hupcl`), so ESP32-P4 is never reset when opening/closing. */
function configureSerialPort(path: string): boolean {
  const flag = process.platform === "darwin" ? "-f" : "-F";
  const result = spawnSync("stty", [
    flag,
    path,
    "115200",
    "cs8",
    "-cstopb",
    "-parenb",
    "-crtscts",
    "clocal",
    "cread",
    "raw",
    "-echo",
    "-echoe",
    "-echok",
    "-echoctl",
    "-echoke",
    "-ixon",
    "-ixoff",
    "-hupcl",
    "min",
    "1",
    "time",
    "0",
  ]);
  return result.status === 0;
}

export function openSerialPort(path: string): SerialPortStream {
  if (!configureSerialPort(path)) {
    throw new Error(`stty failed for ${path}`);
  }
  const fd = openSync(path, constants.O_RDWR | constants.O_NOCTTY);
  const stream = createReadStream(path, { fd, autoClose: false, highWaterMark: 4096 });
  let closed = false;
  let closeHandler: ((reason?: string) => void) | null = null;

  const finish = (reason?: string) => {
    if (closed) return;
    closed = true;
    try {
      stream.destroy();
    } catch {}
    try {
      closeSync(fd);
    } catch {}
    closeHandler?.(reason);
  };

  stream.on("error", (err) => finish(err.message));
  stream.on("end", () => finish("eof"));
  stream.on("close", () => finish());

  return {
    path,
    onData(handler) {
      stream.on("data", (chunk: Buffer | string) => {
        if (closed) return;
        handler(typeof chunk === "string" ? Buffer.from(chunk) : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      });
    },
    onClose(handler) {
      closeHandler = handler;
    },
    write(bytes) {
      if (closed) return false;
      try {
        let offset = 0;
        while (offset < bytes.length) {
          const written = writeSync(fd, bytes, offset, bytes.length - offset);
          if (written <= 0) {
            finish("write returned 0");
            return false;
          }
          offset += written;
        }
        return true;
      } catch (err) {
        finish(err instanceof Error ? err.message : String(err));
        return false;
      }
    },
    close() {
      finish();
    },
  };
}

/** Candidate Espressif USB Serial/JTAG device paths on Linux or macOS. */
export function discoverEspressifPorts(): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  if (process.platform === "linux") {
    const byId = "/dev/serial/by-id";
    if (existsSync(byId)) {
      for (const entry of readdirSync(byId).sort()) {
        if (!/espressif.*usb_jtag/i.test(entry)) continue;
        const full = join(byId, entry);
        try {
          const real = realpathSync(full);
          if (seen.has(real)) continue;
          seen.add(real);
          out.push(full);
        } catch {}
      }
      return out;
    }
    for (const entry of readdirSync("/dev").sort()) {
      if (!/^ttyACM\d+$/.test(entry)) continue;
      out.push(join("/dev", entry));
    }
    return out;
  }
  if (process.platform === "darwin") {
    for (const entry of readdirSync("/dev").sort()) {
      if (!/^cu\.usbmodem/.test(entry)) continue;
      out.push(join("/dev", entry));
    }
  }
  return out;
}

interface HelloStatus {
  state?: string;
  device?: { id?: string; name?: string; model?: string };
  paired?: Array<{ id?: string; name?: string }>;
}

export interface UsbPortBridgeOptions {
  port: SerialPortStream;
  store: HubStore;
  hubName: string;
  hubPort: number;
  /** When true, wait for a valid HELLO before sending ATTACH/BEACON/PAIR so
   *  non-PocketShell ESP32 devices on other ports are never written to. */
  passiveProbe?: boolean;
  probeTimeoutMs?: number;
  log?: (line: string) => void;
  onDetach?: (reason: string, confirmed: boolean) => void;
}

/** Bridges one Tab5 USB-C Serial/JTAG port to the local LinkHub TCP server. */
export class UsbPortBridge {
  private readonly decoder = new UsbPacketDecoder();
  private readonly port: SerialPortStream;
  private readonly store: HubStore;
  private readonly hubName: string;
  private readonly hubPort: number;
  private readonly log: (line: string) => void;
  private readonly onDetach?: (reason: string, confirmed: boolean) => void;

  private confirmed = false;
  private closed = false;
  private lastPairSent = 0;
  private keepalive: ReturnType<typeof setInterval> | null = null;
  private probeTimer: ReturnType<typeof setTimeout> | null = null;

  private connId = -1;
  private socket: Socket | null = null;
  private credit = 0;
  private pending: Uint8Array[] = [];

  constructor(options: UsbPortBridgeOptions) {
    this.port = options.port;
    this.store = options.store;
    this.hubName = options.hubName;
    this.hubPort = options.hubPort;
    this.log = options.log ?? (() => {});
    this.onDetach = options.onDetach;

    this.port.onData((chunk) => {
      this.decoder.push(chunk, (pkt) => this.handlePacket(pkt));
    });
    this.port.onClose((reason) => {
      this.stop(reason ?? "port closed");
    });

    if (options.passiveProbe) {
      const timeout = options.probeTimeoutMs ?? 2500;
      this.probeTimer = setTimeout(() => {
        if (!this.confirmed && !this.closed) {
          this.stop("no Tab5 usb_link HELLO");
        }
      }, timeout);
    } else {
      this.activate();
    }
  }

  private activate(): void {
    if (this.confirmed || this.closed) return;
    this.confirmed = true;
    if (this.probeTimer !== null) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
    this.log(`usb: attached ${this.port.path}`);
    this.sendKeepalive();
    this.keepalive = setInterval(() => this.sendKeepalive(), 1000);
  }

  private sendKeepalive(): void {
    if (this.closed) return;
    this.port.write(encodeUsbPacket(USB_PKT.attach));
    const beacon = encodeBeacon({
      port: LINK2_PORT,
      companion: this.store.id,
      name: this.hubName,
    });
    this.port.write(encodeUsbPacket(USB_PKT.beacon, beacon));
  }

  private handlePacket(pkt: UsbPacket): void {
    if (this.closed) return;
    switch (pkt.type) {
      case USB_PKT.hello:
        this.handleHello(pkt.payload);
        break;
      case USB_PKT.open:
        this.handleOpen(pkt.payload);
        break;
      case USB_PKT.data:
        this.handleData(pkt.payload);
        break;
      case USB_PKT.close:
        this.handleClose(pkt.payload);
        break;
      case USB_PKT.credit:
        this.handleCredit(pkt.payload);
        break;
    }
  }

  private handleHello(payload: Uint8Array): void {
    let status: HelloStatus;
    try {
      status = JSON.parse(new TextDecoder().decode(payload)) as HelloStatus;
    } catch {
      return;
    }
    const deviceId = status.device?.id;
    if (!isLinkId(deviceId)) return;

    if (!this.confirmed) this.activate();

    const pairedOnDevice = Array.isArray(status.paired) && status.paired.some((entry) => entry?.id === this.store.id);
    const existing = this.store.get(deviceId);
    const now = Date.now();

    if ((!pairedOnDevice || !existing || !existing.key) && now - this.lastPairSent >= 3000) {
      this.lastPairSent = now;
      const key = existing?.key || newKey();
      this.store.put({
        id: deviceId,
        key,
        name: status.device?.name || existing?.name || "M5Stack Tab5",
        model: status.device?.model || existing?.model || "M5Stack Tab5",
        target: existing?.target || "tab5-home",
        hostAbi: existing?.hostAbi ?? 0,
        lastAddress: "127.0.0.1",
        lastSeen: now,
      });
      const pairJson = JSON.stringify({
        id: this.store.id,
        key,
        name: this.hubName,
        port: LINK2_PORT,
      });
      this.log(`usb: pairing ${deviceId} "${status.device?.name || "Tab5"}" over ${this.port.path}`);
      this.port.write(encodeUsbPacket(USB_PKT.pair, new TextEncoder().encode(pairJson)));
      this.sendKeepalive();
    }
  }

  private closeSocket(tellDevice: boolean): void {
    const id = this.connId;
    const sock = this.socket;
    this.connId = -1;
    this.socket = null;
    this.credit = 0;
    this.pending = [];
    if (sock !== null) {
      sock.removeAllListeners();
      sock.destroy();
    }
    if (tellDevice && id >= 0 && !this.closed) {
      this.port.write(encodeUsbPacket(USB_PKT.close, new Uint8Array([id])));
    }
  }

  private handleOpen(payload: Uint8Array): void {
    if (payload.length < 1) return;
    const id = payload[0]!;
    const window =
      payload.length >= 5
        ? new DataView(payload.buffer, payload.byteOffset + 1, 4).getUint32(0, true)
        : USB_DEFAULT_WINDOW;
    this.closeSocket(false);
    this.connId = id;
    this.credit = window > 0 ? window : USB_DEFAULT_WINDOW;
    this.pending = [];

    const sock = connect({ host: "127.0.0.1", port: this.hubPort });
    sock.setNoDelay(true);
    this.socket = sock;

    sock.on("data", (chunk: Buffer) => {
      if (this.socket !== sock) return;
      this.pending.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      this.drain();
    });
    sock.on("error", () => {
      if (this.socket === sock) this.closeSocket(true);
    });
    sock.on("close", () => {
      if (this.socket === sock) this.closeSocket(true);
    });
  }

  private drain(): void {
    const sock = this.socket;
    if (sock === null || this.connId < 0 || this.closed) return;
    const maxChunk = USB_MAX_PAYLOAD - 1;
    while (this.pending.length > 0 && this.credit > 0) {
      const head = this.pending[0]!;
      const take = Math.min(head.length, this.credit, maxChunk);
      const body = new Uint8Array(1 + take);
      body[0] = this.connId;
      body.set(head.subarray(0, take), 1);
      if (!this.port.write(encodeUsbPacket(USB_PKT.data, body))) {
        this.closeSocket(false);
        return;
      }
      this.credit -= take;
      if (take === head.length) this.pending.shift();
      else this.pending[0] = head.subarray(take);
    }
    if (this.pending.length > 0 && this.credit === 0) {
      sock.pause();
    } else if (this.credit > 0) {
      sock.resume();
    }
  }

  private handleData(payload: Uint8Array): void {
    if (payload.length < 2 || payload[0] !== this.connId || this.socket === null) return;
    this.socket.write(payload.subarray(1));
  }

  private handleClose(payload: Uint8Array): void {
    if (payload.length < 1 || payload[0] !== this.connId) return;
    this.closeSocket(false);
  }

  private handleCredit(payload: Uint8Array): void {
    if (payload.length < 5 || payload[0] !== this.connId) return;
    const grant = new DataView(payload.buffer, payload.byteOffset + 1, 4).getUint32(0, true);
    this.credit += grant;
    this.drain();
  }

  stop(reason = "stopped"): void {
    if (this.closed) return;
    const wasConfirmed = this.confirmed;
    this.closed = true;
    if (this.probeTimer !== null) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
    if (this.keepalive !== null) {
      clearInterval(this.keepalive);
      this.keepalive = null;
    }
    this.closeSocket(false);
    this.port.close();
    if (wasConfirmed) this.log(`usb: detached ${this.port.path} (${reason})`);
    this.onDetach?.(reason, wasConfirmed);
  }
}

export interface UsbWatcherOptions {
  /** "auto" to watch every Espressif USB Serial/JTAG port passively, or one
   *  or more explicit device paths (e.g. /dev/ttyACM3). */
  targets: string[];
  store: HubStore;
  hubName: string;
  hubPort: number;
  log?: (line: string) => void;
}

/** Watches USB-C ports and bridges every attached Tab5 to the running LinkHub. */
export class UsbLinkWatcher {
  private readonly auto: boolean;
  private readonly explicit: string[];
  private readonly store: HubStore;
  private readonly hubName: string;
  private readonly hubPort: number;
  private readonly log: (line: string) => void;

  private readonly active = new Map<string, UsbPortBridge>();
  private readonly backoffUntil = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(options: UsbWatcherOptions) {
    this.auto = options.targets.includes("auto");
    this.explicit = options.targets.filter((target) => target !== "auto");
    this.store = options.store;
    this.hubName = options.hubName;
    this.hubPort = options.hubPort;
    this.log = options.log ?? (() => {});
  }

  start(): void {
    if (this.timer !== null || this.stopped) return;
    this.scan();
    this.timer = setInterval(() => this.scan(), 2000);
  }

  private scan(): void {
    if (this.stopped) return;
    const now = Date.now();
    const candidates = new Map<string, boolean>(); // path -> passiveProbe
    for (const path of this.explicit) {
      if (existsSync(path)) candidates.set(path, false);
    }
    if (this.auto) {
      for (const path of discoverEspressifPorts()) {
        if (!candidates.has(path)) candidates.set(path, true);
      }
    }
    for (const [path, passiveProbe] of candidates) {
      let key = path;
      try {
        key = realpathSync(path);
      } catch {}
      if (this.active.has(key)) continue;
      if ((this.backoffUntil.get(key) ?? 0) > now) continue;

      let stream: SerialPortStream;
      try {
        stream = openSerialPort(path);
      } catch {
        this.backoffUntil.set(key, now + 5000);
        continue;
      }
      const bridge = new UsbPortBridge({
        port: stream,
        store: this.store,
        hubName: this.hubName,
        hubPort: this.hubPort,
        passiveProbe,
        log: this.log,
        onDetach: (_reason, confirmed) => {
          if (this.active.get(key) === bridge) this.active.delete(key);
          // Back off longer for ports that did not speak Tab5 usb_link (e.g. other ESP32 boards).
          this.backoffUntil.set(key, Date.now() + (confirmed ? 2000 : 15000));
        },
      });
      this.active.set(key, bridge);
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const bridge of [...this.active.values()]) bridge.stop("watcher stopped");
    this.active.clear();
  }
}
