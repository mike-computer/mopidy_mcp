// Single import point for mopidy.js. Its bundled type definitions (written for
// mopidy.js 1.2 / Mopidy 3.0.2) omit the error classes that mopidy.js 1.3.0
// exports at runtime (node_modules/mopidy/src/mopidy.js: Mopidy.ConnectionError,
// Mopidy.ServerError), so they are typed here once.
import Mopidy from "mopidy";

type ErrorClass = new (message: string) => Error;

/**
 * A JSON-RPC error from Mopidy. mopidy.js sets `code` and `data` after
 * construction (_handleResponse); Mopidy puts the real cause in
 * `data.type` / `data.message` and sends "Application error" as the message.
 */
export interface ServerErrorInstance extends Error {
  code?: number;
  data?: unknown;
}

type ServerErrorClass = new (message: string) => ServerErrorInstance;

const runtime = Mopidy as unknown as {
  ConnectionError: ErrorClass;
  ServerError: ServerErrorClass;
};

/** Rejection reason when the WebSocket is not open or closes with the request pending. */
export const ConnectionError: ErrorClass = runtime.ConnectionError;
/** Rejection reason when Mopidy answers a request with a JSON-RPC error. */
export const ServerError: ServerErrorClass = runtime.ServerError;

export { Mopidy };

type ControllerKey =
  "library" | "playback" | "tracklist" | "playlists" | "mixer" | "history";

/**
 * A core controller of a connected mopidy.js instance. mopidy.js creates the
 * controllers from `core.describe` before it emits "state:online", so this only
 * throws if called outside `MopidyClient.call` (design.md D9).
 */
export function controller<K extends ControllerKey>(
  mopidy: Mopidy,
  key: K,
): NonNullable<Mopidy[K]> {
  const found = mopidy[key];
  if (found === undefined) throw new Error("Mopidy core API is not loaded");
  return found;
}
