// SPDX-License-Identifier: GPL-3.0-or-later
// ui/text.ts — run-time text that a host can draw and that fits its place.
//
// Strings that arrive at run time (SSIDs, computers' names, titles, posts)
// hold any character. A host with a system font (PocketJS docs/SYSTEM-FONT.md)
// draws them as they are. A host without one draws the atlases baked at build
// time, which hold printable ASCII and the bundle's own literals, so there a
// string is folded to ASCII. `drawable` is the one place that decides, and
// every run-time string goes through it before it is measured.
//
// The text engine breaks lines only on "\n" and paints past its box, so every
// such string is either ellipsized or wrapped against a measured width here.

import { getOps } from "@pocketjs/framework/host";

/** Baked font slots (framework/compiler/tailwind.ts fontSlotFor): FONT_PX
 *  index, bold +7; the 10 px pair (text-2xs) at 19 and 20. Literals:
 *  compiler source stays out of the app graph. */
export const FONT = {
  xxs: 19,
  xxsBold: 20,
  xs: 0,
  sm: 1,
  base: 2,
  lg: 3,
  xl: 4,
  xxl: 5,
  xsBold: 7,
  smBold: 8,
  baseBold: 9,
  lgBold: 10,
  xlBold: 11,
  xxlBold: 12,
} as const;

// Keys are code points, not string literals: every literal in the bundle is
// baked into every font atlas, and these characters are never drawn.
const FOLD = new Map<number, string>([
  [0x00a0, " "], [0x2002, " "], [0x2003, " "], [0x2009, " "], [0x200b, ""], [0x2018, "'"],
  [0x2019, "'"], [0x201a, "'"], [0x201b, "'"], [0x2032, "'"], [0x00b4, "'"], [0x201c, "\""],
  [0x201d, "\""], [0x201e, "\""], [0x201f, "\""], [0x2033, "\""], [0x00ab, "\""], [0x00bb, "\""],
  [0x2010, "-"], [0x2011, "-"], [0x2012, "-"], [0x2013, "-"], [0x2014, "-"], [0x2015, "-"],
  [0x2212, "-"], [0x2026, "..."], [0x2022, "*"], [0x00b7, "-"], [0x00d7, "x"], [0x2192, "->"],
  [0x2190, "<-"], [0x00a9, "(c)"], [0x00ae, "(R)"], [0x2122, "(TM)"], [0x00b0, " deg"], [0x20ac, "EUR"],
  [0x00a3, "GBP"], [0x00df, "ss"], [0x00e6, "ae"], [0x00c6, "AE"], [0x0153, "oe"], [0x0152, "OE"],
  [0x00f8, "o"], [0x00d8, "O"], [0x0142, "l"], [0x0141, "L"], [0x0111, "d"], [0x0110, "D"],
  [0x00fe, "th"], [0x00f0, "d"],
]);

let systemFont: { ops: unknown; present: boolean } | null = null;

/** Whether a font slot draws any script on this host. */
function drawsAnyScript(): boolean {
  const ops = getOps();
  if (systemFont?.ops !== ops) systemFont = { ops, present: ops.hasSystemFont?.() === true };
  return systemFont.present;
}

const PLAIN = /^[\x21-\x7e]+(?: [\x21-\x7e]+)*$/;

/** A run-time string as this host draws it: as it is, or folded to ASCII.
 *  "\n" stays; runs of spaces become one and the ends are trimmed, unless
 *  `keepSpaces` (a line of code). */
export function drawable(text: string, keepSpaces = false): string {
  if (PLAIN.test(text)) return text;
  const shown = drawsAnyScript() ? text.replace(/[\t\u00a0]/g, " ").replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "") : toAscii(text);
  return keepSpaces ? shown : shown.replace(/ {2,}/g, " ").trim();
}

/** Fold a string to printable ASCII: punctuation to its ASCII spelling,
 *  accented Latin to its base letter, anything else to a word break. */
function toAscii(text: string): string {
  let out = "";
  let decomposed = text;
  try {
    decomposed = text.normalize("NFD");
  } catch {
    // A runtime without normalization still folds through the table.
  }
  for (const ch of decomposed) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x20 && code < 0x7f) out += ch;
    else if (code === 0x0a) out += "\n";
    else if (code === 0x09) out += " ";
    else if (code >= 0x0300 && code <= 0x036f) continue; // combining accent
    else if (FOLD.has(code)) out += FOLD.get(code);
    else if (code >= 0xfe00 && code <= 0xfe0f) continue; // variation selector
    // A character outside the baked face (CJK, emoji) becomes a word break:
    // "evan的MacBook Pro" reads "evan MacBook Pro", not "evan?MacBook Pro".
    else if (!out.endsWith(" ")) out += " ";
  }
  // A text with nothing to fold to draws nothing, never a "?".
  return out;
}

const widths = new Map<string, number>();

/** Width of one line of text in a font slot, as layout measures it. */
export function measure(text: string, slot: number): number {
  if (text === "") return 0;
  const key = `${slot}|${text}`;
  let width = widths.get(key);
  if (width === undefined) {
    width = getOps().measureText(text, slot);
    if (widths.size > 4096) widths.clear();
    widths.set(key, width);
  }
  return width;
}

/** The width of one character in a slot. Wrapping and cutting read a text a
 *  character at a time, and a host call for each costs more than the rest. */
const advances = new Map<number, Map<number, number>>();
function advance(cp: number, slot: number): number {
  let known = advances.get(slot);
  if (!known) advances.set(slot, (known = new Map()));
  let width = known.get(cp);
  if (width === undefined) {
    width = getOps().measureText(String.fromCodePoint(cp), slot);
    if (known.size > 4096) known.clear();
    known.set(cp, width);
  }
  return width;
}

const ELLIPSIS = "...";

/** The longest prefix that fits maxW, with "..." when it was cut. */
export function ellipsize(text: string, slot: number, maxW: number, tracking = 0): string {
  // `tracking` (the style prop) adds that many px after every glyph but the last.
  if (measure(text, slot) + tracking * Math.max(0, text.length - 1) <= maxW) return text;
  return cut(text, slot, maxW, tracking);
}

/** The longest prefix that fits with "..." after it. */
function cut(text: string, slot: number, maxW: number, tracking = 0): string {
  const room = maxW - measure(ELLIPSIS, slot) - tracking * ELLIPSIS.length;
  let width = 0;
  let at = 0;
  while (at < text.length) {
    const cp = text.codePointAt(at)!;
    width += advance(cp, slot) + (at > 0 ? tracking : 0);
    if (width > room) break;
    at += cp > 0xffff ? 2 : 1;
  }
  return text.slice(0, at).trimEnd() + ELLIPSIS;
}

/** Characters a line breaks before and after: ideographs, kana, hangul, emoji. */
const breaksAnywhere = (cp: number) => cp >= 0x2e80;

/** Closing punctuation, which hangs at a line's end instead of opening the
 *  next one. Code points for the reason FOLD has. */
const CLOSING = new Set([
  0xff0c, 0x3002, 0xff01, 0xff1f, 0xff1a, 0xff1b, 0x3001, 0xff09, 0x300b, 0x300d, 0x300f, 0x201d, 0x2019, 0x2026,
  0x2c, 0x2e, 0x21, 0x3f, 0x3a, 0x3b, 0x29, 0x5d,
]);

/** \s, but for the two ideographic ones, which are characters of a line. */
function isSpace(c: number): boolean {
  return c === 0x20 || (c >= 0x09 && c <= 0x0d) || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f;
}

/** Greedy wrap into lines no wider than maxW: at spaces, before and after a
 *  character of a script without spaces, and inside a word wider than a line
 *  (a URL). Paragraph breaks ("\n") are kept. With maxLines, the last kept
 *  line ends in "..." when text was dropped.
 *
 *  The text is read by index: tokens from a /u regex and string iterators cost
 *  QuickJS about 29 ms for a 140-character Japanese post on an Old 3DS. */
export function wrap(text: string, slot: number, maxW: number, maxLines = Infinity): string[] {
  const lines: string[] = [];
  const space = advance(0x20, slot);
  for (const paragraph of text.split("\n")) {
    if (lines.length > maxLines) break;
    const end = paragraph.length;
    let line = "";
    let lineW = 0;
    let at = 0;
    while (at < end) {
      const start = at;
      const first = paragraph.codePointAt(at)!;
      if (isSpace(first)) {
        do at++; while (at < end && isSpace(paragraph.charCodeAt(at)));
        if (line === "") continue;
        if (lineW + space > maxW) {
          lines.push(line);
          line = "";
          lineW = 0;
        } else {
          line += " ";
          lineW += space;
        }
        continue;
      }
      let tokenW = 0;
      if (breaksAnywhere(first)) {
        tokenW = advance(first, slot);
        at += first > 0xffff ? 2 : 1;
      } else {
        // Below U+2E80 every character is one UTF-16 unit.
        for (let c = first; at < end && !breaksAnywhere(c) && !isSpace(c); c = paragraph.charCodeAt(at)) {
          tokenW += advance(c, slot);
          at++;
        }
      }
      const token = paragraph.slice(start, at);
      if (lineW + tokenW <= maxW || (token.length <= 2 && CLOSING.has(first))) {
        line += token;
        lineW += tokenW;
        continue;
      }
      if (tokenW > maxW && !breaksAnywhere(first)) {
        for (let index = start; index < at; index++) {
          const w = advance(paragraph.charCodeAt(index), slot);
          if (lineW + w > maxW && line !== "") {
            lines.push(line.trimEnd());
            line = "";
            lineW = 0;
          }
          line += paragraph[index];
          lineW += w;
        }
        continue;
      }
      if (line.trim() !== "") lines.push(line.trimEnd());
      line = token;
      lineW = tokenW;
    }
    lines.push(line.trimEnd());
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = cut(kept[maxLines - 1]!, slot, maxW);
    return kept;
  }
  return lines;
}
