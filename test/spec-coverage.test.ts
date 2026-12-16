// Every spec scenario (in main specs and active changes) must be named by at
// least one test, so specs and tests cannot silently drift apart.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function walk(
  dir: string,
  accept: (path: string) => boolean,
  skip: (path: string) => boolean = () => false,
): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const path = join(dir, entry.name);
    if (skip(path)) return [];
    if (entry.isDirectory()) return walk(path, accept, skip);
    return accept(path) ? [path] : [];
  });
}

const specFiles = [
  ...walk(join(ROOT, "openspec/specs"), (path) => path.endsWith("spec.md")),
  ...walk(
    join(ROOT, "openspec/changes"),
    (path) => path.endsWith("spec.md"),
    (path) => path.endsWith(join("changes", "archive")),
  ),
];

const testSources = [
  ...walk(join(ROOT, "src"), (path) => path.endsWith(".test.ts")),
  ...walk(join(ROOT, "test"), (path) => path.endsWith(".test.ts")),
]
  .map((path) => readFileSync(path, "utf8"))
  .join("\n");

it("every spec scenario is covered by a test named after it", () => {
  const missing: string[] = [];
  for (const file of specFiles) {
    for (const match of readFileSync(file, "utf8").matchAll(
      /^#### Scenario: (.+)$/gm,
    )) {
      const title = match[1]?.trim() ?? "";
      if (!testSources.includes(title))
        missing.push(`${relative(ROOT, file)}: ${title}`);
    }
  }
  expect(missing).toEqual([]);
});
