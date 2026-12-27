// SPDX-License-Identifier: GPL-3.0-or-later
// runtime/test/text.test.ts — ui/text.ts: what a host draws of a run-time
// string, and how it is cut and wrapped. `wrap` reads by index the tokens of
// the regex below; both must break every text alike.

import { beforeEach, describe, expect, test } from "bun:test";
import { installHost, type HostOps } from "@pocketjs/framework/host";
import { drawable, ellipsize, measure, wrap } from "../../ui/text.ts";

const SLOT = 1;
const advance = (cp: number) => (cp < 0x80 ? 4 + (cp % 5) : cp >= 0x2e80 ? 13 : 7);
const widthOf = (text: string) => [...text].reduce((width, ch) => width + advance(ch.codePointAt(0)!), 0);

function host(systemFont: boolean): void {
  const ops = { measureText: widthOf, hasSystemFont: () => systemFont } as unknown as HostOps;
  installHost({ ops, kind: "injected", target: "test", strict: false });
}

beforeEach(() => host(true));

describe("drawable", () => {
  test("keeps every script where the host has a system font", () => {
    expect(drawable("  东京のcafé 🎉\u00a0“ok”…\r\nline\ttwo\x07  ")).toBe("东京のcafé 🎉 “ok”…\nline two");
    expect(drawable("plain text")).toBe("plain text");
  });

  test("folds to ASCII where it has none", () => {
    host(false);
    expect(drawable("Café “ok”… 东京 bar")).toBe("Cafe \"ok\"... bar");
    expect(drawable("东京")).toBe("");
  });

  test("a line of code keeps its spaces", () => {
    expect(drawable("  if (名) {\t// “x”", true)).toBe("  if (名) { // “x”");
    host(false);
    expect(drawable("    return x;  // “x”", true)).toBe("    return x;  // \"x\"");
  });
});

/** The wrap as a regex reads it. */
function reference(text: string, maxW: number, maxLines: number): string[] {
  const closing = new Set([..."，。！？：；、）》」』”’….,!?:;)]"].map((ch) => ch.codePointAt(0)!));
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (lines.length > maxLines) break;
    let line = "";
    const full = () => {
      if (line.trim() !== "") lines.push(line.trimEnd());
      line = "";
    };
    for (const token of paragraph.match(/[\u{2e80}-\u{fefe}\u{ff00}-\u{10ffff}\u{feff}]|[^\s\u{2e80}-\u{10ffff}]+|\s+/gu) ?? []) {
      const first = token.codePointAt(0)!;
      if (/^\s+$/.test(token) && first < 0x2e80) {
        if (line === "") continue;
        if (widthOf(line) + advance(0x20) > maxW) full();
        else line += " ";
      } else if (widthOf(line) + widthOf(token) <= maxW || (token.length <= 2 && closing.has(first))) line += token;
      else if (widthOf(token) > maxW && first < 0x2e80) {
        for (const ch of token) {
          if (widthOf(line) + widthOf(ch) > maxW && line !== "") {
            lines.push(line.trimEnd());
            line = "";
          }
          line += ch;
        }
      } else {
        full();
        line = token;
      }
    }
    lines.push(line.trimEnd());
  }
  while (lines.at(-1) === "") lines.pop();
  if (lines.length <= maxLines) return lines;
  const last = [...lines[maxLines - 1]!];
  while (last.length && widthOf(last.join("")) > maxW - widthOf("...")) last.pop();
  return [...lines.slice(0, maxLines - 1), last.join("").trimEnd() + "..."];
}

describe("wrap", () => {
  test("breaks at spaces, between ideographs, and inside a word wider than a line", () => {
    const lines = wrap("大学の予算を20年毎年削ってきたくせに！？学生に負担させようと！？", SLOT, 120);
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) expect("！？".includes(line[0]!)).toBe(false);
    for (const line of wrap("See https://example.com/a/very/long/path/that/never/ends here", SLOT, 80)) expect(measure(line, SLOT)).toBeLessThanOrEqual(80);
    expect(wrap("one\n\ntwo\n", SLOT, 200)).toEqual(["one", "", "two"]);
  });

  test("breaks random text as the regex does", () => {
    const pieces = ["hello", "world", " ", "  ", "\t", "日本語", "の", "。", "、", "！", "」", "🎉", "👩‍👩‍👧", "https://example.com/a/very/long/path", "\n", "\n\n", ",", ".", "a", "\u2009", "\u00a0", "x".repeat(70), "élan"];
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let run = 0; run < 3000; run++) {
      let text = "";
      for (let k = Math.floor(random() * 40); k > 0; k--) text += pieces[Math.floor(random() * pieces.length)];
      const maxW = [40, 80, 150, 260][Math.floor(random() * 4)]!;
      const maxLines = [1, 2, 7, Infinity][Math.floor(random() * 4)]!;
      expect(wrap(text, SLOT, maxW, maxLines)).toEqual(reference(text, maxW, maxLines));
    }
  });
});

test("ellipsize cuts between characters, never inside one", () => {
  expect(ellipsize("short", SLOT, 100)).toBe("short");
  const cut = ellipsize("🎉🎉🎉🎉🎉🎉", SLOT, 60);
  expect(cut).toBe("🎉🎉🎉...");
  expect(measure(cut, SLOT)).toBeLessThanOrEqual(60);
});
