// Pocket Hub keeps its checkout of Pocket Shell under "Application Support" on
// macOS. A URL's pathname holds a space percent-encoded, so it is not a file
// path; `fileURLToPath` gives the path.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("no tool takes a file path from a URL's pathname", async () => {
  const found: string[] = [];
  for (const folder of ["cli", "devices", "link", "native", "runtime", "scripts", "shells"]) {
    for await (const file of new Bun.Glob("**/*.{ts,tsx,mjs,js}").scan({ cwd: join(root, folder) })) {
      if (/(^|\/)(node_modules|managed_components|build|dist)\//.test(file) || /\.test\.tsx?$/.test(file)) continue;
      const lines = (await Bun.file(join(root, folder, file)).text()).split("\n");
      lines.forEach((line, index) => {
        if (/import\.meta\.url\s*\)\s*\.pathname/.test(line)) found.push(`${folder}/${file}:${index + 1}`);
      });
    }
  }
  expect(found).toEqual([]);
});
