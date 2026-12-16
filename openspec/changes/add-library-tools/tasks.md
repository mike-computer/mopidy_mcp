# Tasks

Rules for every task:
- Write or extend the named test first, run it, and see it fail. Then implement until it passes and `pnpm check` passes.
- Test names contain the spec scenario titles they cover, verbatim (`test/spec-coverage.test.ts` enforces this).
- No task except 5.2 needs a live Mopidy. Tests use `FakeMopidy` through a real `MopidyClient` (`test/helpers/fake-client.ts`), and protocol tests use `connectClient` from `test/helpers/connect.ts`.
- Before using a library API, confirm it in the installed `node_modules/**/*.d.ts` or source. Mopidy result shapes come from design.md Context, not from the mopidy.js types.
- File and helper names are fixed by design.md "Shared conventions for later capabilities" (S1-S7).

## 1. Shared error groundwork

- [x] 1.1 Extend `FakeMopidy.failNext(message, data?)` so the rejection is a `ServerError` with `data` set (S7). Type `code?` and `data?` on `ServerError` in `src/mopidy/lib.ts`, and build `MopidyServerError` from `data.type` / `data.message` in `MopidyClient.mapError` (D8). Verify with tests in `src/mopidy/client.test.ts` named after mopidy-connection "Mopidy error detail is surfaced" (contains `ValidationError` and the detail, not the traceback) and "Mopidy error detail without a type" (contains the detail, neither `undefined` nor `Application error`); the existing "Mopidy rejects a request" test must still pass.
- [x] 1.2 Add `MopidyUnknownUriError` and `MopidyUnsupportedError` to `src/mopidy/errors.ts` with the message templates in S6. Verify with tests in `src/mopidy/errors.test.ts` for server-runtime "Unknown URI message lists enabled schemes", "Unknown URI message for an enabled scheme", "Long URI lists are truncated in messages" and "Unsupported operation message names a next step", each going through `toErrorResult()`.

## 2. Mopidy layer: wire models, façade, fake scripting

- [x] 2.1 Extend `test/helpers/fake-mopidy.ts` per S7: `respond(method, answer)`, the `calls` log, the `unexpectedCalls` log, unscripted methods rejecting with an `Error` naming them, and a `library` object (`browse`, `search`, `lookup`, `getImages`) routed through `invoke`. Verify with new cases in `test/helpers/fake-mopidy.test.ts`: a scripted answer is returned and recorded with its params, `hangNext` and `goOffline` apply to `library` calls, an unscripted method rejects and is recorded in `unexpectedCalls` with its params, and `core.get_version` / `core.get_uri_schemes` are not recorded there.
- [x] 2.2 Add `src/mopidy/models.ts` (S1), `controller()` in `src/mopidy/lib.ts`, and `src/mopidy/library.ts` with `libraryApi` (D9, S2). Verify with `src/mopidy/library.test.ts`: each façade method sends the Mopidy method name and named params recorded by the fake (`core.library.browse` with `{ uri: null }` for roots, `search` without `uris` when none are given), and `controller()` throws when the controller is missing. `pnpm depcruise` must pass (only `src/mopidy/**` imports `mopidy`).

## 3. Shared tool helpers

- [x] 3.1 Implement `src/tools/format.ts` (S3): `formatTrack`, `formatTlTrack`, `formatRef`, `formatAlbum`, `formatArtist`, `formatImage` and their zod output schemas. Verify with `src/tools/format.test.ts`, using `toStrictEqual` and parsing each result with its output schema, for server-runtime "Track rendered compactly", "Missing track fields are omitted", "Artists without names are dropped", "Duration omitted when unknown or not positive", "Reference rendered compactly", "Album rendered compactly", "Artist and image rendered compactly" and "Tracklist track rendered compactly".
- [x] 3.2 Implement `src/tools/pagination.ts` (S4): `pageInput`, `pageOutput`, `paginate`. Verify with `src/tools/pagination.test.ts` for server-runtime "Default page size applies" and "Offset past the end" (unit level on `paginate`), and that `pageInput({ defaultLimit: 50, maxLimit: 200 })` rejects `limit: 201` and `limit: 0` and applies the defaults.
- [x] 3.3 Implement `src/tools/uri.ts` (S5): `uriField`, `urisField`, `uriScheme`, `findUnhandledUris`, `assertSchemesEnabled`. Verify with `src/tools/uri.test.ts`: the regex accepts `file:`, `file:///music`, `youtube:video:abc` and `yt:channel:x`, and rejects `notauri`, `""`, `"  "` and `:x`; `uriScheme("YouTube:video:x")` is `youtube`; `findUnhandledUris` returns the unhandled URIs in input order with the enabled schemes; `assertSchemesEnabled` resolves for enabled schemes, throws `MopidyUnknownUriError` with only the unhandled URIs and the enabled schemes otherwise, and both propagate `MopidyTimeoutError` when the scheme request hangs (L16).

## 4. Library tools

All tool tests live in `src/tools/library.test.ts` and call the tools through an in-memory MCP client against `createServer` with a fake client. Task 4.1 adds an `afterEach` asserting `expect(fake.unexpectedCalls).toEqual([])` (S7), so every later test in the file scripts each Mopidy method it expects.

- [x] 4.1 Add `src/tools/library.ts` with `library_browse` (D2) and export `libraryTools`; add it to `ALL_TOOLS` in `src/server.ts`. Create `src/tools/library.test.ts` with the `unexpectedCalls` `afterEach` (S7). Verify with tests for library "Browse backend roots", "Browse a directory", "Browse page beyond the first", "Browse an empty or unknown directory", "Browse a URI whose scheme has no backend", "Browse while Mopidy is offline" (fake timers past the 5 s wait), and server-runtime "Malformed URI is rejected before Mopidy is called" and "Limit above the maximum is rejected" (assert the fake's `calls` stays empty).
- [x] 4.2 Add `library_search` (D3) with the at-least-one-field refinement and the `totals` output. Verify with tests for library "Free-text search across all backends", "Field filters and URI roots are passed to Mopidy", "Search description warns about ignored filters", "Search without any query field", "Results from several backends are merged", "Search results are paginated per type", "Search finds nothing", "Backend does not support search", "Backend supports only free-text search" and "Search scoped to a scheme without a backend". Script the 15+15 YouTube-shaped result from design.md Context.
- [x] 4.3 Add `library_lookup` (D4), including de-duplication of `uris` and the single page window over all URIs' tracks. Verify with tests for library "Look up a track URI", "Look up a URI that expands to many tracks", "Two URIs share a page", "Some URIs not found", "No URI found", "Look up a URI whose scheme has no backend", "Backend returns a placeholder track", "Lookup description warns about placeholders" and "Too many URIs to look up", plus a test that a Mopidy `ValidationError` reply surfaces its detail through this tool (L4).
- [x] 4.4 Add `library_get_images` (D5), using `findUnhandledUris` so only an all-unhandled batch fails. Verify with tests for library "Images for known URIs", "Images for a URI whose scheme has no backend" and "Images for a mixed batch with an unhandled scheme", plus a test that a URI without images and with an enabled scheme returns an empty list without `isError`.
- [x] 4.5 Verify library "Library tools available in read-only mode" with a protocol test in `src/tools/library.test.ts` (read-only config), check `test/invariants.test.ts` passes with the new tools unchanged, and update `test/__snapshots__/tools.json` with `pnpm vitest run --project unit test/tools-snapshot.test.ts -u`. Review the snapshot diff: four new tools, `server_get_status` unchanged.

## 5. Documentation and smoke run

- [x] 5.1 Update `README.md`: the status line, and the Tools table with one row per library tool (toolset `library`, read-only `yes`, one-line description). Verify `pnpm check` passes, including `test/docs.test.ts`.
- [ ] 5.2 Smoke run against the dev Mopidy. **Required**: the dev Mopidy is available, so this task is not optional and must not be ticked without the recorded results. It is not part of `pnpm check`. (Ticking every box switches on `test/spec-coverage.test.ts` for this change, so a skipped smoke run must not hide behind a ticked box.) Run `docker compose -f dev/mopidy/compose.yaml up -d --build`, then `pnpm inspect`, and call:
  - `library_browse` without `uri`, then with `file:///music`.
  - `library_search` with `query: "daft punk"` and `uris: ["youtube:"]` (expect `totals` of 15 tracks and 15 albums); the same with `artist: "zzzqqq"` added (expect the same kind of results, L11); `query: "tone"` with `uris: ["file:"]` (expect the unsupported error).
  - `library_lookup` on `file:///music/tone-440.wav` (expect `durationMs`), on a YouTube playlist URI from the search together with `file:///music/tone-440.wav` and `limit: 5` (expect groups and `nextOffset: 5`), on `youtube:video:zzzzzzzzzzz` (expect `{ uri, album: "YouTube Playlist" }`), and on `spotify:track:x` (expect the enabled schemes listed).
  - `library_get_images` on a YouTube video URI, and on `spotify:album:abc` with `file:///music/tone-440.wav` (expect two empty lists, no error).

  Record each call and its result in the PR description.
- [ ] 5.3 Run `openspec validate add-library-tools --strict` and `pnpm check`. Verify both pass, and paste their output into the PR description.

## Workflow follow-up

- Review the diff against the specs (`/code-review` or the code-reviewer subagent), then `openspec verify` if available.
- Archive with `openspec archive add-library-tools` after review.
