// Keeps user-facing configuration docs in sync with src/config.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SETTINGS } from "../src/config.js";
import { ALL_EVENT_TYPES } from "../src/events/extension.js";
import { ALL_RESOURCES, ALL_TOOLS } from "../src/server.js";

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const expectedFlags = Object.values(SETTINGS)
  .map((setting) => setting.flag)
  .filter((flag): flag is NonNullable<typeof flag> => flag !== undefined)
  .map((flag) => `--${flag}`)
  .sort();
const expectedEnv = Object.values(SETTINGS)
  .map((setting) => setting.env)
  .sort();

describe("configuration docs", () => {
  it("README configuration table documents exactly the supported flags and env vars", () => {
    const readme = read("README.md");
    const section =
      readme.split("## Configuration")[1]?.split("\n## ")[0] ?? "";
    const rows = section
      .split("\n")
      .filter((line) => line.startsWith("|") && line.includes("`MOPIDY"));
    const cells = rows.map((row) => row.split("|").map((cell) => cell.trim()));
    const flags = cells
      .map((cell) => cell[1]?.replaceAll("`", ""))
      .filter((flag) => flag?.startsWith("--"));
    const env = cells.map((cell) => cell[2]?.replaceAll("`", ""));
    expect(flags.sort()).toEqual(expectedFlags);
    expect(env.sort()).toEqual(expectedEnv);
  });

  it(".env.example lists every env var", () => {
    const keys = read(".env.example")
      .split("\n")
      .map((line) => /^#?\s*([A-Z][A-Z0-9_]*)=/.exec(line)?.[1])
      .filter((key): key is string => key !== undefined)
      .sort();
    expect(keys).toEqual(expectedEnv);
  });
  it("README tools table lists exactly the registered tools with toolset and read-only flag", () => {
    const section =
      read("README.md").split("## Tools")[1]?.split("\n## ")[0] ?? "";
    const rows = section
      .split("\n")
      .filter((line) => /^\|\s*`[a-z_]+`/.test(line))
      .map((row) =>
        row.split("|").map((cell) => cell.trim().replaceAll("`", "")),
      )
      .map((cells) => `${cells[1] ?? ""} ${cells[2] ?? ""} ${cells[3] ?? ""}`);
    const expected = ALL_TOOLS.map(
      (tool) =>
        `${tool.name} ${tool.toolset} ${tool.annotations.readOnlyHint ? "yes" : "no"}`,
    );
    expect(rows.sort()).toEqual(expected.sort());
  });
  it("README resources table lists exactly the registered resources with their toolset", () => {
    const section =
      read("README.md").split("## Resources")[1]?.split("\n## ")[0] ?? "";
    const rows = section
      .split("\n")
      .filter((line) => /^\|\s*`mopidy:\/\//.test(line))
      .map((row) =>
        row.split("|").map((cell) => cell.trim().replaceAll("`", "")),
      )
      .map((cells) => `${cells[1] ?? ""} ${cells[2] ?? ""}`);
    const expected = ALL_RESOURCES.map(
      (resource) => `${resource.uri} ${resource.toolset}`,
    );
    expect(rows.sort()).toEqual(expected.sort());
  });
  it("README events table lists exactly the registered event types with their toolset", () => {
    const section =
      read("README.md").split("## Events")[1]?.split("\n## ")[0] ?? "";
    const rows = section
      .split("\n")
      .filter((line) => line.startsWith("| `playback."))
      .map((row) =>
        row.split("|").map((cell) => cell.trim().replaceAll("`", "")),
      )
      .map((cells) => `${cells[1] ?? ""} ${cells[2] ?? ""}`);
    const expected = ALL_EVENT_TYPES.map(
      (type) => `${type.name} ${type.toolset}`,
    );
    expect(rows.sort()).toEqual(expected.sort());
  });
});
