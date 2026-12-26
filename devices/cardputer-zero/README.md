# Pocket Shell on the CardputerZero

The M5Stack CardputerZero is a Raspberry Pi CM0 (4 Cortex-A53 cores, 227 MiB of
memory) with Linux. This program shows Pocket Shell on a touch panel at its HDMI
output; the Zero's own 320x170 screen keeps its launcher. **The panel is 720x1280,
held upright, and the picture on it is the auxiliary surface, 360x640 at raster
density 2.** The primary surface has no screen. A home ball floats over the
picture, as on the Tab5: a tap goes to the launcher, a drag moves the ball.

```
pocket.host.json        the host contract, id cardputer-zero
pocket.host.config.ts   the board's target composed with the contract and the crate
program/                the crate
test/host.test.ts       runs the crate's tests with the exported contract
```

**The board is a target of [Pocket Targets](https://github.com/pocket-nexus/pocket-targets)**,
`vendor/pocket-targets/targets/m5stack-cardputer-zero`. Its Linux kit owns the
KMS output and the overlay plane, the touch panel, the cross build, the systemd
unit, the polkit rule and the SSH deploy. This directory holds Pocket Shell's part.

| Source | What it does |
| --- | --- |
| `main.rs` | The loop: boot app `index`, one frame per refresh, end the guest, boot the app it asked for. **One guest is alive at a time.** A frame goes to the panel when the auxiliary draw list changed. |
| `apps.rs` | `apps.json`, ops 39 `appTable`, 40 `appLaunch` and 41 `appShot`; an applet that cannot run returns to the launcher with its reason. |
| `ball.rs` | The home ball: a filter in front of the kit's touch panel that keeps the contacts landing on the ball, and the ball's picture for the kit's overlay (the CRTC's cursor plane). |
| `guest.rs` | The rquickjs guest, its worker, and `globalThis.fs`, `wifi` and `clock`. |
| `net.rs` | The worker's `http` node. The Zero sends the requests itself, and answers the companion's `store` service from its own disk. |
| `wifi.rs` | `globalThis.wifi` over NetworkManager. |
| `shot.rs` | The same loop without a panel: a scripted finger and the CPU renderer. |

## Build and install

The build needs Rust's `aarch64-unknown-linux-gnu` target, `cargo-zigbuild` and
Zig, and an applets checkout for the applets (`POCKET_APPLETS_ROOT`).

```sh
export POCKET_ZERO_HOST=root@cardputerzero.local
bun run zero                # dist/zero/apps and dist/zero/application
bun run zero install        # both, then /opt/pocketjs/pocket-shell-zero and the systemd unit, started
bun run zero install --enable   # and at boot
bun run zero shot           # dist/zero/shot.png, the frame on the panel (without the ball)
bun run zero sim --script "60:tap@135,597 140:shot"   # no device: dist/zero/sim/140.png
```

`POCKET_OPTIONS="…"` in `/etc/default/pocket-shell-zero` reaches the program:
`--touch-mount 0|90|180|270[-mirror]` turns the glass to the picture, `--log-touch`
logs each contact and `--stats` logs one line of frame times per second.

Settings > Wi-Fi changes NetworkManager's connections. The program runs as `pi`
without a login session, and polkit refuses such a process, so the deploy installs a
polkit rule for four NetworkManager actions (`service.polkit` in
`pocket.host.config.ts`). The rule also covers `pi`'s other processes without a
session: NetworkManager does not tell polkit the caller's unit.

**The unit stops the desktop on HDMI** (lightdm, and the CardputerZero service that
starts it when HDMI is plugged in): both need the KMS card. While it runs it also
lowers `vm.min_free_kbytes` from 16384 to 6144 and restores it on stop; with the
larger reserve the kernel swapped the shell out, and a touch after a pause waited
1.5 s.

```sh
systemctl stop pocket-shell-zero && systemctl start cardputerzero-hdmi-display     # the desktop again
systemctl disable cardputerzero-hdmi-display && systemctl enable pocket-shell-zero # Pocket Shell at boot
```

## Limits

- The Zero has no Pocket Link. The applets whose service runs in Pocket Hub are left
  out of the build: Discord, Home Assistant, Maps, Podcasts, X and YouTube.
- Camera and Photos need `camera.photo`, which the contract does not provide.
- The Zero's own keyboard types nothing here; text comes from the on-screen keyboard.
