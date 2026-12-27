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
//
// Latin, Greek and Cyrillic come from PocketJS's Inter, ideographs from Noto
// Sans SC, emoji from Noto Emoji and the signs these lack from Noto Sans
// Symbols 2 (all SIL OFL 1.1). The Noto fonts are fetched once into the
// user's cache and checked against the hashes below.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

const NOTO_CJK = "https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/SubsetOTF/SC";
const FONTS = {
  regular: { url: `${NOTO_CJK}/NotoSansSC-Regular.otf`, sha256: "faa6c9df652116dde789d351359f3d7e5d2285a2b2a1f04a2d7244df706d5ea9" },
  bold: { url: `${NOTO_CJK}/NotoSansSC-Bold.otf`, sha256: "c6cb5a93abaa9edc8ee7463b7ebb7f42d618d40e6ed2f7a5371c97b0b64767c0" },
  emoji: {
    url: "https://cdn.jsdelivr.net/npm/@fontsource/noto-emoji@5.2.5/files/noto-emoji-emoji-400-normal.woff",
    sha256: "e24c355f3012fb0c9ebe8868e9fac0eb9a20f455ea033a238c00e808a477d699",
  },
  symbols: {
    url: "https://raw.githubusercontent.com/google/fonts/7b6724ac7ececc713e9ba93af309f7520c9a80a3/ofl/notosanssymbols2/NotoSansSymbols2-Regular.ttf",
    sha256: "7d5fb73b7ca67a6798101741f5d280a3d016a56a197afcd4199dbb57b4b82a21",
  },
} as const;
const PARTITION = [
  "24:regular:latin,gb2312,symbols",
  "24:bold:latin,gb2312",
  "20:regular:latin,gb2312-1",
  "28:regular:latin,gb2312-1",
  "28:bold:latin,gb2312-1",
  "32:bold:latin,gb2312-1",
];
const EXTENSION = ["24:regular:all", "24:bold:all"];

const pocketjs = resolve(import.meta.dir, "../../../vendor/pocketjs");
const cache = process.env.POCKET_FONT_CACHE ?? join(homedir(), ".cache/pocket-nexus/fonts");
const args = process.argv.slice(2);
const out = args.find((arg) => !arg.startsWith("--"));
if (!out) {
  console.error("usage: bun tools/system-font.ts <out.pack> [--extension]");
  process.exit(2);
}

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function font(name: keyof typeof FONTS): Promise<string> {
  const { url, sha256 } = FONTS[name];
  const file = basename(url);
  const path = join(cache, `${sha256.slice(0, 16)}-${file}`);
  if (existsSync(path) && hash(readFileSync(path)) === sha256) return path;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (hash(bytes) !== sha256) throw new Error(`${file}: its SHA-256 is ${hash(bytes)}, not ${sha256}`);
  mkdirSync(cache, { recursive: true });
  writeFileSync(`${path}.part`, bytes);
  renameSync(`${path}.part`, path);
  return path;
}

const [regular, bold, emoji, symbols] = await Promise.all([font("regular"), font("bold"), font("emoji"), font("symbols")]);
const inter = (name: string) => join(pocketjs, "assets/fonts", name);
const baked = spawnSync(process.execPath, [
  join(pocketjs, "tools/font-pack.ts"),
  `--out=${resolve(out)}`,
  `--regular=${inter("Inter-Regular.ttf")},${regular},${emoji},${symbols}`,
  `--bold=${inter("Inter-Bold.ttf")},${bold}`,
  ...(args.includes("--extension") ? EXTENSION : PARTITION).map((strike) => `--strike=${strike}`),
], { stdio: "inherit" });
process.exit(baked.status ?? 1);
