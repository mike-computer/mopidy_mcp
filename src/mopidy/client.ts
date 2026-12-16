// The single Mopidy connection. Owns connection state, the bounded wait for
// the connection, per-call timeouts and error mapping, so tools never deal
// with mopidy.js connection semantics (design.md D4).
import { log } from "../log.js";
import {
  MopidyConnectionLostError,
  MopidyOfflineError,
  MopidyServerError,
  MopidyTimeoutError,
} from "./errors.js";
import {
  ConnectionError,
  Mopidy,
  ServerError,
  type ServerErrorInstance,
} from "./lib.js";

export interface MopidyClientOptions {
  url: string;
  callTimeoutMs: number;
  /** How long a call waits for the connection before failing as offline. */
  connectWaitMs?: number;
  /** Seam for tests; defaults to a real mopidy.js instance. */
  createMopidy?: (options: Mopidy.Options) => Mopidy;
}

// mopidy.js rejects requests still pending when the socket closes with exactly
// this message (node_modules/mopidy/src/mopidy.js, _cleanup). Other
// ConnectionError messages mean the request was never sent.
const IN_FLIGHT_CLOSE_MESSAGE = "WebSocket closed";

/**
 * The caller-facing detail of a Mopidy JSON-RPC error (design.md D8):
 * `type: message` from the error data when present, never the traceback.
 */
function serverErrorDetail(error: ServerErrorInstance): string {
  const data = error.data;
  if (typeof data !== "object" || data === null) return error.message;
  const { type, message } = data as { type?: unknown; message?: unknown };
  if (typeof message !== "string") return error.message;
  return typeof type === "string" && type !== ""
    ? `${type}: ${message}`
    : message;
}

/** Mopidy's exception class name from the error data, when it is a non-empty string. */
function serverErrorType(error: ServerErrorInstance): string | undefined {
  const data = error.data;
  if (typeof data !== "object" || data === null) return undefined;
  const { type } = data as { type?: unknown };
  return typeof type === "string" && type !== "" ? type : undefined;
}

export class MopidyClient {
  readonly url: string;
  private readonly callTimeoutMs: number;
  private readonly connectWaitMs: number;
  private readonly mopidy: Mopidy;
  private online = false;
  private closed = false;
  /**
   * Calls currently waiting for the connection. They share the client's single
   * "state:online" listener instead of adding one each (no MaxListeners warning).
   */
  private readonly waiters = new Set<{
    resolve: () => void;
    reject: () => void;
  }>();

  private readonly onOnline = (): void => {
    this.online = true;
    log.info(`Connected to Mopidy at ${this.url}`);
    for (const waiter of this.waiters) waiter.resolve();
  };

  private readonly onOffline = (): void => {
    const wasOnline = this.online;
    this.online = false;
    if (wasOnline) {
      log.warn(
        `Disconnected from Mopidy at ${this.url}; reconnecting automatically`,
      );
    }
  };

  private readonly onReconnectionPending = ({
    timeToAttempt,
  }: {
    timeToAttempt: number;
  }): void => {
    if (!this.closed) {
      log.info(
        `Mopidy unreachable at ${this.url}; next attempt in ${timeToAttempt} ms`,
      );
    }
  };

  constructor(options: MopidyClientOptions) {
    this.url = options.url;
    this.callTimeoutMs = options.callTimeoutMs;
    this.connectWaitMs = options.connectWaitMs ?? 5000;
    const createMopidy =
      options.createMopidy ?? ((mopidyOptions) => new Mopidy(mopidyOptions));
    this.mopidy = createMopidy({
      webSocketUrl: this.url,
      autoConnect: true,
      backoffDelayMin: 1000,
      backoffDelayMax: 30000,
      console: log.console,
    });
    this.mopidy.on("state:online", this.onOnline);
    this.mopidy.on("state:offline", this.onOffline);
    this.mopidy.on("reconnectionPending", this.onReconnectionPending);
  }

  isOnline(): boolean {
    return this.online && !this.closed;
  }

  /**
   * Runs one Mopidy request. Waits up to connectWaitMs for the connection,
   * then applies the call timeout, or `options.timeoutMs` for this request
   * when given. Never retries: Mopidy calls are not idempotent in general.
   */
  async call<T>(
    request: (mopidy: Mopidy) => Promise<T>,
    options: { timeoutMs?: number } = {},
  ): Promise<T> {
    if (!this.isOnline()) {
      await this.waitForOnline();
    }

    const timeoutMs = options.timeoutMs ?? this.callTimeoutMs;
    const pending = request(this.mopidy);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new MopidyTimeoutError(timeoutMs));
      }, timeoutMs);
    });
    // A request that loses the race may still settle later; observe it so a
    // late rejection is not reported as unhandled.
    pending.catch(() => undefined);

    try {
      return await Promise.race([pending, timeout]);
    } catch (error) {
      throw this.mapError(error);
    } finally {
      clearTimeout(timer);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters) waiter.reject();
    this.mopidy.off("state:online", this.onOnline);
    this.mopidy.off("state:offline", this.onOffline);
    this.mopidy.off("reconnectionPending", this.onReconnectionPending);
    this.online = false;
    // mopidy.js close() cannot cancel a reconnect timer that is already
    // scheduled; when it fires it calls connect() and opens a new socket.
    // Neutralise connect so a closed client never reconnects. (The pending
    // timer itself may still delay process exit by up to backoffDelayMax.)
    this.mopidy.connect = () => Promise.resolve();
    await this.mopidy.close();
  }

  private waitForOnline(): Promise<void> {
    if (this.closed) {
      return Promise.reject(new MopidyOfflineError(this.url));
    }
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        resolve: () => {
          settle();
          resolve();
        },
        reject: () => {
          settle();
          reject(new MopidyOfflineError(this.url));
        },
      };
      const timer = setTimeout(waiter.reject, this.connectWaitMs);
      const settle = (): void => {
        clearTimeout(timer);
        this.waiters.delete(waiter);
      };
      this.waiters.add(waiter);
    });
  }

  private mapError(error: unknown): unknown {
    if (error instanceof MopidyTimeoutError) return error;
    if (error instanceof ServerError)
      return new MopidyServerError(
        serverErrorDetail(error),
        serverErrorType(error),
      );
    if (error instanceof ConnectionError) {
      return error.message === IN_FLIGHT_CLOSE_MESSAGE
        ? new MopidyConnectionLostError()
        : new MopidyOfflineError(this.url);
    }
    return error;
  }
}
