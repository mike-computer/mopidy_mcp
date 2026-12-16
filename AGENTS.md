# AGENTS.md

Shared instructions for every coding agent (Claude Code, Codex, Cursor, ...) and human working on this repo.

## Project

`mopidy-mcp` is an MCP server that lets AI agents control **one** [Mopidy](https://mopidy.com) server over its JSON-RPC WebSocket API (`ws://<host>:6680/mopidy/ws`) via the [`mopidy`](https://github.com/mopidy/mopidy.js) npm package. Distributed via npm (`npx mopidy-mcp`) and Docker.

## Language

All repository content is in **English**: docs, OpenSpec artifacts, code comments, test names and commit messages. Chat with the user in whatever language they use.

## Commands

```bash
pnpm install          # also installs git hooks (lefthook)
pnpm check            # THE gate: format:check, lint, typecheck, depcruise, knip, test:coverage
pnpm test             # unit tests (mocked Mopidy)
pnpm vitest run --project unit src/foo.test.ts -t "scenario name"
pnpm test:integration # against dev Mopidy (see below); optional, never part of check
pnpm build            # tsc -> dist/
pnpm inspect          # build + MCP Inspector
```

## Definition of done

A task is done only when its test was written first and failed, now passes, and `pnpm check` passes. Paste the relevant command output as evidence; never just claim it passed. Never use `git commit --no-verify` / `git push --no-verify`, never skip, delete or weaken a test, lint rule or threshold to get green. CI runs the same checks.

## Workflow: OpenSpec (spec-driven)

Every behaviour change goes through OpenSpec before code. Pure refactors, dependency bumps and tooling do not.

1. `openspec list` / `openspec list --specs`. Read the relevant specs in `openspec/specs/` before touching a capability.
2. Propose → `openspec validate <id> --strict` → apply task by task → verify → review → archive.
3. Skills live in `.agents/skills/` (symlinked into `.claude/skills/`): `openspec-explore`, `-propose`, `-apply-change`, `-update-change`, `-verify-change`, `-sync-specs`, `-archive-change`.
4. `openspec/config.yaml` holds the binding rules for artifacts and apply/archive. Follow them.
5. A session resumes from the change's `tasks.md` checkboxes and `design.md`. Run `openspec status --change <id>` first.
6. If the specs or design turn out wrong while implementing, stop and update them. Do not silently diverge.

## Guardrails against common agent mistakes

- **Verify APIs, don't recall them.** Before using any library API, read it in `node_modules/<pkg>/**/*.d.ts` or source at the installed version. The MCP SDK is the **v2 split-package** line (`@modelcontextprotocol/server`, `@modelcontextprotocol/node`, `@modelcontextprotocol/client`), not the legacy `@modelcontextprotocol/sdk`; v1 examples from memory are wrong here. mopidy.js 1.x uses named-params objects and its types describe Mopidy 3.0.2, so check Mopidy 4 shapes with `core.describe` on the dev server.
- **Dependencies.** Prefer what the SDK, mopidy.js, zod or Node already provide. Ask the user before adding a dependency. When you add one, take the current version from `npm view <pkg> version`, not memory.
- **Scope.** Build only what the change's specs/design/tasks ask for. No speculative options, abstractions or "while I'm here" edits.
- **Real failures.** Mopidy can be offline, reconnecting, slow, or not support an operation for a given backend. Design and test those paths (see the failure-mode table rule in `openspec/config.yaml`).
- **Unclear?** Ask, or write `[NEEDS CLARIFICATION: ...]` in the artifact. Don't guess.

## Code rules (most are enforced by tooling)

- Layering is enforced by `.dependency-cruiser.cjs`:
  - only `src/mopidy/**` imports `mopidy`
  - only `src/transports/**` imports `@modelcontextprotocol/node`
  - `src/tools/**` is transport-agnostic and receives the Mopidy client by injection
- stdout is the JSON-RPC channel in stdio mode. Log to stderr only (enforced by lint).
- Type-aware ESLint (`strictTypeChecked`): no floating promises, no `any` leaks.
- Tools:
  - named `<controller>_<verb>` in snake_case
  - zod input schema with a `.describe()` on every field, an output schema, and all of `readOnlyHint` / `destructiveHint` / `idempotentHint`
  - compact, paginated results
  - expected failures (offline, timeout, unknown URI, unsupported) are `isError: true` results with an actionable message, not thrown protocol errors
- **Never rename or remove a published tool or input field** without a `BREAKING CHANGE`.
- Backend-agnostic: discover backends at runtime via URI schemes; never hardcode a backend list.
- Tests mock mopidy.js; nothing in `pnpm check` needs a running Mopidy. Name tests after the spec scenario they cover.

## Commits

Conventional Commits, enforced by a commit-msg hook. Scope = capability: `feat(playback): add seek tool`, `docs(openspec): propose library change`, `chore(deps): ...`. Breaking tool-schema changes use `!` / `BREAKING CHANGE:`.

## Dev Mopidy server

`dev/mopidy/` runs real Mopidy 4 + Mopidy-YouTube in Docker for manual and integration testing. It is not installed on the host, because the Debian packages would replace the image's Python.

```bash
docker compose -f dev/mopidy/compose.yaml up -d --build   # ws://localhost:6680/mopidy/ws
curl -s localhost:6680/mopidy/rpc -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"core.describe"}'
```

- `dev/mopidy/yt_cookies.txt` and `dev/mopidy/secrets.conf` must exist before `up`. Both are gitignored; the template is `secrets.conf.example`.
- There is no sound card, so audio goes to `fakesink sync=true` and playback state and position behave realistically.
- `file:///music` holds three ~30 s sine tones. CI integration tests use only these.
- YouTube (`youtube:` / `yt:`) works without an account: search, play, pause and seek.
- Spotify is installed but disabled: playback needs Premium plus librespot credentials (mopidy-spotify issue #437).

## Pinned versions

TypeScript stays on 6.x until typescript-eslint supports TS 7. pnpm runs install scripts only for packages allowed in `pnpm-workspace.yaml` (`allowBuilds`), and `minimumReleaseAge` delays brand-new releases by one day.
