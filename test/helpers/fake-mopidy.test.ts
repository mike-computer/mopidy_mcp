import { ConnectionError, ServerError } from "../../src/mopidy/lib.js";
import { describe, expect, it, vi } from "vitest";
import { FakeMopidy } from "./fake-mopidy.js";

describe("FakeMopidy", () => {
  it("emits state events like mopidy.js", () => {
    const fake = new FakeMopidy();
    const online = vi.fn();
    const offline = vi.fn();
    const state = vi.fn();
    fake.on("state:online", online);
    fake.on("state:offline", offline);
    fake.on("state", state);

    fake.goOnline();
    fake.goOffline();

    expect(online).toHaveBeenCalledOnce();
    expect(offline).toHaveBeenCalledOnce();
    expect(state.mock.calls).toEqual([["state:online"], ["state:offline"]]);
  });

  it("rejects calls with ConnectionError while offline and does not send them", async () => {
    const fake = new FakeMopidy();
    await expect(fake.getVersion()).rejects.toBeInstanceOf(ConnectionError);
    expect(fake.sent).toEqual([]);
  });

  it("answers scripted results while online", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.version = "4.1.0";
    fake.uriSchemes = ["file"];
    await expect(fake.getVersion()).resolves.toBe("4.1.0");
    await expect(fake.getUriSchemes()).resolves.toEqual(["file"]);
    expect(fake.sent).toEqual(["core.get_version", "core.get_uri_schemes"]);
  });

  it("failNext rejects the next call with ServerError", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.failNext("Unknown URI");
    await expect(fake.getVersion()).rejects.toThrow(ServerError);
    await expect(fake.getVersion()).resolves.toBe("4.0.0");
  });

  it("hangNext keeps the call pending until released", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.hangNext();
    const call = fake.getVersion();
    expect(fake.pendingCount).toBe(1);
    fake.releaseHung();
    await expect(call).resolves.toBe("4.0.0");
    expect(fake.pendingCount).toBe(0);
  });

  it("going offline rejects hung calls with ConnectionError('WebSocket closed')", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.hangNext();
    const call = fake.getVersion();
    fake.goOffline();
    await expect(call).rejects.toThrow("WebSocket closed");
  });

  it("close goes offline and records closure", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    await fake.close();
    expect(fake.closed).toBe(true);
    expect(fake.online).toBe(false);
  });
});
