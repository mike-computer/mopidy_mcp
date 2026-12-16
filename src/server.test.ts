import { beforeEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../test/helpers/connect.js";
import { createFakeClient } from "../test/helpers/fake-client.js";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";

describe("createServer", () => {
  beforeEach(() => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  it("Mopidy down at startup: completes initialization and lists tools", async () => {
    const { client: mopidy, fake } = createFakeClient();
    expect(fake.online).toBe(false);
    const client = await connectClient(
      createServer({ client: mopidy, config: loadConfig([], {}) }),
    );

    expect(client.getServerVersion()).toMatchObject({ name: "mopidy-mcp" });
    const { tools } = await client.listTools();
    expect(Array.isArray(tools)).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("reports the package version", async () => {
    const { version } = (
      await import("../package.json", { with: { type: "json" } })
    ).default;
    const { client: mopidy } = createFakeClient();
    const client = await connectClient(
      createServer({ client: mopidy, config: loadConfig([], {}) }),
    );
    expect(client.getServerVersion()?.version).toBe(version);
  });
});
