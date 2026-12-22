import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config.js";
import { createServer } from "../../src/server.js";
import { connectModernClient } from "./connect.js";
import { createFakeClient } from "./fake-client.js";
import { album, artist, eventPayload, tlTrack } from "./models.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("event test helpers", () => {
  it("eventPayload renames __model__ to model at every depth", () => {
    const payload = eventPayload({
      tl_track: tlTrack(7, {
        uri: "file:///music/song.mp3",
        name: "Song",
        artists: [artist({ name: "Artist A" })],
        album: album({ name: "Album B" }),
      }),
    });
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("__model__");
    expect(payload).toMatchObject({
      tl_track: {
        model: "TlTrack",
        tlid: 7,
        track: {
          model: "Track",
          uri: "file:///music/song.mp3",
          artists: [{ model: "Artist", name: "Artist A" }],
          album: { model: "Album", name: "Album B" },
        },
      },
    });
  });

  it("connectModernClient negotiates protocol revision 2026-07-28", async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { client } = createFakeClient();
    const deps = { client, config: loadConfig([], {}) };
    const connection = await connectModernClient((context) =>
      createServer(deps, context),
    );
    expect(connection.client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    const { tools } = await connection.client.listTools();
    expect(tools.length).toBeGreaterThan(0);
    await connection.close();
    await client.close();
  });
});
