// Bakes the Tab5's system font (PocketJS docs/SYSTEM-FONT.md).
//   bun tools/system-font.ts <out.pack> [--extension]
//
// Without --extension: the pack of the `fonts` partition. Its strikes are the
// raster sizes the shared kits set text in at the panel's density: the two
// text faces hold GB 2312 whole, the others its 3,755 most frequent
// ideographs, one holds the signs and emoji, and a character a strike lacks
// is drawn from the nearest one that has it.
//
// --extension: the pack for the microSD card, every character the fonts draw
// in the two text faces.
import { copyFileSync } from "node:fs";
import { systemFont } from "../../../vendor/pocketjs/tools/system-font.ts";

const PARTITION = [
  "24:regular:latin,gb2312,symbols",
  "24:bold:latin,gb2312",
  "20:regular:latin,gb2312-1",
  "28:regular:latin,gb2312-1",
  "28:bold:latin,gb2312-1",
  "32:bold:latin,gb2312-1",
];
const EXTENSION = ["24:regular:all", "24:bold:all"];

const args = process.argv.slice(2);
const out = args.find((arg) => !arg.startsWith("--"));
if (!out) {
  console.error("usage: bun tools/system-font.ts <out.pack> [--extension]");
  process.exit(2);
}
copyFileSync(await systemFont(args.includes("--extension") ? EXTENSION : PARTITION), out);
