// SPDX-License-Identifier: GPL-3.0-or-later
// shells/3ds/shell/system.ts — the launcher's view of the console: installed apps (the
// launcher's app table), the Pocket Link, the Wi-Fi radio, the linked Mac's
// catalog, installs in flight (from the Mac or from a scanned install code),
// and the clock.
//
// Host state is polled, never pushed: link and Wi-Fi status are re-read every
// POLL_FRAMES frames and on every link event, and each signal only changes
// when the JSON it was read from changed, so an idle console re-renders
// nothing.

import { createSignal, type Accessor } from "solid-js";
import { getOps } from "@pocketjs/framework/host";
import { launchApp } from "@pocket-shell/runtime/launcher";
import { onFrame } from "@pocketjs/framework/lifecycle";
import {
  forgetCompanion,
  installApp,
  LINK_PAIRING,
  LINK_STATE,
  linkHost,
  linkStatus,
  onLinkEvent,
  pairCompanion,
  removeApp,
  requestCatalog,
  type LinkCatalogApp,
  type LinkStatus,
} from "@pocket-shell/runtime/link";
import {
  connectSavedNetwork,
  forgetNetwork,
  joinNetwork,
  scanNetworks,
  setWifiEnabled,
  wifiCanJoin,
  wifiHost,
  wifiStatus,
  type WifiStatus,
} from "@pocket-shell/runtime/wifi";
import { hostOffsetMinutes } from "@pocket-shell/runtime/clock";
import { DEFAULT_OFFSET } from "./clock.ts";
import { drawable } from "../../../ui/text.ts";

const POLL_FRAMES = 30;
/** While something is changing (a connection, a pairing), poll faster. */
const BUSY_POLL_FRAMES = 6;

export interface ShellApp {
  output: string;
  id: string;
  title: string;
  version: string;
  /** The package's footer hash, 16 hex digits. */
  hash: string;
  bytes: number;
}

export interface ShellTable {
  apps: ShellApp[];
  current: string;
  resume: string | null;
  launcher: string;
  lastError: { output: string; message: string } | null;
}

export interface Install {
  received: number;
  /** 0 while the size is unknown (a code's server has not sent a length). */
  bytes: number;
  error: string;
  done: boolean;
  /** The installed app's output name, once done. */
  output?: string;
}

// ---- installs from a code ------------------------------------------------------
//
// A web page that offers one package shows an install URI as a QR code. On a
// console that downloads apps by itself (the M5Stack Tab5), the firmware
// binds `globalThis.installer` into the launcher only: installUri(uri) starts
// a download and returns a request id (-1 when the URI does not parse or a
// download is already running), and poll() returns
// the install.progress, install.done and error events since the last call.
// Pocket Shell polls it every frame while an install runs. The URI format
// and the parser below follow
// programs/m5stack-tab5/components/pocket_system/README.md, "Installs from a
// code".

export const INSTALL_SCHEME = "pocketlink://install";
const INSTALL_URI_MAX = 400;
const INSTALL_URL_MAX = 200;
const INSTALL_APP_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,126}$/;
const INSTALL_SHA_RE = /^[0-9a-f]{64}$/;
const INSTALL_URL_RE = /^https?:\/\/[^\s#]+$/;

export interface InstallCode {
  app: string;
  /** SHA-256 of the package file, 64 lowercase hex digits. */
  sha256: string;
  /** Title to show before the package is read; may be empty. */
  title: string;
  url: string;
}

/** UTF-8 length without TextEncoder, which a guest realm may lack. */
function utf8Bytes(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** Whether a scanned code is an install URI (it may still be malformed). */
export function isInstallCode(text: string): boolean {
  return text.startsWith(`${INSTALL_SCHEME}?`);
}

/** Read an install URI: pocketlink://install?v=1&a=<app>&s=<sha256>[&n=<title>]&u=<url>,
 *  `u` last and verbatim. Null when it is not one. */
export function parseInstallCode(text: string): InstallCode | null {
  if (typeof text !== "string") return null;
  const uri = text.replace(/[\r\n ]+$/, "");
  const prefix = `${INSTALL_SCHEME}?`;
  if (utf8Bytes(uri) > INSTALL_URI_MAX || !uri.startsWith(prefix)) return null;
  const at = uri.indexOf("&u=");
  if (at < 0) return null;
  const url = uri.slice(at + 3);
  if (!INSTALL_URL_RE.test(url) || utf8Bytes(url) > INSTALL_URL_MAX) return null;
  let version = "", app = "", sha256 = "", title = "";
  for (const part of uri.slice(prefix.length, at).split("&")) {
    const eq = part.indexOf("=");
    if (eq !== 1) continue;
    const value = part.slice(2);
    if (part[0] === "v") version = value;
    else if (part[0] === "a") app = value;
    else if (part[0] === "s") sha256 = value;
    else if (part[0] === "n") {
      try {
        title = decodeURIComponent(value.replace(/\+/g, " "));
      } catch {
        title = ""; // the title is only shown; a malformed one is dropped
      }
    }
  }
  if (version !== "1" || !INSTALL_APP_RE.test(app) || !INSTALL_SHA_RE.test(sha256)) return null;
  return { app, sha256, title, url };
}

/** The server an install code downloads from: the address's host (and port). */
export function codeHost(url: string): string {
  const rest = url.slice(url.indexOf("://") + 3);
  const authority = rest.split(/[/?]/)[0] ?? "";
  return drawable(authority.slice(authority.lastIndexOf("@") + 1));
}

/** The launcher's installer namespace (programs/m5stack-tab5, the launcher
 *  only). */
interface InstallerOps {
  installUri(uri: string): number;
  poll(): string | undefined;
}

type InstallerEvent =
  | { t: "install.progress"; id: number; app: string; received: number; bytes: number }
  | { t: "install.done"; id: number; app: string; output: string }
  | { t: "error"; id: number; message: string };

/** globalThis.installer, when this console downloads apps by itself. */
function installerHost(): InstallerOps | null {
  const ns = (globalThis as { installer?: Partial<InstallerOps> }).installer;
  if (!ns || typeof ns !== "object") return null;
  return typeof ns.installUri === "function" && typeof ns.poll === "function" ? (ns as InstallerOps) : null;
}

interface PendingInstall {
  progress(received: number, bytes: number): void;
  done(output: string): void;
  fail(message: string): void;
}

/** Installs started through the installer, by request id. */
const pendingInstalls = new Map<number, PendingInstall>();

/** Read the installer's events and hand them to their installs. Called every
 *  frame; reads nothing while no install runs. */
function pumpInstaller(): void {
  if (pendingInstalls.size === 0) return;
  const raw = installerHost()?.poll();
  if (!raw) return;
  let events: InstallerEvent[];
  try {
    events = JSON.parse(raw) as InstallerEvent[];
  } catch {
    return;
  }
  if (!Array.isArray(events)) return;
  for (const event of events) {
    const pending = pendingInstalls.get(event?.id);
    if (!pending) continue;
    if (event.t === "install.progress") pending.progress(event.received ?? 0, event.bytes ?? 0);
    else if (event.t === "install.done") {
      pendingInstalls.delete(event.id);
      pending.done(event.output);
    } else if (event.t === "error") {
      pendingInstalls.delete(event.id);
      pending.fail(event.message);
    }
  }
}

/** Download and install the package an install URI names. Resolves with the
 *  app's output name. */
function installFromCode(uri: string, onProgress: (received: number, bytes: number) => void): Promise<string> {
  const installer = installerHost();
  if (!installer) return Promise.reject(new Error("This console cannot download apps"));
  if (!parseInstallCode(uri)) return Promise.reject(new Error("That is not an install code"));
  const id = installer.installUri(uri);
  if (id < 0) return Promise.reject(new Error("The download could not start"));
  return new Promise((resolve, reject) => {
    pendingInstalls.set(id, {
      progress: onProgress,
      done: resolve,
      fail: (message) => reject(new Error(message)),
    });
  });
}

/** A scanned install code waiting for Install, or installing. */
export interface CodeOffer extends InstallCode {
  uri: string;
  /** The server's host name, for the confirmation page. */
  host: string;
}

/** "120 KB of 1.2 MB", or "120 KB" while the size is unknown. */
export function progressText(install: Install): string {
  return install.bytes > 0 ? `${sizeText(install.received)} of ${sizeText(install.bytes)}` : sizeText(install.received);
}

export type CatalogState = "idle" | "loading" | "ready" | "error";

// ---- what the link offers ------------------------------------------------------
//
// The launcher builds against two generations of the guest's link. Pocket
// Link 1 (the Tab5's and the PSP's PocketJS) pairs by a code the console's
// camera reads. Pocket Link 2 (the 3DS program from PocketJS db995a4) has no
// pairing on the wire: Pocket Hub writes the pairing files onto the SD card
// through ftpd while it installs the program, and `link.pair` answers false
// (docs/POCKET-LINK.md §3, §12.2). `globalThis.link` keeps version
// 1's shape and names no version, so the launcher reads it from the status.

/** Whether this console's link pairs by a scanned code. A version 2 client's
 *  status carries `limit`, the payload limit it negotiates per connection
 *  (POCKET-LINK.md §4.4, devices/services/link2_guest.c); a version 1
 *  client's has no such field. A console without a link pairs with nothing. */
export function linkPairsByCode(): boolean {
  const raw = linkHost()?.status();
  if (typeof raw !== "string") return false;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    return !(parsed && typeof parsed === "object" && "limit" in parsed);
  } catch {
    return true;
  }
}

/** What the linked computer serves this console, from the link's feature
 *  list: a group is in use only when both ends name it (POCKET-LINK.md §6.1;
 *  version 1 gates catalog, install and net.stream the same way). A host that
 *  reports no features while linked says nothing either way, so both read as
 *  offered and the requests themselves answer. */
export function linkOffers(link: LinkStatus): { catalog: boolean; web: boolean } {
  if (link.state !== LINK_STATE.linked) return { catalog: false, web: false };
  const features = link.features;
  if (features.length === 0) return { catalog: true, web: true };
  return {
    catalog: features.includes("catalog"),
    web: features.includes("net.http") || features.includes("net.stream"),
  };
}

const sameJson = <T,>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b);

/** The 3DS app table as the host writes it, every field kept (the framework's
 *  appTable() keeps only apps/current/resume). Run-time strings are as the host draws them (ui/text.ts). */
export function readAppTable(): ShellTable {
  const empty: ShellTable = { apps: [], current: "", resume: null, launcher: "", lastError: null };
  const raw = getOps().appTable?.();
  if (!raw) return empty;
  try {
    const parsed = JSON.parse(raw) as Partial<ShellTable> & { apps?: Partial<ShellApp>[] };
    return {
      apps: (parsed.apps ?? [])
        .filter((app) => typeof app.output === "string" && app.output !== parsed.launcher)
        .map((app) => ({
          output: app.output!,
          id: app.id ?? app.output!,
          title: drawable(app.title ?? app.output!),
          version: drawable(app.version ?? ""),
          hash: app.hash ?? "",
          bytes: app.bytes ?? 0,
        })),
      current: parsed.current ?? "",
      resume: parsed.resume ?? null,
      launcher: parsed.launcher ?? "",
      lastError: parsed.lastError ? { output: parsed.lastError.output, message: drawable(parsed.lastError.message) } : null,
    };
  } catch {
    return empty;
  }
}

function readLink(): LinkStatus {
  const status = linkStatus();
  return {
    ...status,
    companion: status.companion ? { ...status.companion, name: drawable(status.companion.name) } : null,
    paired: status.paired.map((entry) => ({ ...entry, name: drawable(entry.name) })),
    device: { ...status.device, name: drawable(status.device.name), model: drawable(status.device.model) },
    error: drawable(status.error),
    // The clock moves on every read; the launcher keeps it apart as a skew
    // (below) so an unchanged link stays equal and nothing redraws for it.
    clock: null,
    // The code's time is kept in whole minutes for the same reason: the page
    // that shows it redraws when the minute changes, not at every poll.
    ...(status.pair
      ? {
          pair: {
            ...status.pair,
            leftMs: Math.ceil(status.pair.leftMs / 60_000) * 60_000,
            hubName: drawable(status.pair.hubName),
            error: drawable(status.pair.error),
            hubs: status.pair.hubs.map((hub) => ({ ...hub, name: drawable(hub.name) })),
          },
        }
      : {}),
  };
}

/** The Mac's clock as a whole-second skew from Date.now(), and its offset; on
 *  a console that knows its own time zone, its own clock and that offset. */
function readClock(): { skew: number; offset: number; mac: boolean } | null {
  const clock = linkStatus().clock;
  if (clock) return { skew: Math.round((clock.utc - Date.now()) / 1000) * 1000, offset: clock.offsetMinutes, mac: true };
  const offset = hostOffsetMinutes();
  return offset === null ? null : { skew: 0, offset, mac: false };
}

function readWifi(): WifiStatus | null {
  const status = wifiStatus();
  if (!status) return null;
  return {
    ...status,
    ssid: drawable(status.ssid),
    saved: status.saved.map((entry) => ({ ...entry, ssid: drawable(entry.ssid) })),
    error: drawable(status.error),
    ...(status.networks ? { networks: status.networks.map((network) => ({ ...network, ssid: drawable(network.ssid) })) } : {}),
  };
}

export interface ShellSystem {
  now: Accessor<number>;
  offset: Accessor<number>;
  /** True while the time comes from the paired Mac's clock. */
  macClock: Accessor<boolean>;
  /** True while the time zone is the console's own setting. */
  hostClock: Accessor<boolean>;
  setOffset(minutes: number): void;
  table: Accessor<ShellTable>;
  link: Accessor<LinkStatus>;
  hasLink: boolean;
  /** The link rides the USB share of the computer this console is plugged
   *  into (a PSP's): its companion keeps the link and streams media, with no
   *  catalog, no installs and no pairing. */
  tethered: boolean;
  /** The link pairs by a scanned code (Pocket Link 1). Without it Pocket Hub
   *  sets the console up from the computer (Pocket Link 2); read when drawn. */
  pairsByCode(): boolean;
  /** The console pairs by a code it shows (Pocket Link 2, PocketJS
   *  docs/POCKET-LINK.md §3.11): its host's link has `pairOpen`, and
   *  `link().pair` carries the code and the computers to choose from. Read
   *  when drawn. */
  showsPairCode(): boolean;
  /** Make a code and list the computers on the network. */
  pairOpen(): boolean;
  /** Ask the computer `hub` of that list: its Pocket Hub then takes the code. */
  pairAsk(hub: string): boolean;
  /** Drop the code. */
  pairClose(): void;
  wifi: Accessor<WifiStatus | null>;
  hasWifi: boolean;
  /** The host lets the launcher scan for, join and forget networks (a console
   *  whose launcher is its settings); otherwise it uses the saved slots only. */
  canJoin: boolean;
  catalog: Accessor<LinkCatalogApp[]>;
  catalogState: Accessor<CatalogState>;
  catalogError: Accessor<string>;
  installs: Accessor<Record<string, Install>>;
  /** The console installs from an install code by itself (the launcher's
   *  globalThis.installer); read when drawn. */
  canInstallCode(): boolean;
  /** The install code last scanned, shown by the confirmation page. */
  code: Accessor<CodeOffer | null>;
  /** Take a scanned install code; false when it does not parse. */
  offerCode(uri: string): boolean;
  /** Install the offered code's package; progress goes to installs()[app]. */
  installCode(): void;
  refresh(): void;
  loadCatalog(): void;
  install(app: LinkCatalogApp): void;
  remove(app: ShellApp): boolean;
  launch(output: string): boolean;
  pair(uri: string): boolean;
  forget(id: string): boolean;
  setWifi(on: boolean): void;
  connect(slot: number): void;
  scan(): void;
  join(ssid: string, passphrase: string): void;
  forgetNetwork(slot: number): void;
  /** True once since the link last became "linked". */
  linked: Accessor<boolean>;
}

export function createShellSystem(): ShellSystem {
  // Wall time: the paired Mac's clock once one has linked (the 3DS clock is
  // often unset), otherwise the console's own clock, which reads local time
  // as if it were UTC; the Time Zone page shifts only that fallback.
  const [tick, setTick] = createSignal(Date.now());
  const [manualOffset, setOffset] = createSignal(DEFAULT_OFFSET);
  const [table, setTable] = createSignal(readAppTable(), { equals: sameJson });
  const [link, setLink] = createSignal(readLink(), { equals: sameJson });
  const [clock, setClock] = createSignal(readClock(), { equals: sameJson });
  const [wifi, setWifiStatus] = createSignal(readWifi(), { equals: sameJson });
  const [catalog, setCatalog] = createSignal<LinkCatalogApp[]>([], { equals: sameJson });
  const [catalogState, setCatalogState] = createSignal<CatalogState>("idle");
  const [catalogError, setCatalogError] = createSignal("");
  const [installs, setInstalls] = createSignal<Record<string, Install>>({});
  const [code, setCode] = createSignal<CodeOffer | null>(null);
  const hasLink = linkHost() !== null;
  const tethered = hasLink && link().device.address === "usb";
  const hasWifi = wifiHost() !== null;
  const canJoin = wifiCanJoin();

  const refresh = () => {
    setLink(readLink());
    setClock(readClock());
    setWifiStatus(readWifi());
  };

  let catalogRequest = 0;
  const loadCatalog = () => {
    if (tethered || !linkOffers(link()).catalog) {
      setCatalogState("idle");
      return;
    }
    const request = ++catalogRequest;
    setCatalogState("loading");
    setCatalogError("");
    requestCatalog().then(
      (apps) => {
        if (request !== catalogRequest) return;
        // The launcher never offers itself: it is the .3dsx, not a catalog app.
        const launcher = table().launcher;
        setCatalog(apps
          .filter((app) => app.output !== launcher)
          .map((app) => ({ ...app, title: drawable(app.title), version: drawable(app.version), summary: drawable(app.summary) })));
        setCatalogState("ready");
      },
      (error: Error) => {
        if (request !== catalogRequest) return;
        setCatalogError(drawable(error.message));
        setCatalogState("error");
      },
    );
  };

  // The catalog follows the link: fetched when it comes up, refetched when
  // the companion says its offer changed.
  let wasLinked = link().state === LINK_STATE.linked;
  let wasOffered = linkOffers(link()).catalog;
  const [linked, setLinked] = createSignal(wasLinked);
  if (hasLink) {
    onLinkEvent((event) => {
      if (event.t === "catalog.changed") loadCatalog();
      refresh();
    });
  }

  let frames = 0;
  // While a code is shown the list of computers and the answer to it are
  // read at the faster rate.
  const busy = () =>
    wifi()?.state === "connecting" ||
    wifi()?.scanning === true ||
    link().state === LINK_STATE.connecting ||
    link().pairing === LINK_PAIRING.connecting ||
    link().pair?.state === "open" ||
    link().pair?.state === "asking";
  onFrame(() => {
    pumpInstaller();
    frames++;
    if (frames % POLL_FRAMES === 0) {
      setTick(Date.now());
      refresh();
      if (frames % (POLL_FRAMES * 4) === 0) setTable(readAppTable());
    } else if (frames % BUSY_POLL_FRAMES === 0 && busy()) {
      refresh();
    }
    const isLinked = link().state === LINK_STATE.linked;
    if (isLinked !== wasLinked) {
      wasLinked = isLinked;
      setLinked(isLinked);
    }
    // A version 2 link's features can change while it stays up (§6.1), so the
    // catalog follows the offer, not only the link.
    const isOffered = linkOffers(link()).catalog;
    if (isOffered !== wasOffered) {
      wasOffered = isOffered;
      if (isOffered) loadCatalog();
      else setCatalogState("idle");
    }
  });
  if (wasOffered) loadCatalog();

  const setInstall = (id: string, value: Install | null) => {
    const next = { ...installs() };
    if (value) next[id] = value;
    else delete next[id];
    setInstalls(next);
  };

  const now = () => {
    tick();
    return Date.now() + (clock()?.skew ?? 0);
  };
  const offset = () => clock()?.offset ?? manualOffset();

  return {
    now,
    offset,
    macClock: () => clock()?.mac === true,
    hostClock: () => clock()?.mac === false,
    setOffset,
    table,
    link,
    hasLink,
    tethered,
    pairsByCode: () => hasLink && !tethered && linkPairsByCode(),
    showsPairCode: () => hasLink && !tethered && typeof linkHost()?.pairOpen === "function",
    pairOpen() {
      const ok = linkHost()?.pairOpen?.() ?? false;
      refresh();
      return ok;
    },
    pairAsk(hub) {
      const ok = linkHost()?.pairAsk?.(hub) ?? false;
      refresh();
      return ok;
    },
    pairClose() {
      linkHost()?.pairClose?.();
      refresh();
    },
    wifi,
    hasWifi,
    canJoin,
    catalog,
    catalogState,
    catalogError,
    installs,
    canInstallCode: () => installerHost() !== null,
    code,
    offerCode(uri) {
      const parsed = parseInstallCode(uri);
      if (!parsed) return false;
      // A finished or failed install of the same app is history; one in
      // flight keeps showing its progress.
      const current = installs()[parsed.app];
      if (current && (current.done || current.error)) setInstall(parsed.app, null);
      setCode({ ...parsed, title: drawable(parsed.title), uri: uri.replace(/[\r\n ]+$/, ""), host: codeHost(parsed.url) });
      return true;
    },
    installCode() {
      const offer = code();
      if (!offer) return;
      const app = offer.app;
      const current = installs()[app];
      if (current && !current.done && !current.error) return;
      setInstall(app, { received: 0, bytes: 0, error: "", done: false });
      installFromCode(offer.uri, (received, bytes) => setInstall(app, { received, bytes, error: "", done: false })).then(
        (output) => {
          const last = installs()[app];
          setInstall(app, { received: last?.received ?? 0, bytes: last?.bytes ?? 0, error: "", done: true, output });
          setTable(readAppTable());
        },
        (error: Error) => setInstall(app, { received: 0, bytes: 0, error: drawable(error.message) || "The install failed", done: false }),
      );
    },
    refresh() {
      refresh();
      setTable(readAppTable());
    },
    loadCatalog,
    install(app) {
      const current = installs()[app.id];
      if (current && !current.done && !current.error) return;
      setInstall(app.id, { received: 0, bytes: app.bytes, error: "", done: false });
      installApp(app.id, (progress) => setInstall(app.id, { received: progress.received, bytes: progress.bytes, error: "", done: false })).then(
        (output) => {
          setInstall(app.id, { received: app.bytes, bytes: app.bytes, error: "", done: true, output });
          setTable(readAppTable());
        },
        (error: Error) => setInstall(app.id, { received: 0, bytes: app.bytes, error: drawable(error.message), done: false }),
      );
    },
    remove(app) {
      const ok = removeApp(app.id);
      setTable(readAppTable());
      setInstall(app.id, null);
      return ok;
    },
    launch: (output) => launchApp(output),
    pair(uri) {
      const ok = pairCompanion(uri);
      refresh();
      return ok;
    },
    forget(id) {
      const ok = forgetCompanion(id);
      refresh();
      return ok;
    },
    setWifi(on) {
      setWifiEnabled(on);
      refresh();
    },
    connect(slot) {
      connectSavedNetwork(slot);
      refresh();
    },
    scan() {
      scanNetworks();
      refresh();
    },
    join(ssid, passphrase) {
      joinNetwork(ssid, passphrase);
      refresh();
    },
    forgetNetwork(slot) {
      forgetNetwork(slot);
      refresh();
    },
    linked,
  };
}

export { LINK_PAIRING, LINK_STATE };

/** "48 KB", "1.2 MB" */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
