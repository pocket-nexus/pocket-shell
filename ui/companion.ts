// SPDX-License-Identifier: GPL-3.0-or-later
// ui/companion.ts — the computer an applet's services run on, as the applets'
// prose names it. On Omarchy Pocket (target rg-ds-plus) omarchy-pocketd answers
// them on the device itself; a 3DS or a Tab5 reaches them on its paired Mac,
// in Pocket Hub.
import { platform } from "@pocketjs/framework/platform";

/** The services run on the device the applet runs on. */
export function tethered(): boolean {
  return platform.target === "rg-ds-plus";
}

/** "this device" or "your computer" */
export const yourComputer = (): string => (tethered() ? "this device" : "your computer");

/** "This device" or "The computer", to start a sentence. */
export const theComputer = (): string => (tethered() ? "This device" : "The computer");

/** Where to put a service's sign-in, said as an instruction. */
export function serviceSetup(service: string, what: string): string {
  return tethered()
    ? `put ${what} in ~/.local/share/omarchy-pocket/companion/services/${service}/ on this device`
    : `on your computer run: bun tools/companion.ts service ${service} ${what.replace(/^its /, "")}`;
}

/** What a reader sees when the services do not answer. */
export function notLinked(app: string, verb = "loads"): { title: string; detail: string } {
  return tethered()
    ? { title: "omarchy-pocketd is not answering", detail: `${app} ${verb} through omarchy-pocketd on this device. Check it with: systemctl status omarchy-pocketd` }
    : { title: "Not linked to a computer", detail: `${app} ${verb} through a paired computer. Connect over USB or pair in Settings > Hub.` };
}
