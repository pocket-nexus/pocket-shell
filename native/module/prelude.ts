// SPDX-License-Identifier: GPL-3.0-or-later
// The realm a PocketJS guest starts in, for a guest compiled by tsn: the
// objects engine/guest-quickjs and engine/worker's channel bridge mount, over
// the natives of guest.c. The build places the application's bundle after
// this text in the same module.
import * as Host from "node:wasi";

const G: any = globalThis;

const viewport = (w: number, h: number): any => ({ w, h });

{
  const ui: any = {};
  // Fixed arity: guest.c converts each argument as the op table states.
  const bind = (index: number): any => (a: any, b: any, c: any, d: any, e: any, f: any) => Host.op(index, a, b, c, d, e, f);
  for (let i = 0, n = Host.opCount(); i < n; i++) {
    const name = Host.opName(i); // undefined: this host does not provide it
    if (name !== undefined) ui[name] = bind(i);
  }
  ui.__host = Host.environment(0);
  ui.__hostAbi = Host.environment(1);
  ui.__viewport = viewport(Host.environment(2), Host.environment(3));
  ui.__tickHz = Host.environment(4);
  if (Host.environment(5)) {
    const textures: any = Object.create(null), sprites: any = Object.create(null);
    for (let i = 0, n = Host.environment(6); i < n; i++) textures[Host.asset(0, i, 0)] = Host.asset(0, i, 1);
    for (let i = 0, n = Host.environment(7); i < n; i++) {
      sprites[Host.asset(1, i, 0)] = { handle: Host.asset(1, i, 1), frames: Host.asset(1, i, 2), cols: Host.asset(1, i, 3), step: Host.asset(1, i, 4) };
    }
    ui.__textures = textures;
    ui.__sprites = sprites;
  }
  if (Host.environment(8) && Host.environment(9)) {
    const auxiliary = viewport(Host.environment(8), Host.environment(9));
    auxiliary.root = Host.environment(10);
    ui.__auxiliarySurface = auxiliary;
  }
  G.ui = ui;
  const pak = Host.pak();
  if (pak !== undefined) G.__pak = pak;
  if (Host.environment(11)) G.__simHz = Host.environment(11);
  if (Host.environment(12)) {
    G.__pocketWorkerChannels = {
      configure: (id: any, snapshot: any) => Host.channel(0, id, snapshot),
      publish: (id: any, bytes: any) => Host.channel(1, id, bytes),
      observe: (id: any) => Host.channel(2, id, undefined).map((record: any) => new Uint8Array(record)),
    };
  }
}

Host.register(
  (buttons: number, analog: number, rightAnalog: number, axes: number, texts: number, pointer: any) => {
    const frame = G.frame;
    if (typeof frame !== "function") return;
    const axisDeltas: any[] = [];
    if (axes > 0) {
      const flat = Host.list(3);
      for (let i = 0; i < axes; i++) axisDeltas.push({ axis: flat[i * 2], delta: flat[i * 2 + 1] });
    }
    const textEvents: any[] = [];
    for (let i = 0; i < texts; i++) {
      textEvents.push({ kind: Host.text(i, 0), text: Host.text(i, 1), selectionStart: Host.text(i, 2), selectionEnd: Host.text(i, 3), repeat: Host.text(i, 4) });
    }
    let at: any = null;
    if (pointer) {
      const flat = Host.list(5);
      at = { surface: flat[0], x: flat[1], y: flat[2], buttons: flat[3], scrollX: flat[4], scrollY: flat[5] };
    }
    frame(buttons, analog, Host.list(0), Host.list(1), Host.list(2), rightAnalog, axisDeltas, null, textEvents, at, Host.list(4));
  },
  () => {
    const latch = G.__pocketWorkerChannelFrame;
    if (typeof latch === "function") latch();
  },
);
