import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { MopidyClient } from "./client.js";
import {
  MopidyConnectionLostError,
  MopidyOfflineError,
  MopidyServerError,
  MopidyTimeoutError,
  toErrorResult,
} from "./errors.js";
import type { Mopidy } from "./lib.js";

const URL = "ws://mopidy.test:6680/mopidy/ws";

function setup(options: { callTimeoutMs?: number } = {}) {
  let fake!: FakeMopidy;
  const client = new MopidyClient({
    url: URL,
    callTimeoutMs: options.callTimeoutMs ?? 15000,
    createMopidy: (mopidyOptions) => {
      fake = new FakeMopidy(
        mopidyOptions as unknown as Record<string, unknown>,
      );
      return fake as unknown as Mopidy;
    },
  });
  return { client, fake };
}

const getVersion = (m: Mopidy) => m.getVersion();

describe("MopidyClient", () => {
  const unhandled = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    process.on("unhandledRejection", unhandled);
  });

  afterEach(() => {
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    unhandled.mockReset();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("creates mopidy.js with bounded backoff and a stderr console", () => {
    const { fake } = setup();
    expect(fake.options).toMatchObject({
      webSocketUrl: URL,
      autoConnect: true,
      backoffDelayMin: 1000,
      backoffDelayMax: 30000,
    });
    expect(fake.options.console).toBeDefined();
    expect(fake.options.console).not.toBe(globalThis.console);
  });

  describe("connection state (F1, F2, F7)", () => {
    it("Mopidy down at startup: constructing the client does not throw and reports offline", () => {
      const { client } = setup();
      expect(client.isOnline()).toBe(false);
      expect(client.url).toBe(URL);
    });

    it("Connection comes up during the wait", async () => {
      const { client, fake } = setup();
      const result = client.call(getVersion);
      await vi.advanceTimersByTimeAsync(1000);
      fake.goOnline();
      await expect(result).resolves.toBe("4.0.0");
      expect(fake.sent).toEqual(["core.get_version"]);
    });

    it("Still offline after the wait", async () => {
      const { client, fake } = setup();
      const result = client.call(getVersion);
      const assertion =
        expect(result).rejects.toBeInstanceOf(MopidyOfflineError);
      await vi.advanceTimersByTimeAsync(5000);
      await assertion;
      await expect(result).rejects.toThrow(URL);
      fake.goOnline();
      await vi.advanceTimersByTimeAsync(1000);
      expect(fake.sent).toEqual([]);
    });

    it("Mopidy restarts", async () => {
      const { client, fake } = setup();
      fake.goOnline();
      expect(client.isOnline()).toBe(true);
      fake.goOffline();
      expect(client.isOnline()).toBe(false);
      fake.goOnline();
      expect(client.isOnline()).toBe(true);
      await expect(client.call(getVersion)).resolves.toBe("4.0.0");
    });

    it("logs connection state changes to stderr", () => {
      const stderr = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);
      const { fake } = setup();
      fake.goOnline();
      fake.goOffline();
      fake.emit("reconnectionPending", { timeToAttempt: 2000 });
      const output = stderr.mock.calls.map(([chunk]) => String(chunk)).join("");
      expect(output).toContain(`Connected to Mopidy at ${URL}`);
      expect(output).toContain("Disconnected from Mopidy");
      expect(output).toContain("2000 ms");
    });
  });

  describe("per-call timeout and error mapping (F3, F4, F5, F6)", () => {
    it("Mopidy never answers", async () => {
      const { client, fake } = setup({ callTimeoutMs: 2000 });
      fake.goOnline();
      fake.hangNext();
      const result = client.call(getVersion);
      const assertion =
        expect(result).rejects.toBeInstanceOf(MopidyTimeoutError);
      await vi.advanceTimersByTimeAsync(2000);
      await assertion;
    });

    it("Late response", async () => {
      const { client, fake } = setup({ callTimeoutMs: 2000 });
      fake.goOnline();
      fake.hangNext();
      const late = client.call(getVersion);
      const assertion = expect(late).rejects.toBeInstanceOf(MopidyTimeoutError);
      await vi.advanceTimersByTimeAsync(2000);
      await assertion;
      fake.version = "late";
      fake.releaseHung();
      fake.version = "4.2.0";
      await expect(client.call(getVersion)).resolves.toBe("4.2.0");
    });

    it("Late failure after a timeout causes no unhandled rejection", async () => {
      const { client, fake } = setup({ callTimeoutMs: 2000 });
      fake.goOnline();
      fake.hangNext();
      const result = client.call(getVersion);
      const assertion =
        expect(result).rejects.toBeInstanceOf(MopidyTimeoutError);
      await vi.advanceTimersByTimeAsync(2000);
      await assertion;
      fake.goOffline();
      await vi.advanceTimersByTimeAsync(0);
    });

    it("Drop mid-call", async () => {
      const { client, fake } = setup();
      fake.goOnline();
      fake.hangNext();
      const result = client.call(getVersion);
      await vi.advanceTimersByTimeAsync(10);
      fake.goOffline();
      await expect(result).rejects.toBeInstanceOf(MopidyConnectionLostError);
      fake.goOnline();
      await vi.advanceTimersByTimeAsync(20000);
      expect(fake.sent).toEqual(["core.get_version"]);
    });

    it("Mopidy rejects a request", async () => {
      const { client, fake } = setup();
      fake.goOnline();
      fake.failNext("Invalid URI 'foo:bar'");
      const result = client.call(getVersion);
      await expect(result).rejects.toBeInstanceOf(MopidyServerError);
      await expect(client.call(getVersion)).resolves.toBe("4.0.0");
    });

    it("maps Mopidy's message into the server error", async () => {
      const { client, fake } = setup();
      fake.goOnline();
      fake.failNext("Invalid URI 'foo:bar'");
      await expect(client.call(getVersion)).rejects.toThrow(
        "Invalid URI 'foo:bar'",
      );
    });

    it("Mopidy error detail is surfaced", async () => {
      const { client, fake } = setup();
      fake.goOnline();
      fake.failNext("Application error", {
        type: "ValidationError",
        message: "Expected a valid URI, not 'x'",
        traceback: "Traceback (most recent call last):\n  File jsonrpc.py",
      });
      const error = await client.call(getVersion).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(MopidyServerError);
      const result = toErrorResult(error as MopidyServerError);
      expect(result.isError).toBe(true);
      const text = result.content[0].text;
      expect(text).toContain("ValidationError");
      expect(text).toContain("Expected a valid URI, not 'x'");
      expect(text).not.toContain("Traceback");
      expect(text).not.toContain("jsonrpc.py");
    });

    it("Mopidy error detail without a type", async () => {
      const { client, fake } = setup();
      fake.goOnline();
      fake.failNext("Application error", { message: "Backend failed" });
      const error = await client.call(getVersion).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(MopidyServerError);
      const result = toErrorResult(error as MopidyServerError);
      expect(result.isError).toBe(true);
      const text = result.content[0].text;
      expect(text).toContain("Backend failed");
      expect(text).not.toContain("undefined");
      expect(text).not.toContain("Application error");
    });

    it.each([
      ["absent", undefined],
      ["not an object", "oops"],
      ["message not a string", { type: "ValidationError", message: 3 }],
    ])(
      "keeps Mopidy's message when the error data is %s",
      async (_name, data) => {
        const { client, fake } = setup();
        fake.goOnline();
        fake.failNext("Application error", data);
        await expect(client.call(getVersion)).rejects.toThrow(
          "Mopidy rejected the request: Application error.",
        );
      },
    );

    it("ignores an empty error type", async () => {
      const { client, fake } = setup();
      fake.goOnline();
      fake.failNext("Application error", {
        type: "",
        message: "Backend failed",
      });
      await expect(client.call(getVersion)).rejects.toThrow(
        "Mopidy rejected the request: Backend failed.",
      );
    });

    it("sets mopidyType from the Mopidy error data type", async () => {
      const { client, fake } = setup();
      fake.goOnline();
      fake.failNext("Application error", {
        type: "TracklistFull",
        message: "x",
      });
      const error = await client.call(getVersion).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(MopidyServerError);
      expect((error as MopidyServerError).mopidyType).toBe("TracklistFull");
    });

    it.each([
      ["has no type", { message: "Backend failed" }],
      ["has an empty type", { type: "", message: "x" }],
    ])(
      "leaves mopidyType undefined when the error data %s",
      async (_name, data) => {
        const { client, fake } = setup();
        fake.goOnline();
        fake.failNext("Application error", data);
        const error = await client.call(getVersion).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(MopidyServerError);
        expect((error as MopidyServerError).mopidyType).toBeUndefined();
      },
    );

    it("a per-call timeoutMs replaces the call timeout for that request only", async () => {
      const { client, fake } = setup({ callTimeoutMs: 2000 });
      fake.goOnline();
      fake.hangNext();
      const slow = client.call(getVersion, { timeoutMs: 5000 });
      let settled = false;
      slow.then(
        () => (settled = true),
        () => (settled = true),
      );
      await vi.advanceTimersByTimeAsync(4999);
      expect(settled).toBe(false);
      fake.releaseHung();
      await expect(slow).resolves.toBe(fake.version);

      fake.hangNext();
      const overridden = client.call(getVersion, { timeoutMs: 5000 });
      const overriddenAssertion = expect(overridden).rejects.toMatchObject({
        timeoutMs: 5000,
      });
      await vi.advanceTimersByTimeAsync(5000);
      await overriddenAssertion;
      await expect(overridden).rejects.toBeInstanceOf(MopidyTimeoutError);

      fake.hangNext();
      const plain = client.call(getVersion);
      const plainAssertion = expect(plain).rejects.toMatchObject({
        timeoutMs: 2000,
      });
      await vi.advanceTimersByTimeAsync(2000);
      await plainAssertion;
    });

    it("concurrent calls: one times out, the others are unaffected", async () => {
      const { client, fake } = setup({ callTimeoutMs: 2000 });
      fake.goOnline();
      fake.hangNext();
      const slow = client.call(getVersion);
      const slowAssertion =
        expect(slow).rejects.toBeInstanceOf(MopidyTimeoutError);
      const fast = client.call((m) => m.getUriSchemes());
      await expect(fast).resolves.toEqual(["file", "youtube"]);
      await vi.advanceTimersByTimeAsync(2000);
      await slowAssertion;
    });

    it("a request refused because the socket is not open maps to offline, not lost", async () => {
      const { client, fake } = setup();
      fake.goOnline();
      fake.online = false; // socket closed before mopidy.js reported the state change
      await expect(client.call(getVersion)).rejects.toBeInstanceOf(
        MopidyOfflineError,
      );
      expect(fake.sent).toEqual([]);
    });

    it("passes unexpected errors through unchanged", async () => {
      const { client, fake } = setup();
      fake.goOnline();
      const boom = new TypeError("bug in caller");
      await expect(client.call(() => Promise.reject(boom))).rejects.toBe(boom);
    });
  });

  describe("resource hygiene (F12)", () => {
    it("listeners and timers return to baseline after 1000 mixed calls", async () => {
      const { client, fake } = setup({ callTimeoutMs: 100 });
      const events = [
        "state:online",
        "state:offline",
        "reconnectionPending",
      ] as const;
      const baseline = events.map((event) => fake.listenerCount(event));
      const baseTimers = vi.getTimerCount();

      for (let i = 0; i < 1000; i += 1) {
        const kind = i % 3;
        if (kind === 0) {
          // success
          fake.goOnline();
          await client.call(getVersion);
        } else if (kind === 1) {
          // timeout
          fake.goOnline();
          fake.hangNext();
          const result = client
            .call(getVersion)
            .catch((error: unknown) => error);
          await vi.advanceTimersByTimeAsync(100);
          expect(await result).toBeInstanceOf(MopidyTimeoutError);
          fake.releaseHung();
        } else {
          // offline after the wait
          fake.goOffline();
          const result = client
            .call(getVersion)
            .catch((error: unknown) => error);
          await vi.advanceTimersByTimeAsync(5000);
          expect(await result).toBeInstanceOf(MopidyOfflineError);
        }
      }

      expect(events.map((event) => fake.listenerCount(event))).toEqual(
        baseline,
      );
      expect(vi.getTimerCount()).toBe(baseTimers);
      expect(fake.pendingCount).toBe(0);
    });
  });

  describe("many concurrent waits (MaxListeners)", () => {
    it("does not add a listener per waiting call", async () => {
      const warnings = vi.fn();
      process.on("warning", warnings);
      const { client, fake } = setup();
      const baseline = fake.listenerCount("state:online");
      const calls = Array.from({ length: 25 }, () => client.call(getVersion));
      expect(fake.listenerCount("state:online")).toBe(baseline);
      fake.goOnline();
      await expect(Promise.all(calls)).resolves.toHaveLength(25);
      await vi.advanceTimersByTimeAsync(0);
      process.off("warning", warnings);
      expect(warnings).not.toHaveBeenCalled();
    });
  });

  describe("close", () => {
    it("closes mopidy.js and rejects later calls as offline without waiting", async () => {
      const { client, fake } = setup();
      fake.goOnline();
      await client.close();
      expect(fake.closed).toBe(true);
      await expect(client.call(getVersion)).rejects.toBeInstanceOf(
        MopidyOfflineError,
      );
    });

    it("a reconnect already scheduled by mopidy.js does not open a new connection after close", async () => {
      const { client, fake } = setup();
      await client.close();
      await fake.fireScheduledReconnect();
      expect(fake.connectCount).toBe(0);
    });

    it("rejects calls that are waiting for the connection", async () => {
      const { client } = setup();
      const waiting = client.call(getVersion);
      const assertion =
        expect(waiting).rejects.toBeInstanceOf(MopidyOfflineError);
      await client.close();
      await assertion;
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("Mopidy events (state-resources groundwork)", () => {
    const EVENT_NAMES = [
      "mute_changed",
      "options_changed",
      "playback_state_changed",
      "playlist_changed",
      "playlist_deleted",
      "playlists_loaded",
      "seeked",
      "stream_title_changed",
      "track_playback_ended",
      "track_playback_paused",
      "track_playback_resumed",
      "track_playback_started",
      "tracklist_changed",
      "volume_changed",
    ];

    it("onEvent receives Mopidy events under their snake_case wire names", () => {
      const { client, fake } = setup();
      const listener = vi.fn();
      client.onEvent(listener);
      const data = { tl_track: { tlid: 1 } };

      fake.emitEvent("track_playback_started", data);

      expect(listener.mock.calls).toEqual([
        [{ name: "track_playback_started", data }],
      ]);
    });

    it("onEvent round-trips all 14 Mopidy core event names", () => {
      const { client, fake } = setup();
      const names: string[] = [];
      client.onEvent((event) => names.push(event.name));

      for (const name of EVENT_NAMES) fake.emitEvent(name);

      expect(names).toEqual(EVENT_NAMES);
    });

    it("onEvent passes {} when the event data is not an object", () => {
      const { client, fake } = setup();
      const listener = vi.fn();
      client.onEvent(listener);

      fake.emit("event", "event:playlistsLoaded", undefined);

      expect(listener.mock.calls).toEqual([
        [{ name: "playlists_loaded", data: {} }],
      ]);
    });

    it("a listener that throws is logged and the next listener still gets the event", () => {
      const { client, fake } = setup();
      const stderr = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);
      const second = vi.fn();
      client.onEvent(() => {
        throw new Error("listener bug");
      });
      client.onEvent(second);

      fake.emitEvent("seeked", { time_position: 1 });

      expect(second).toHaveBeenCalledOnce();
      expect(stderr.mock.calls.map(([line]) => String(line)).join("")).toMatch(
        /error .*listener bug/s,
      );
    });

    it("onConnectionChange reports every online and only online-to-offline transitions", () => {
      const { client, fake } = setup();
      const changes: boolean[] = [];
      client.onConnectionChange((online) => changes.push(online));

      fake.goOffline(); // failed first attempt: never online
      fake.goOnline();
      fake.goOffline();
      fake.goOffline();
      fake.goOffline();
      fake.goOffline();
      fake.goOnline();

      expect(changes).toEqual([true, false, true]);
    });

    it("a connection listener that throws is logged and the next one still runs", () => {
      const { client, fake } = setup();
      const second = vi.fn();
      client.onConnectionChange(() => {
        throw new Error("connection listener bug");
      });
      client.onConnectionChange(second);

      fake.goOnline();

      expect(second).toHaveBeenCalledWith(true);
    });

    it("unsubscribed listeners get nothing", () => {
      const { client, fake } = setup();
      const event = vi.fn();
      const connection = vi.fn();
      client.onEvent(event)();
      client.onConnectionChange(connection)();

      fake.goOnline();
      fake.emitEvent("seeked", { time_position: 1 });

      expect(event).not.toHaveBeenCalled();
      expect(connection).not.toHaveBeenCalled();
    });

    it("listeners get nothing after close", async () => {
      const { client, fake } = setup();
      const event = vi.fn();
      const connection = vi.fn();
      client.onEvent(event);
      client.onConnectionChange(connection);

      await client.close();
      fake.goOnline();
      fake.emitEvent("seeked", { time_position: 1 });

      expect(event).not.toHaveBeenCalled();
      expect(connection).not.toHaveBeenCalled();
      expect(fake.listenerCount("event")).toBe(0);
    });
  });
});
