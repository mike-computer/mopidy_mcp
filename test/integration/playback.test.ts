// Integration: playback tools against the dev Mopidy (no sound card, audio goes
// to a fakesink, so state and position behave realistically).
import { beforeAll, describe, expect, it } from "vitest";
import {
  addTones,
  discoverTones,
  useServer,
  type AddResult,
  type Entry,
  type Status,
  type TracklistPage,
} from "./helpers.js";

describe("playback tools", () => {
  const server = useServer();
  let tones: string[] = [];

  beforeAll(async () => {
    tones = await discoverTones(server);
  });

  const status = () => server.ok<Status>("playback_get_status");
  const tlids = (added: AddResult) => added.added.map((entry) => entry.tlid);

  it("Status with nothing selected", async () => {
    expect(await status()).toEqual({ state: "stopped", positionMs: 0 });
  });

  it("Play on an empty tracklist", async () => {
    const text = await server.fail("playback_play");
    expect(text).toMatch(/tracklist is empty/);
    expect(text).toContain("tracklist_add");
  });

  it("Play an unknown tlid", async () => {
    await addTones(server, tones);
    const text = await server.fail("playback_play", { tlid: 999_999 });
    expect(text).toContain("999999");
    expect(text).toContain("tracklist_list");
    expect((await status()).state).toBe("stopped");
  });

  it("Invalid tlid is rejected before Mopidy is called", async () => {
    await addTones(server, tones);
    const text = await server.fail("playback_play", { tlid: 0 });
    expect(text).toMatch(/tlid/);
    expect((await status()).state).toBe("stopped");
  });

  it("Play starts playback when stopped", async () => {
    const added = await addTones(server, tones);
    const result = await server.ok<Status>("playback_play");
    expect(result.state).toBe("playing");
    expect(result.track).toMatchObject({
      uri: tones[0],
      tlid: tlids(added)[0],
    });
  });

  it("Status while a track is playing", async () => {
    await addTones(server, tones);
    await server.ok("playback_play");
    const result = await status();
    expect(result.state).toBe("playing");
    expect(result.track?.durationMs).toBeGreaterThan(25_000);
    expect(result.positionMs).toBeGreaterThanOrEqual(0);
    expect(result.positionMs).toBeLessThan(result.track?.durationMs ?? 0);
  });

  it("Play a track by tlid", async () => {
    const added = await addTones(server, tones);
    const target = tlids(added)[2] ?? 0;
    const result = await server.ok<Status>("playback_play", { tlid: target });
    expect(result.state).toBe("playing");
    expect(result.track?.tlid).toBe(target);
  });

  it("Play while already playing does not restart", async () => {
    await addTones(server, tones);
    await server.ok("playback_play");
    await server.ok("playback_seek", { positionMs: 10_000 });
    const result = await server.ok<Status>("playback_play");
    expect(result.state).toBe("playing");
    expect(result.positionMs).toBeGreaterThanOrEqual(10_000);
  });

  it("Play the current track by tlid restarts it", async () => {
    const added = await addTones(server, tones);
    await server.ok("playback_play");
    await server.ok("playback_seek", { positionMs: 10_000 });
    const result = await server.ok<Status>("playback_play", {
      tlid: tlids(added)[0],
    });
    expect(result.state).toBe("playing");
    expect(result.positionMs).toBeLessThan(5_000);
  });

  it("Pause a playing track", async () => {
    await addTones(server, tones);
    await server.ok("playback_play");
    const paused = await server.ok<Status>("playback_pause");
    expect(paused.state).toBe("paused");
    expect(paused.track?.uri).toBe(tones[0]);
    expect((await status()).state).toBe("paused");
  });

  it("Pause when already paused", async () => {
    await addTones(server, tones);
    await server.ok("playback_play");
    await server.ok("playback_pause");
    const again = await server.ok<Status>("playback_pause");
    expect(again.state).toBe("paused");
  });

  it("Pause when stopped", async () => {
    await addTones(server, tones);
    const text = await server.fail("playback_pause");
    expect(text).toMatch(/stopped/);
    expect(text).toContain("playback_play");
  });

  it("Play resumes when paused", async () => {
    await addTones(server, tones);
    await server.ok("playback_play");
    await server.ok("playback_seek", { positionMs: 8_000 });
    const paused = await server.ok<Status>("playback_pause");
    const resumed = await server.ok<Status>("playback_play");
    expect(resumed.state).toBe("playing");
    expect(resumed.track?.tlid).toBe(paused.track?.tlid);
    expect(resumed.positionMs).toBeGreaterThanOrEqual(paused.positionMs);
  });

  it("Stop keeps the current track selected", async () => {
    const added = await addTones(server, tones);
    await server.ok("playback_play");
    const stopped = await server.ok<Status>("playback_stop");
    expect(stopped).toMatchObject({ state: "stopped", positionMs: 0 });
    expect(stopped.track?.tlid).toBe(tlids(added)[0]);
    const restarted = await server.ok<Status>("playback_play");
    expect(restarted.state).toBe("playing");
    expect(restarted.track?.tlid).toBe(tlids(added)[0]);
  });

  // Mopidy 4 removes the stopped track under consume only when its audio
  // layer reports a stream change after the stop, which does not always
  // happen, so either outcome is valid.
  it("Stop in consume mode removes the stopped track or keeps it", async () => {
    const added = await addTones(server, tones, 1);
    await server.ok("tracklist_set_options", { consume: true });
    await server.ok("playback_play");
    const stopped = await server.ok<Status>("playback_stop");
    expect(stopped.state).toBe("stopped");
    expect(stopped.positionMs).toBe(0);
    if (stopped.track === undefined) {
      // A removal is final, so the tracklist must be empty from now on.
      const page = await server.ok<TracklistPage>("tracklist_list");
      expect(page.total).toBe(0);
    } else {
      // Mopidy may still remove it later, so only the result is checked.
      expect(stopped.track.tlid).toBe(tlids(added)[0]);
    }
  });

  it("Next track", async () => {
    const added = await addTones(server, tones);
    await server.ok("playback_play");
    const next = await server.ok<Status>("playback_next");
    expect(next.state).toBe("playing");
    expect(next.track?.tlid).toBe(tlids(added)[1]);
  });

  it("Next at the end of the tracklist with repeat off", async () => {
    const added = await addTones(server, tones);
    await server.ok("playback_play", { tlid: tlids(added)[2] });
    const text = await server.fail("playback_next");
    expect(text).toMatch(/no next track/);
    expect((await status()).track?.tlid).toBe(tlids(added)[2]);
  });

  it("Next at the end of the tracklist with repeat on", async () => {
    const added = await addTones(server, tones);
    await server.ok("tracklist_set_options", { repeat: true });
    await server.ok("playback_play", { tlid: tlids(added)[2] });
    const next = await server.ok<Status>("playback_next");
    expect(next.track?.tlid).toBe(tlids(added)[0]);
  });

  it("Next with no current track", async () => {
    await addTones(server, tones);
    const text = await server.fail("playback_next");
    expect(text).toMatch(/no track is playing, paused or selected/);
  });

  it("Previous track", async () => {
    const added = await addTones(server, tones);
    await server.ok("playback_play", { tlid: tlids(added)[1] });
    const previous = await server.ok<Status>("playback_previous");
    expect(previous.track?.tlid).toBe(tlids(added)[0]);
  });

  it("Previous at the start of the tracklist with repeat off", async () => {
    await addTones(server, tones);
    await server.ok("playback_play");
    const text = await server.fail("playback_previous");
    expect(text).toMatch(/no previous track/);
  });

  it("Seek within the current track", async () => {
    await addTones(server, tones);
    await server.ok("playback_play");
    const result = await server.ok<Status>("playback_seek", {
      positionMs: 12_000,
    });
    expect(result.state).toBe("playing");
    expect(result.positionMs).toBeGreaterThanOrEqual(12_000);
    expect(result.positionMs).toBeLessThan(20_000);
  });

  it("Seek while paused", async () => {
    await addTones(server, tones);
    await server.ok("playback_play");
    await server.ok("playback_pause");
    const result = await server.ok<Status>("playback_seek", {
      positionMs: 5_000,
    });
    expect(result).toMatchObject({ state: "paused", positionMs: 5_000 });
  });

  it("Negative seek position is rejected before Mopidy is called", async () => {
    await addTones(server, tones);
    await server.ok("playback_play");
    const text = await server.fail("playback_seek", { positionMs: -1 });
    expect(text).toMatch(/positionMs/);
  });

  it("Seek while stopped", async () => {
    await addTones(server, tones);
    const text = await server.fail("playback_seek", { positionMs: 1_000 });
    expect(text).toMatch(/no track is playing or paused/);
  });

  it("Seek beyond the track length", async () => {
    await addTones(server, tones);
    const played = await server.ok<Status>("playback_play");
    const duration = played.track?.durationMs ?? 0;
    const text = await server.fail("playback_seek", {
      positionMs: duration + 10_000,
    });
    expect(text).toContain(String(duration));
    expect((await status()).state).toBe("playing");
  });

  it("History lists recently played tracks newest first", async () => {
    const added = await addTones(server, tones);
    await server.ok("playback_play", { tlid: tlids(added)[0] });
    await server.ok("playback_play", { tlid: tlids(added)[1] });
    const history = await server.ok<{
      items: { uri: string; playedAtMs: number }[];
      total: number;
    }>("playback_get_history", { limit: 2 });
    expect(history.items.map((item) => item.uri)).toEqual([tones[1], tones[0]]);
    expect(history.items[0]?.playedAtMs).toBeGreaterThanOrEqual(
      history.items[1]?.playedAtMs ?? Infinity,
    );
  });

  it("History is paginated", async () => {
    const added = await addTones(server, tones);
    await server.ok("playback_play", { tlid: tlids(added)[0] });
    await server.ok("playback_play", { tlid: tlids(added)[1] });
    const first = await server.ok<{
      items: unknown[];
      total: number;
      nextOffset: number | null;
    }>("playback_get_history", { limit: 1 });
    expect(first.items).toHaveLength(1);
    expect(first.total).toBeGreaterThanOrEqual(2);
    expect(first.nextOffset).toBe(1);
    const second = await server.ok<{ items: Entry[] }>("playback_get_history", {
      limit: 1,
      offset: 1,
    });
    expect(second.items).toHaveLength(1);
  });
});
