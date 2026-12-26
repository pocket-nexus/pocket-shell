import { resolve } from "node:path";
import { defineHostConfig } from "@pocketjs/framework/host-config";
import { m5stackCardputerZeroHdmi } from "../../vendor/pocket-targets/targets/m5stack-cardputer-zero/index.ts";

/**
 * Pocket Shell on the M5Stack CardputerZero and the touch panel at its HDMI
 * output. The board is a target of vendor/pocket-targets, whose Linux kit
 * builds the program, writes the systemd unit and installs both; this target
 * puts Pocket Shell's own contract and program (program/, README.md) in it.
 * **The contract differs from the board's**: the picture is the auxiliary
 * surface, 360x640 at raster density 2, and the primary surface has no screen.
 */
export const zeroTarget = m5stackCardputerZeroHdmi.compose({
  host: resolve(import.meta.dir, "pocket.host.json"),
  program: { root: resolve(import.meta.dir, "program") },
  service: {
    description: "Pocket Shell on the HDMI touch panel",
    // Settings > Wi-Fi (program/src/wifi.rs) switches the radio, scans, joins,
    // leaves and forgets networks.
    polkit: ["enable-disable-wifi", "network-control", "settings.modify.system", "wifi.scan"].map((action) => `org.freedesktop.NetworkManager.${action}`),
  },
});

export default defineHostConfig({ host: "./pocket.host.json", build: zeroTarget.build });
