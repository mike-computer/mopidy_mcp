// Typed façade over the Mopidy 4 history controller (design.md D10). mopidy.js
// types `getHistory` as Mopidy 3's object of Ref lists; Mopidy 4 sends
// `[timestampMs, Ref]` tuples, newest first.
import { controller, type Mopidy } from "./lib.js";
import type { HistoryEntryModel } from "./models.js";

export interface HistoryApi {
  /** `core.history.get_history`: every played track, newest first. */
  getHistory(): Promise<HistoryEntryModel[]>;
}

export function historyApi(mopidy: Mopidy): HistoryApi {
  return {
    getHistory: async () =>
      (await controller(
        mopidy,
        "history",
      ).getHistory()) as unknown as HistoryEntryModel[],
  };
}
