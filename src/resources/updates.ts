// Turns Mopidy events into coalesced "resource updated" signals
// (add-mopidy-events design.md D5, D6). It never sends a Mopidy request: a
// notification only names the URI, and clients read the resource themselves.
import { log } from "../log.js";
import type { MopidyClient, MopidyEvent } from "../mopidy/client.js";
import type { StateResource } from "./registry.js";

/** At most one notification per resource per window, sent when the window closes. */
export const UPDATE_WINDOW_MS = 250;

/**
 * Events whose payload value is remembered: the software mixer re-announces an
 * unchanged volume on every track start and set_volume (design.md E4, D5).
 */
const DEDUPLICATED: ReadonlyMap<string, string> = new Map([
  ["volume_changed", "volume"],
  ["mute_changed", "mute"],
]);

export class ResourceUpdates {
  /** Mopidy event name -> URIs of the enabled resources it changes. */
  private readonly urisByEvent = new Map<string, string[]>();
  /** Open windows: URI -> the timer that sends its notification. */
  private readonly pending = new Map<string, NodeJS.Timeout>();
  private readonly listeners = new Set<(uri: string) => void>();
  /** The last value per deduplicated event since the connection came up. */
  private readonly lastValues = new Map<string, unknown>();
  private readonly allUris: readonly string[];
  private readonly stopEvents: () => void;
  private readonly stopConnection: () => void;

  constructor(client: MopidyClient, resources: readonly StateResource[]) {
    this.allUris = resources.map((resource) => resource.uri);
    for (const resource of resources) {
      for (const event of resource.updatedBy) {
        const uris = this.urisByEvent.get(event) ?? [];
        uris.push(resource.uri);
        this.urisByEvent.set(event, uris);
      }
    }
    this.stopEvents = client.onEvent((event) => {
      this.onEvent(event);
    });
    this.stopConnection = client.onConnectionChange((online) => {
      this.onConnectionChange(online);
    });
  }

  /** Calls `listener` with a URI whenever that resource changed; returns the unsubscribe function. */
  subscribe(listener: (uri: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Drops pending notifications and stops listening to Mopidy. */
  close(): void {
    this.stopEvents();
    this.stopConnection();
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    this.listeners.clear();
  }

  private onEvent({ name, data }: MopidyEvent): void {
    const key = DEDUPLICATED.get(name);
    if (key !== undefined) {
      const value = data[key];
      if (this.lastValues.has(name) && this.lastValues.get(name) === value) {
        return;
      }
      this.lastValues.set(name, value);
    }
    // Unknown and future events map to nothing and are ignored silently (D5).
    for (const uri of this.urisByEvent.get(name) ?? []) this.schedule(uri);
  }

  /**
   * Events sent while disconnected are lost, so every resource is notified
   * when the connection comes up or an online connection is lost (D9).
   */
  private onConnectionChange(online: boolean): void {
    if (online) this.lastValues.clear();
    for (const uri of this.allUris) this.schedule(uri);
  }

  private schedule(uri: string): void {
    if (this.pending.has(uri)) return;
    // The global setTimeout, so vitest fake timers drive it (D6).
    const timer = setTimeout(() => {
      this.pending.delete(uri);
      this.flush(uri);
    }, UPDATE_WINDOW_MS);
    this.pending.set(uri, timer);
  }

  private flush(uri: string): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(uri);
      } catch (error) {
        log.error(`A listener for updates of ${uri} failed`, error);
      }
    }
  }
}
