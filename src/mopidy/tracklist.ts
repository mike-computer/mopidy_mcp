// Typed façade over the Mopidy 4 tracklist controller (design.md D10, D-C).
// The mopidy.js types describe Mopidy 3.0.2 (string criteria values, models
// without nulls), so the casts to the wire models live here. Later changes add
// their tracklist methods to this file.
import { controller, type Mopidy } from "./lib.js";
import type { TlTrackModel } from "./models.js";

/**
 * `core.tracklist.remove` criteria. Mopidy combines the keys with AND: an entry
 * is removed only if its tlid is in `tlid` and its URI is in `uri` (each key
 * that is present). Within one list, any value matches.
 */
export type TracklistCriteria = { tlid?: number[]; uri?: string[] };

/** The four tracklist playback options. Not a Mopidy model. */
export interface TracklistOptions {
  random: boolean;
  repeat: boolean;
  single: boolean;
  consume: boolean;
}

export interface TracklistApi {
  /** `core.tracklist.add`; `at_position` is sent only when given. Returns the new entries. */
  add(uris: readonly string[], atPosition?: number): Promise<TlTrackModel[]>;
  /**
   * `core.tracklist.remove`; returns the removed entries. Throws before
   * sending when the criteria are `{}` or any given list is empty: Mopidy
   * 4.0.5 removes every other entry for empty criteria (design.md R6), and
   * dropping an empty list would widen an AND match that removes nothing.
   */
  remove(criteria: TracklistCriteria): Promise<TlTrackModel[]>;
  clear(): Promise<void>;
  /** Moves positions `start` (inclusive) to `end` (exclusive) to `toPosition`. */
  move(start: number, end: number, toPosition: number): Promise<void>;
  /** Shuffles from `start` to `end` (exclusive), or to the end when `end` is omitted. */
  shuffle(start: number, end?: number): Promise<void>;
  slice(start: number, end: number): Promise<TlTrackModel[]>;
  getLength(): Promise<number>;
  getVersion(): Promise<number>;
  /** Position of the entry with `tlid`, or of the current entry without one; null if none. */
  index(tlid?: number): Promise<number | null>;
  /** The tlid played when the current track ends; null if playback will stop. */
  getEotTlid(): Promise<number | null>;
  /** The tlid `next` would change to; with no current track, the first tlid. */
  getNextTlid(): Promise<number | null>;
  /** The tlid `previous` would change to; the current one with repeat, random or consume on. */
  getPreviousTlid(): Promise<number | null>;
  getOptions(): Promise<TracklistOptions>;
  setOption(name: keyof TracklistOptions, value: boolean): Promise<void>;
}

export function tracklistApi(mopidy: Mopidy): TracklistApi {
  const tracklist = (): Mopidy.core.TracklistController =>
    controller(mopidy, "tracklist");
  const setters = {
    random: (value: boolean) => tracklist().setRandom({ value }),
    repeat: (value: boolean) => tracklist().setRepeat({ value }),
    single: (value: boolean) => tracklist().setSingle({ value }),
    consume: (value: boolean) => tracklist().setConsume({ value }),
  };
  return {
    add: async (uris, atPosition) =>
      (await tracklist().add({
        uris: [...uris],
        ...(atPosition === undefined ? {} : { at_position: atPosition }),
      })) as unknown as TlTrackModel[],
    remove: async (criteria) => {
      const lists = [criteria.tlid, criteria.uri].filter(
        (list) => list !== undefined,
      );
      if (lists.length === 0 || lists.some((list) => list.length === 0))
        throw new Error(
          "Refusing to send tracklist.remove with empty criteria",
        );
      const sent: TracklistCriteria = {
        ...(criteria.tlid === undefined ? {} : { tlid: [...criteria.tlid] }),
        ...(criteria.uri === undefined ? {} : { uri: [...criteria.uri] }),
      };
      return (await tracklist().remove({
        // mopidy.js types the values as strings; Mopidy 4 needs int tlids.
        criteria: sent as unknown as Record<string, string[]>,
      })) as unknown as TlTrackModel[];
    },
    clear: () => tracklist().clear(),
    move: (start, end, toPosition) =>
      tracklist().move({ start, end, to_position: toPosition }),
    shuffle: (start, end) =>
      tracklist().shuffle({ start, ...(end === undefined ? {} : { end }) }),
    slice: async (start, end) =>
      (await tracklist().slice({ start, end })) as unknown as TlTrackModel[],
    getLength: () => tracklist().getLength(),
    getVersion: () => tracklist().getVersion(),
    index: (tlid) => tracklist().index(tlid === undefined ? {} : { tlid }),
    getEotTlid: () => tracklist().getEotTlid(),
    getNextTlid: () => tracklist().getNextTlid(),
    getPreviousTlid: () => tracklist().getPreviousTlid(),
    getOptions: async () => {
      const [random, repeat, single, consume] = await Promise.all([
        tracklist().getRandom(),
        tracklist().getRepeat(),
        tracklist().getSingle(),
        tracklist().getConsume(),
      ]);
      return { random, repeat, single, consume };
    },
    setOption: (name, value) => setters[name](value),
  };
}
