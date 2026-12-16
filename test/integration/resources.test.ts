// Integration: state resources and their update notifications against the dev
// Mopidy, over the spawned stdio server (a 2025-era client). Only
// `file:///music` content is used.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { collectUpdates } from "../helpers/resource-updates.js";
import {
  addTones,
  discoverTones,
  playlistName,
  useServer,
  type MixerState,
  type Status,
} from "./helpers.js";

const PLAYBACK = "mopidy://playback";
const TRACKLIST = "mopidy://tracklist";
const MIXER = "mopidy://mixer";
const PLAYLISTS = "mopidy://playlists";
const ALL = [PLAYBACK, TRACKLIST, MIXER, PLAYLISTS];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("state resources", () => {
  const server = useServer();
  let tones: string[] = [];

  beforeAll(async () => {
    tones = await discoverTones(server);
  });

  async function readJson(uri: string): Promise<unknown> {
    const { contents } = await server.client.readResource(
      { uri },
      { cacheMode: "bypass" },
    );
    const [content] = contents as [
      { uri: string; text: string; mimeType?: string },
    ];
    expect(content.mimeType).toBe("application/json");
    return JSON.parse(content.text);
  }

  it("Playback resource matches playback_get_status", async () => {
    await addTones(server, tones);
    await server.ok<Status>("playback_play");

    const resource = (await readJson(PLAYBACK)) as Status;
    const tool = await server.ok<Status>("playback_get_status");

    expect(resource.state).toBe("playing");
    const { positionMs: resourcePosition, ...resourceRest } = resource;
    const { positionMs: toolPosition, ...toolRest } = tool;
    expect(resourceRest).toEqual(toolRest);
    expect(Math.abs(resourcePosition - toolPosition)).toBeLessThanOrEqual(1500);
  });

  it("Subscribed stdio client receives updates", async () => {
    const updates = collectUpdates(server.client);
    for (const uri of ALL) await server.client.subscribeResource({ uri });
    // Notifications of the beforeEach reset can still arrive after subscribing.
    await sleep(400);
    updates.length = 0;

    const { volume } = await server.ok<MixerState>("mixer_get_state");
    const actions: [string, () => Promise<unknown>, string][] = [
      ["tracklist_add", () => addTones(server, tones), TRACKLIST],
      ["playback_play", () => server.ok("playback_play"), PLAYBACK],
      [
        "playback_seek",
        () => server.ok("playback_seek", { positionMs: 10_000 }),
        PLAYBACK,
      ],
      [
        "mixer_set_state",
        () => server.ok("mixer_set_state", { volume: volume === 37 ? 38 : 37 }),
        MIXER,
      ],
      [
        "tracklist_set_options",
        () => server.ok("tracklist_set_options", { repeat: true }),
        TRACKLIST,
      ],
      [
        "playlists_create",
        () => server.ok("playlists_create", { name: playlistName("events") }),
        PLAYLISTS,
      ],
    ];

    for (const [name, action, expected] of actions) {
      updates.length = 0;
      await action();
      // Within 2 s of the call returning.
      await vi.waitFor(
        () => {
          expect(
            updates.some((update) => update.uri === expected),
            `${name} notified ${expected}`,
          ).toBe(true);
        },
        { timeout: 2000, interval: 25 },
      );
      // Let trailing windows close before counting.
      await sleep(400);
      for (const uri of ALL) {
        const count = updates.filter((update) => update.uri === uri).length;
        expect(count, `${name}: notifications for ${uri}`).toBeLessThanOrEqual(
          2,
        );
      }
    }

    for (const uri of ALL) await server.client.unsubscribeResource({ uri });
  });
});
