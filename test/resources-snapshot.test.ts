// The full resources/list output is committed, like the tools snapshot, so any
// change to a resource's URI, name, title, description or MIME type shows up in
// review. Update with
// `pnpm vitest run --project unit test/resources-snapshot.test.ts -u` only when
// the change is intended (URI renames and removals are breaking).
import { beforeEach, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { createServer } from "../src/server.js";
import { connectClient } from "./helpers/connect.js";
import { createFakeClient } from "./helpers/fake-client.js";

beforeEach(() => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

it("resource list matches the committed snapshot", async () => {
  const client = await connectClient(
    createServer({
      client: createFakeClient().client,
      config: loadConfig([], {}),
    }),
  );
  const { resources } = await client.listResources();
  await expect(`${JSON.stringify(resources, null, 2)}\n`).toMatchFileSnapshot(
    "./__snapshots__/resources.json",
  );
});
