// Single import point for mopidy.js. Its bundled type definitions (written for
// mopidy.js 1.2 / Mopidy 3.0.2) omit the error classes that mopidy.js 1.3.0
// exports at runtime (node_modules/mopidy/src/mopidy.js: Mopidy.ConnectionError,
// Mopidy.ServerError), so they are typed here once.
import Mopidy from "mopidy";

type ErrorClass = new (message: string) => Error;

const runtime = Mopidy as unknown as {
  ConnectionError: ErrorClass;
  ServerError: ErrorClass;
};

/** Rejection reason when the WebSocket is not open or closes with the request pending. */
export const ConnectionError: ErrorClass = runtime.ConnectionError;
/** Rejection reason when Mopidy answers a request with a JSON-RPC error. */
export const ServerError: ErrorClass = runtime.ServerError;

export { Mopidy };
