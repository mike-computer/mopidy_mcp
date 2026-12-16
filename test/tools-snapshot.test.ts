// "Toolsnap": the full tools/list output is committed, so any change to a tool's
// name, description, schema or annotations shows up in review. Update with
// `pnpm vitest run --project unit test/tools-snapshot.test.ts -u` only when the
// change is intended (renames/removals are breaking).
import { beforeEach, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { createServer } from "../src/server.js";
import { connectClient } from "./helpers/connect.js";
import { createFakeClient } from "./helpers/fake-client.js";

beforeEach(() => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

it("tool schemas match the committed snapshot", async () => {
  const client = await connectClient(
    createServer({
      client: createFakeClient().client,
      config: loadConfig([], {}),
    }),
  );
  const { tools } = await client.listTools();
  await expect(`${JSON.stringify(tools, null, 2)}\n`).toMatchFileSnapshot(
    "./__snapshots__/tools.json",
  );
});
