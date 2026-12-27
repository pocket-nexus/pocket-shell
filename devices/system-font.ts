// Bakes the system font of a device program: the glyphs its applets' text is
// drawn with (PocketJS docs/SYSTEM-FONT.md).
//
// Latin, Greek and Cyrillic come from PocketJS's Inter, ideographs, kana and
// hangul from Noto Sans CJK SC, emoji from Noto Emoji and the signs these lack
// from Noto Sans Symbols 2 (all SIL OFL 1.1). The Noto fonts are fetched once
// into the user's cache and checked against the hashes below. A baked pack is
// kept there too, under a hash of what it was made from.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

const NOTO_CJK = "https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/OTF/SimplifiedChinese";
const FONTS = {
  regular: { url: `${NOTO_CJK}/NotoSansCJKsc-Regular.otf`, sha256: "2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b" },
  bold: { url: `${NOTO_CJK}/NotoSansCJKsc-Bold.otf`, sha256: "b5f0d1a190a7f9b43c310a8850630af12553df32c4c050543f9059732d9b4c0a" },
  emoji: {
    url: "https://cdn.jsdelivr.net/npm/@fontsource/noto-emoji@5.2.5/files/noto-emoji-emoji-400-normal.woff",
    sha256: "e24c355f3012fb0c9ebe8868e9fac0eb9a20f455ea033a238c00e808a477d699",
  },
  symbols: {
    url: "https://raw.githubusercontent.com/google/fonts/7b6724ac7ececc713e9ba93af309f7520c9a80a3/ofl/notosanssymbols2/NotoSansSymbols2-Regular.ttf",
    sha256: "7d5fb73b7ca67a6798101741f5d280a3d016a56a197afcd4199dbb57b4b82a21",
  },
} as const;
const NOTICES = [
  "Inter: Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter)",
  "Noto Sans CJK SC: Copyright 2014-2021 Adobe (http://www.adobe.com/).",
  "Noto Emoji: Copyright 2013 Google LLC",
  "Noto Sans Symbols 2: Copyright 2022 The Noto Project Authors (https://github.com/notofonts/symbols)",
];

const pocketjs = resolve(import.meta.dir, "../vendor/pocketjs");
/** The files of PocketJS that decide what a pack holds. */
const BAKERS = [
  "tools/font-pack.ts",
  "contracts/spec/font-pack.ts",
  "contracts/spec/font-pack-model.ts",
  "framework/compiler/bake-font-pack.ts",
  "framework/compiler/bake-font.ts",
  "assets/fonts/Inter-Regular.ttf",
  "assets/fonts/Inter-Bold.ttf",
].map((file) => join(pocketjs, file));
const cache = process.env.POCKET_FONT_CACHE ?? join(homedir(), ".cache/pocket-nexus/fonts");

const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

function keep(path: string, bytes: Uint8Array): void {
  mkdirSync(cache, { recursive: true });
  writeFileSync(`${path}.${process.pid}`, bytes);
  renameSync(`${path}.${process.pid}`, path);
}

async function font(name: keyof typeof FONTS): Promise<string> {
  const { url, sha256 } = FONTS[name];
  const file = basename(url);
  const path = join(cache, `${sha256.slice(0, 16)}-${file}`);
  if (existsSync(path) && hash(readFileSync(path)) === sha256) return path;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (hash(bytes) !== sha256) throw new Error(`${file}: its SHA-256 is ${hash(bytes)}, not ${sha256}`);
  keep(path, bytes);
  return path;
}

/** The pack of these strikes (`px[:weight[:charsets]]`, raster px), as a file. */
export async function systemFont(strikes: readonly string[]): Promise<string> {
  const made = [...BAKERS.map((file) => hash(readFileSync(file))), ...Object.values(FONTS).map(({ sha256 }) => sha256), ...strikes];
  const pack = join(cache, `${hash(made.join("\n")).slice(0, 16)}.pack`);
  if (existsSync(pack)) return pack;
  const [regular, bold, emoji, symbols] = await Promise.all([font("regular"), font("bold"), font("emoji"), font("symbols")]);
  const inter = (name: string) => join(pocketjs, "assets/fonts", name);
  const part = `${pack}.${process.pid}`;
  const baked = spawnSync(process.execPath, [
    join(pocketjs, "tools/font-pack.ts"),
    `--out=${part}`,
    `--regular=${inter("Inter-Regular.ttf")},${regular},${emoji},${symbols}`,
    `--bold=${inter("Inter-Bold.ttf")},${bold}`,
    ...strikes.map((strike) => `--strike=${strike}`),
  ], { stdio: "inherit" });
  if (baked.status !== 0) throw new Error("the system font could not be baked");
  renameSync(part, pack);
  return pack;
}

/** The notices and the licence that travel with every copy of the glyphs. */
export function systemFontLicense(product: string): string {
  const inter = readFileSync(join(pocketjs, "assets/fonts/LICENSE.txt"), "utf8");
  return `The system font in this ${product} is made from:\n\n${NOTICES.join("\n")}\n\n${inter.slice(inter.indexOf("This Font Software"))}`;
}
