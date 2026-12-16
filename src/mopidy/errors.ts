// Typed failures of Mopidy calls and their caller-facing wording. Messages are
// written for an LLM caller: state the cause, then the next step to take.
// This layer is MCP-agnostic; toErrorResult returns the plain tool-result shape.

export abstract class MopidyError extends Error {}

export class MopidyOfflineError extends MopidyError {
  override name = "MopidyOfflineError";
  constructor(readonly mopidyUrl: string) {
    super(
      `Mopidy is not reachable at ${mopidyUrl}. Check that Mopidy is running and that MOPIDY_URL points to its WebSocket endpoint, then retry.`,
    );
  }
}

export class MopidyTimeoutError extends MopidyError {
  override name = "MopidyTimeoutError";
  constructor(readonly timeoutMs: number) {
    super(
      `Mopidy did not respond within ${timeoutMs} ms. The operation may still have been applied; check the current state before you retry.`,
    );
  }
}

export class MopidyConnectionLostError extends MopidyError {
  override name = "MopidyConnectionLostError";
  constructor() {
    super(
      "The connection to Mopidy was lost while the request was in flight, so its outcome is unknown. Check the current state before you retry.",
    );
  }
}

export class MopidyServerError extends MopidyError {
  override name = "MopidyServerError";
  /**
   * Mopidy's exception class name (`data.type`, for example `TracklistFull`).
   * Detect a Mopidy error class by this field, never by parsing the message.
   */
  constructor(
    readonly mopidyMessage: string,
    readonly mopidyType?: string,
  ) {
    super(
      `Mopidy rejected the request: ${mopidyMessage}. Check the arguments (for example that the URI exists and its backend is enabled) and retry.`,
    );
  }
}

const MAX_QUOTED_ITEMS = 5;

/**
 * Up to five items, then "and N more" (spec: long lists are truncated). A
 * number is a tracklist ID (`tlid <n>`), a string a URI (JSON-quoted).
 */
function quoteItems(items: readonly (number | string)[]): string {
  const quoted = items
    .slice(0, MAX_QUOTED_ITEMS)
    .map((item) =>
      typeof item === "number" ? `tlid ${String(item)}` : JSON.stringify(item),
    )
    .join(", ");
  const rest = items.length - MAX_QUOTED_ITEMS;
  return rest > 0 ? `${quoted} and ${String(rest)} more` : quoted;
}

/**
 * Mopidy found nothing for the URIs. With `enabledSchemes`, at least one URI's
 * scheme has no enabled backend, so the message lists the enabled schemes.
 * `nextStep` replaces the closing sentence, which by default points to the
 * library tools; pass it when the URI comes from another tool's list.
 */
export class MopidyUnknownUriError extends MopidyError {
  override name = "MopidyUnknownUriError";
  constructor(
    readonly uris: readonly string[],
    readonly enabledSchemes?: readonly string[],
    nextStep?: string,
  ) {
    super(
      enabledSchemes === undefined
        ? `Mopidy found nothing for ${quoteItems(uris)}. ${nextStep ?? "Copy the URI exactly from library_search or library_browse results, then retry."}`
        : `No enabled Mopidy backend handles ${quoteItems(uris)}. Enabled URI schemes: ${enabledSchemes.join(", ")}. ${nextStep ?? "Use a URI with one of these schemes, for example from library_search or library_browse."}`,
    );
  }
}

/**
 * No enabled backend in scope supports the operation. Not for validation
 * errors Mopidy reports (those are MopidyServerError).
 */
export class MopidyUnsupportedError extends MopidyError {
  override name = "MopidyUnsupportedError";
  constructor(
    readonly operation: string,
    readonly reason: string,
    readonly nextStep: string,
  ) {
    super(`Mopidy cannot ${operation}: ${reason}. ${nextStep}`);
  }
}

/**
 * The request conflicts with the current Mopidy state, which the caller can
 * change (for example an empty tracklist or a stale tracklist version). Use the
 * builders below for the tracklist cases, so their wording stays fixed.
 */
export class MopidyPreconditionError extends MopidyError {
  override name = "MopidyPreconditionError";
  constructor(
    readonly operation: string,
    readonly reason: string,
    readonly nextStep: string,
  ) {
    super(`Cannot ${operation}: ${reason}. ${nextStep}`);
  }
}

export function emptyTracklistError(
  operation: string,
): MopidyPreconditionError {
  return new MopidyPreconditionError(
    operation,
    "the tracklist is empty",
    "Add tracks with tracklist_add first.",
  );
}

/** `length` is at least 1; check for an empty tracklist first. */
export function positionOutOfRangeError(
  operation: string,
  problem: string,
  length: number,
): MopidyPreconditionError {
  return new MopidyPreconditionError(
    operation,
    length === 1
      ? `${problem}, but the tracklist has 1 entry (position 0)`
      : `${problem}, but the tracklist has ${String(length)} entries (positions 0 to ${String(length - 1)})`,
    "Nothing was changed; call tracklist_list for the current positions, then retry.",
  );
}

/** `items` are tlids (numbers) or URIs (strings). */
export function notInTracklistError(
  operation: string,
  items: readonly (number | string)[],
): MopidyPreconditionError {
  return new MopidyPreconditionError(
    operation,
    `no tracklist entry matches ${quoteItems(items)}; it may already have been removed, by you or another client`,
    "Call tracklist_list for the current entries.",
  );
}

export function tracklistChangedError(
  operation: string,
  expectedVersion: number,
  actualVersion: number,
): MopidyPreconditionError {
  return new MopidyPreconditionError(
    operation,
    `the tracklist changed since version ${String(expectedVersion)} (it is now version ${String(actualVersion)}), so positions you read may be stale`,
    "Nothing was changed; call tracklist_list and retry with the new positions and version.",
  );
}

export function tracklistFullError(operation: string): MopidyPreconditionError {
  return new MopidyPreconditionError(
    operation,
    "the tracklist is full (Mopidy's core/max_tracklist_length setting), and some of the tracks may have been added",
    "Remove entries with tracklist_remove or tracklist_clear, call tracklist_list, then retry.",
  );
}

export function emptyPlaylistsError(
  operation: string,
  uris: readonly string[],
): MopidyPreconditionError {
  return new MopidyPreconditionError(
    operation,
    uris.length === 1
      ? `${quoteItems(uris)} is an empty playlist`
      : `${quoteItems(uris)} are empty playlists`,
    "Choose another playlist, or add tracks to it first.",
  );
}

// A type alias (not an interface) so it stays assignable to the SDK's
// index-signature result type.
export type ErrorResult = {
  isError: true;
  content: [{ type: "text"; text: string }];
};

export function toErrorResult(error: MopidyError): ErrorResult {
  return { isError: true, content: [{ type: "text", text: error.message }] };
}
