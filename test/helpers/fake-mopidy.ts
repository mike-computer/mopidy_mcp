// Scriptable stand-in for a mopidy.js instance. Mirrors the mopidy.js 1.3.0
// behaviours the client wrapper depends on (see node_modules/mopidy/src/mopidy.js):
// - "state:online" / "state:offline" events (also mirrored on "state")
// - calls while offline reject immediately with ConnectionError
// - pending calls reject with ConnectionError("WebSocket closed") when the socket closes
// - JSON-RPC errors reject with ServerError
import { EventEmitter } from "node:events";
import { ConnectionError, ServerError } from "../../src/mopidy/lib.js";

interface Pending {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  value: unknown;
}

export class FakeMopidy extends EventEmitter {
  online = false;
  closed = false;
  /** Every method that reached the "server" (i.e. was sent while online). */
  readonly sent: string[] = [];
  version = "4.0.0";
  uriSchemes = ["file", "youtube"];

  private hangCount = 0;
  private readonly failures: { message: string; data: unknown }[] = [];
  private readonly pending = new Set<Pending>();

  constructor(readonly options: Record<string, unknown> = {}) {
    super();
  }

  // --- scripting helpers ---------------------------------------------------

  goOnline(): void {
    this.online = true;
    this.emit("state", "state:online");
    this.emit("state:online");
  }

  goOffline(): void {
    this.online = false;
    for (const call of this.pending) {
      call.reject(new ConnectionError("WebSocket closed"));
    }
    this.pending.clear();
    this.emit("state", "state:offline");
    this.emit("state:offline");
  }

  /** The next call reaches the server but never gets an answer (until released or offline). */
  hangNext(): void {
    this.hangCount += 1;
  }

  /**
   * The next call is answered with a JSON-RPC error carrying `message` and,
   * when given, `data` (set on the ServerError as mopidy.js does).
   */
  failNext(message: string, data?: unknown): void {
    this.failures.push({ message, data });
  }

  /** Answer every hung call now (simulates a late response). */
  releaseHung(): void {
    for (const call of this.pending) {
      call.resolve(call.value);
    }
    this.pending.clear();
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  // --- generic call path, used by API methods (and by tests for other methods) ---

  invoke<T>(method: string, answer: () => T): Promise<T> {
    if (!this.online) {
      return Promise.reject(new ConnectionError("WebSocket is closed"));
    }
    this.sent.push(method);
    const failure = this.failures.shift();
    if (failure !== undefined) {
      const error = new ServerError(failure.message);
      if (failure.data !== undefined) error.data = failure.data;
      return Promise.reject(error);
    }
    if (this.hangCount > 0) {
      this.hangCount -= 1;
      return new Promise<T>((resolve, reject) => {
        this.pending.add({
          method,
          resolve: resolve as (value: unknown) => void,
          reject,
          value: answer(),
        });
      });
    }
    return Promise.resolve(answer());
  }

  // --- mopidy.js API surface ---------------------------------------------------

  getVersion(): Promise<string> {
    return this.invoke("core.get_version", () => this.version);
  }

  getUriSchemes(): Promise<string[]> {
    return this.invoke("core.get_uri_schemes", () => [...this.uriSchemes]);
  }

  /** Number of times connect() actually opened a (simulated) WebSocket. */
  connectCount = 0;

  connect(): Promise<void> {
    this.connectCount += 1;
    return Promise.resolve();
  }

  /**
   * mopidy.js schedules `this.connect()` from a backoff timer that close()
   * cannot cancel (node_modules/mopidy/src/mopidy.js, _reconnect). Simulates
   * that timer firing.
   */
  fireScheduledReconnect(): Promise<void> {
    return this.connect();
  }

  close(): Promise<void> {
    this.closed = true;
    if (this.online) {
      this.goOffline();
    }
    return Promise.resolve();
  }
}
