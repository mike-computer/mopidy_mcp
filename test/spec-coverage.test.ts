// Every spec scenario must be named by at least one test, so specs and tests
// cannot silently drift apart. Main specs are always enforced. An active change
// is enforced once its implementation is complete (every task in tasks.md is
// ticked), so a spec-only branch can still pass `pnpm check` and be pushed.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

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

function isImplementationComplete(tasksMarkdown: string): boolean {
  const boxes = [...tasksMarkdown.matchAll(/^\s*- \[( |x|X)\]/gm)];
  return boxes.length > 0 && boxes.every((box) => box[1] !== " ");
}

const CHANGES = join(ROOT, "openspec/changes");

function changeIsComplete(specPath: string): boolean {
  const changeDir = join(
    CHANGES,
    relative(CHANGES, specPath).split(sep)[0] ?? "",
  );
  const tasks = join(changeDir, "tasks.md");
  return (
    existsSync(tasks) && isImplementationComplete(readFileSync(tasks, "utf8"))
  );
}

const specFiles = [
  ...walk(join(ROOT, "openspec/specs"), (path) => path.endsWith("spec.md")),
  ...walk(
    CHANGES,
    (path) => path.endsWith("spec.md") && changeIsComplete(path),
    (path) => path.endsWith(join("changes", "archive")),
  ),
];

describe("isImplementationComplete", () => {
  it("is false while any task is unticked", () => {
    expect(isImplementationComplete("- [x] a\n- [ ] b\n")).toBe(false);
  });
  it("is true when every task is ticked", () => {
    expect(isImplementationComplete("## 1\n- [x] a\n  - [X] b\n")).toBe(true);
  });
  it("is false without any task", () => {
    expect(isImplementationComplete("# Tasks\n")).toBe(false);
  });
});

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
