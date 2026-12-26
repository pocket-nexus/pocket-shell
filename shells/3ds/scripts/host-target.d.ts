// SPDX-License-Identifier: GPL-3.0-or-later
// The type vendor/pocket-targets gives its targets. PocketJS exports it from
// 0.18 on; the pinned one does not, and nothing here needs it at run time.
// Delete this file when the pin moves past 0.18.
import type { RuntimeBuild } from "@pocketjs/framework/host-config";

declare module "@pocketjs/framework/host-config" {
  export interface PocketHostTarget {
    readonly kind: "pocket-host-target/1";
    readonly host: string;
    readonly title?: string;
    readonly root?: string;
    readonly build?: RuntimeBuild;
  }
}
