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
  constructor(readonly mopidyMessage: string) {
    super(
      `Mopidy rejected the request: ${mopidyMessage}. Check the arguments (for example that the URI exists and its backend is enabled) and retry.`,
    );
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
