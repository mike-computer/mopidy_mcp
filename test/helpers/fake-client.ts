// A real MopidyClient wired to a FakeMopidy, for tests above the client layer.
import { MopidyClient } from "../../src/mopidy/client.js";
import type { Mopidy } from "../../src/mopidy/lib.js";
import { FakeMopidy } from "./fake-mopidy.js";

export function createFakeClient(
  options: { url?: string; callTimeoutMs?: number } = {},
): {
  client: MopidyClient;
  fake: FakeMopidy;
} {
  let fake!: FakeMopidy;
  const client = new MopidyClient({
    url: options.url ?? "ws://mopidy.test:6680/mopidy/ws",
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
