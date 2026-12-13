// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from "bun:test";
import { createServer } from "node:net";
import { MemoryStore } from "../v2/hub.ts";
import { encodeUsbPacket, USB_PKT, UsbPacketDecoder, UsbPortBridge, type SerialPortStream } from "../v2/usb-serial.ts";

class MockSerialPort implements SerialPortStream {
  readonly path = "/dev/mock-ttyACM";
  readonly written: Uint8Array[] = [];
  private dataHandler: ((chunk: Uint8Array) => void) | null = null;
  private closeHandler: ((reason?: string) => void) | null = null;
  closed = false;

  onData(handler: (chunk: Uint8Array) => void): void {
    this.dataHandler = handler;
  }
  onClose(handler: (reason?: string) => void): void {
    this.closeHandler = handler;
  }
  write(bytes: Uint8Array): boolean {
    if (this.closed) return false;
    this.written.push(bytes.slice());
    return true;
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.closeHandler?.("closed");
  }
  feed(chunk: Uint8Array): void {
    this.dataHandler?.(chunk);
  }
}

describe("USB Serial/JTAG Pocket Link 2 carrier", () => {
  test("demuxes framed packets from interleaved UTF-8 console logs", () => {
    const log1 = new TextEncoder().encode("I (1234) pocketjs_tab5: booted in 889.5 ms\r\n");
    const payload = new TextEncoder().encode('{"state":"unpaired"}');
    const pkt = encodeUsbPacket(USB_PKT.hello, payload);
    const log2 = new TextEncoder().encode("W (1235) wifi: disconnected\r\n");
    const combined = new Uint8Array(log1.length + pkt.length + log2.length);
    combined.set(log1, 0);
    combined.set(pkt, log1.length);
    combined.set(log2, log1.length + pkt.length);

    const decoder = new UsbPacketDecoder();
    const out: Array<{ type: number; payload: Uint8Array }> = [];
    // Feed in small irregular slices to test streaming state machine
    for (let i = 0; i < combined.length; i += 7) {
      decoder.push(combined.subarray(i, i + 7), (p) => out.push(p));
    }
    expect(out.length).toBe(1);
    expect(out[0]!.type).toBe(USB_PKT.hello);
    expect(new TextDecoder().decode(out[0]!.payload)).toBe('{"state":"unpaired"}');
  });

  test("rejects corrupted CRC frames", () => {
    const pkt = encodeUsbPacket(USB_PKT.attach);
    pkt[pkt.length - 1] ^= 0xff;
    const decoder = new UsbPacketDecoder();
    const out: unknown[] = [];
    decoder.push(pkt, (p) => out.push(p));
    expect(out.length).toBe(0);
  });

  test("auto-pairs an unpaired Tab5 on HELLO and bridges TCP OPEN/DATA/CLOSE", async () => {
    const echoServer = createServer((socket) => {
      socket.on("data", (chunk) => socket.write(chunk));
    });
    await new Promise<void>((done) => echoServer.listen(0, "127.0.0.1", () => done()));
    const hubPort = (echoServer.address() as { port: number }).port;

    const store = new MemoryStore("0123456789abcdef");
    const port = new MockSerialPort();
    const bridge = new UsbPortBridge({ port, store, hubName: "omarchy-laptop", hubPort, passiveProbe: true });

    // Passive probe writes nothing until a valid HELLO arrives
    expect(port.written.length).toBe(0);

    const deviceId = "fedcba9876543210";
    const hello = JSON.stringify({
      state: "unpaired",
      device: { id: deviceId, name: "Tab5", model: "M5Stack Tab5" },
      paired: [],
    });
    port.feed(encodeUsbPacket(USB_PKT.hello, new TextEncoder().encode(hello)));

    // Verify store has new device record and PAIR + ATTACH + BEACON packets were emitted
    const rec = store.get(deviceId);
    expect(rec).toBeDefined();
    expect(rec?.key.length).toBe(64);

    const decoded: Array<{ type: number; payload: Uint8Array }> = [];
    const rx = new UsbPacketDecoder();
    for (const chunk of port.written) rx.push(chunk, (p) => decoded.push(p));
    expect(decoded.some((p) => p.type === USB_PKT.attach)).toBe(true);
    expect(decoded.some((p) => p.type === USB_PKT.beacon)).toBe(true);
    const pairPkt = decoded.find((p) => p.type === USB_PKT.pair);
    expect(pairPkt).toBeDefined();
    const pairJson = JSON.parse(new TextDecoder().decode(pairPkt!.payload));
    expect(pairJson.id).toBe("0123456789abcdef");
    expect(pairJson.key).toBe(rec!.key);
    expect(pairJson.name).toBe("omarchy-laptop");

    // Simulate Tab5 opening connection 1 and sending data
    port.written.length = 0;
    const openPayload = new Uint8Array([1, 0x00, 0x20, 0x00, 0x00]); // conn 1, window 8192
    port.feed(encodeUsbPacket(USB_PKT.open, openPayload));
    const msg = new TextEncoder().encode("hello-pocket-link-2");
    const dataPayload = new Uint8Array(1 + msg.length);
    dataPayload[0] = 1;
    dataPayload.set(msg, 1);
    port.feed(encodeUsbPacket(USB_PKT.data, dataPayload));

    await new Promise((r) => setTimeout(r, 80));

    const echoed: Array<{ type: number; payload: Uint8Array }> = [];
    for (const chunk of port.written) rx.push(chunk, (p) => echoed.push(p));
    const dataReply = echoed.find((p) => p.type === USB_PKT.data);
    expect(dataReply).toBeDefined();
    expect(dataReply!.payload[0]).toBe(1);
    expect(new TextDecoder().decode(dataReply!.payload.subarray(1))).toBe("hello-pocket-link-2");

    bridge.stop();
    echoServer.close();
  });
});
