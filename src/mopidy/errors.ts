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

const MAX_QUOTED_URIS = 5;

/** Up to five quoted URIs, then "and N more" (spec: long URI lists are truncated). */
function quoteUris(uris: readonly string[]): string {
  const quoted = uris
    .slice(0, MAX_QUOTED_URIS)
    .map((uri) => JSON.stringify(uri))
    .join(", ");
  const rest = uris.length - MAX_QUOTED_URIS;
  return rest > 0 ? `${quoted} and ${String(rest)} more` : quoted;
}

/**
 * Mopidy found nothing for the URIs. With `enabledSchemes`, at least one URI's
 * scheme has no enabled backend, so the message lists the enabled schemes.
 */
export class MopidyUnknownUriError extends MopidyError {
  override name = "MopidyUnknownUriError";
  constructor(
    readonly uris: readonly string[],
    readonly enabledSchemes?: readonly string[],
  ) {
    super(
      enabledSchemes === undefined
        ? `Mopidy found nothing for ${quoteUris(uris)}. Copy the URI exactly from library_search or library_browse results, then retry.`
        : `No enabled Mopidy backend handles ${quoteUris(uris)}. Enabled URI schemes: ${enabledSchemes.join(", ")}. Use a URI with one of these schemes, for example from library_search or library_browse.`,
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

// A type alias (not an interface) so it stays assignable to the SDK's
// index-signature result type.
export type ErrorResult = {
  isError: true;
  content: [{ type: "text"; text: string }];
};

export function toErrorResult(error: MopidyError): ErrorResult {
  return { isError: true, content: [{ type: "text", text: error.message }] };
}
