import { describe, expect, it } from "vitest";
import { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { ref } from "../../test/helpers/models.js";
import { historyApi } from "./history.js";
import type { Mopidy } from "./lib.js";

describe("historyApi", () => {
  it("getHistory sends core.history.get_history and passes the [timestamp, Ref] tuples through", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    const entries = [
      [1797416700555, ref("youtube:video:RUMRPiddoYM", "A", "track")],
      [1797416612156, ref("file:///music/tone-440.wav", "", "track")],
    ];
    fake.respond("core.history.get_history", entries);
    await expect(
      historyApi(fake as unknown as Mopidy).getHistory(),
    ).resolves.toEqual(entries);
    expect(fake.calls).toEqual([
      { method: "core.history.get_history", params: undefined },
    ]);
  });
});
