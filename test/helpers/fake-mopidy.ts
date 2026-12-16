// Scriptable stand-in for a mopidy.js instance. Mirrors the mopidy.js 1.3.0
// behaviours the client wrapper depends on (see node_modules/mopidy/src/mopidy.js):
// - "state:online" / "state:offline" events (also mirrored on "state")
// - calls while offline reject immediately with ConnectionError
// - pending calls reject with ConnectionError("WebSocket closed") when the socket closes
// - JSON-RPC errors reject with ServerError (with `data` set, as mopidy.js does)
// Controller methods (`fake.library.browse(params)`) answer only what a test
// scripted with `respond`; any other method is recorded in `unexpectedCalls`
// and rejects, so tool tests can assert that nothing unscripted was called
// (design.md S7).
import { EventEmitter } from "node:events";
import { ConnectionError, ServerError } from "../../src/mopidy/lib.js";

interface Pending {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  value: unknown;
}

/** A scripted result (JSON value), or a function of the JSON-RPC params returning it. */
type Answer =
  ((params: unknown) => unknown) | object | string | number | boolean | null;

interface RecordedCall {
  method: string;
  params: unknown;
}

export class FakeMopidy extends EventEmitter {
  online = false;
  closed = false;
  /** Every method that reached the "server" (i.e. was sent while online). */
  readonly sent: string[] = [];
  /** Every call that reached the "server", with its params. */
  readonly calls: RecordedCall[] = [];
  /** Calls of methods no test scripted with `respond`. Tool tests assert it stays empty. */
  readonly unexpectedCalls: RecordedCall[] = [];
  version = "4.0.0";
  uriSchemes = ["file", "youtube"];
  /** Default answer for `core.playlists.get_uri_schemes`. */
  playlistUriSchemes = ["m3u"];

  private hangCount = 0;
  private readonly methodHangs = new Map<string, number>();
  private readonly failures: { message: string; data: unknown }[] = [];
  private readonly methodFailures = new Map<
    string,
    { message: string; data: unknown }[]
  >();
  private readonly pending = new Set<Pending>();
  private readonly answers = new Map<string, Answer>([
    ["core.get_version", () => this.version],
    ["core.get_uri_schemes", () => [...this.uriSchemes]],
    ["core.playlists.get_uri_schemes", () => [...this.playlistUriSchemes]],
  ]);

  constructor(readonly options: Record<string, unknown> = {}) {
    super();
  }

  /**
   * Scripts a JSON-RPC method by its Mopidy name (`"core.library.browse"`).
   * `answer` is the result, or a function of the params returning it.
   */
  respond(method: string, answer: Answer): void {
    this.answers.set(method, answer);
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

  /**
   * Emits a Mopidy core event by its wire name (`"track_playback_started"`),
   * as mopidy.js `_handleEvent` does: `("event", "event:<camelCase>", data)`,
   * then `("event:<camelCase>", data)`.
   */
  emitEvent(name: string, data: Record<string, unknown> = {}): void {
    const camel = name.replace(/_([a-z])/g, (_match, letter: string) =>
      letter.toUpperCase(),
    );
    this.emit("event", `event:${camel}`, data);
    this.emit(`event:${camel}`, data);
  }

  /** The next call reaches the server but never gets an answer (until released or offline). */
  hangNext(): void {
    this.hangCount += 1;
  }

  /**
   * The next call of `method` only (by its Mopidy name) reaches the server, is
   * recorded, and gets no answer until `releaseHung` (which delivers the
   * scripted answer) or `goOffline`. Other methods are answered normally. It
   * does not script an answer. Checked after `failOn` and `failNext`, before
   * `hangNext`; offline calls reject with ConnectionError and keep it queued.
   */
  hangOn(method: string): void {
    this.methodHangs.set(method, (this.methodHangs.get(method) ?? 0) + 1);
  }

  /**
   * The next call is answered with a JSON-RPC error carrying `message` and,
   * when given, `data` (set on the ServerError as mopidy.js does).
   */
  failNext(message: string, data?: unknown): void {
    this.failures.push({ message, data });
  }

  /**
   * The next call of `method` only (by its Mopidy name) is answered with a
   * JSON-RPC error, like `failNext`; other methods are answered normally. It is
   * checked before `failNext`, and a method with a queued failure counts as
   * scripted. Offline calls reject with ConnectionError and keep it queued.
   */
  failOn(method: string, message: string, data?: unknown): void {
    const queue = this.methodFailures.get(method) ?? [];
    queue.push({ message, data });
    this.methodFailures.set(method, queue);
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

  invoke<T>(method: string, answer: () => T, params?: unknown): Promise<T> {
    if (!this.online) {
      return Promise.reject(new ConnectionError("WebSocket is closed"));
    }
    this.sent.push(method);
    this.calls.push({ method, params });
    const failure =
      this.methodFailures.get(method)?.shift() ?? this.failures.shift();
    if (failure !== undefined) {
      const error = new ServerError(failure.message);
      if (failure.data !== undefined) error.data = failure.data;
      return Promise.reject(error);
    }
    const methodHangs = this.methodHangs.get(method) ?? 0;
    if (methodHangs > 0 || this.hangCount > 0) {
      if (methodHangs > 0) this.methodHangs.set(method, methodHangs - 1);
      else this.hangCount -= 1;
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

  /** Calls a method by its Mopidy name with the answer scripted by `respond`. */
  private request(method: string, params?: unknown): Promise<unknown> {
    const failureQueued = (this.methodFailures.get(method)?.length ?? 0) > 0;
    if (!this.answers.has(method) && !failureQueued) {
      this.unexpectedCalls.push({ method, params });
      return Promise.reject(
        new Error(`FakeMopidy: no answer scripted for ${method}`),
      );
    }
    const answer = this.answers.get(method);
    return this.invoke(
      method,
      () =>
        typeof answer === "function"
          ? (answer as (params: unknown) => unknown)(params)
          : answer,
      params,
    );
  }

  // --- mopidy.js API surface ---------------------------------------------------

  getVersion(): Promise<string> {
    return this.request("core.get_version") as Promise<string>;
  }

  getUriSchemes(): Promise<string[]> {
    return this.request("core.get_uri_schemes") as Promise<string[]>;
  }

  readonly library = {
    browse: (params: unknown) => this.request("core.library.browse", params),
    search: (params: unknown) => this.request("core.library.search", params),
    lookup: (params: unknown) => this.request("core.library.lookup", params),
    getImages: (params: unknown) =>
      this.request("core.library.get_images", params),
  };

  readonly tracklist = {
    add: (params?: unknown) => this.request("core.tracklist.add", params),
    remove: (params?: unknown) => this.request("core.tracklist.remove", params),
    clear: (params?: unknown) => this.request("core.tracklist.clear", params),
    move: (params?: unknown) => this.request("core.tracklist.move", params),
    shuffle: (params?: unknown) =>
      this.request("core.tracklist.shuffle", params),
    slice: (params?: unknown) => this.request("core.tracklist.slice", params),
    getLength: (params?: unknown) =>
      this.request("core.tracklist.get_length", params),
    getVersion: (params?: unknown) =>
      this.request("core.tracklist.get_version", params),
    index: (params?: unknown) => this.request("core.tracklist.index", params),
    getEotTlid: (params?: unknown) =>
      this.request("core.tracklist.get_eot_tlid", params),
    getRandom: (params?: unknown) =>
      this.request("core.tracklist.get_random", params),
    getRepeat: (params?: unknown) =>
      this.request("core.tracklist.get_repeat", params),
    getSingle: (params?: unknown) =>
      this.request("core.tracklist.get_single", params),
    getConsume: (params?: unknown) =>
      this.request("core.tracklist.get_consume", params),
    getNextTlid: (params?: unknown) =>
      this.request("core.tracklist.get_next_tlid", params),
    getPreviousTlid: (params?: unknown) =>
      this.request("core.tracklist.get_previous_tlid", params),
    setRandom: (params?: unknown) =>
      this.request("core.tracklist.set_random", params),
    setRepeat: (params?: unknown) =>
      this.request("core.tracklist.set_repeat", params),
    setSingle: (params?: unknown) =>
      this.request("core.tracklist.set_single", params),
    setConsume: (params?: unknown) =>
      this.request("core.tracklist.set_consume", params),
  };

  readonly playback = {
    getCurrentTlTrack: (params?: unknown) =>
      this.request("core.playback.get_current_tl_track", params),
    play: (params?: unknown) => this.request("core.playback.play", params),
    pause: (params?: unknown) => this.request("core.playback.pause", params),
    stop: (params?: unknown) => this.request("core.playback.stop", params),
    next: (params?: unknown) => this.request("core.playback.next", params),
    previous: (params?: unknown) =>
      this.request("core.playback.previous", params),
    seek: (params?: unknown) => this.request("core.playback.seek", params),
    getState: (params?: unknown) =>
      this.request("core.playback.get_state", params),
    getTimePosition: (params?: unknown) =>
      this.request("core.playback.get_time_position", params),
    getStreamTitle: (params?: unknown) =>
      this.request("core.playback.get_stream_title", params),
  };

  readonly history = {
    getHistory: (params?: unknown) =>
      this.request("core.history.get_history", params),
  };

  readonly playlists = {
    lookup: (params?: unknown) => this.request("core.playlists.lookup", params),
    getUriSchemes: (params?: unknown) =>
      this.request("core.playlists.get_uri_schemes", params),
    asList: (params?: unknown) =>
      this.request("core.playlists.as_list", params),
    create: (params?: unknown) => this.request("core.playlists.create", params),
    save: (params?: unknown) => this.request("core.playlists.save", params),
    delete: (params?: unknown) => this.request("core.playlists.delete", params),
  };

  readonly mixer = {
    getVolume: (params?: unknown) =>
      this.request("core.mixer.get_volume", params),
    setVolume: (params?: unknown) =>
      this.request("core.mixer.set_volume", params),
    getMute: (params?: unknown) => this.request("core.mixer.get_mute", params),
    setMute: (params?: unknown) => this.request("core.mixer.set_mute", params),
  };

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
