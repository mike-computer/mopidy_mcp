// Turns Mopidy events into coalesced "resource updated" signals
// (add-mopidy-events design.md D5, D6). It never sends a Mopidy request: a
// notification only names the URI, and clients read the resource themselves.
import { log } from "../log.js";
import type { MopidyClient, MopidyEvent } from "../mopidy/client.js";
import type { StateResource } from "./registry.js";

/** At most one notification per resource per window, sent when the window closes. */
export const UPDATE_WINDOW_MS = 250;

export class ResourceUpdates {
  /** Mopidy event name -> URIs of the enabled resources it changes. */
  private readonly urisByEvent = new Map<string, string[]>();
  /** Open windows: URI -> the timer that sends its notification. */
  private readonly pending = new Map<string, NodeJS.Timeout>();
  private readonly listeners = new Set<(uri: string) => void>();
  private readonly stopEvents: () => void;

  constructor(client: MopidyClient, resources: readonly StateResource[]) {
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
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    this.listeners.clear();
  }

  private onEvent({ name }: MopidyEvent): void {
    // Unknown and future events map to nothing and are ignored silently (D5).
    for (const uri of this.urisByEvent.get(name) ?? []) this.schedule(uri);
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
