@AGENTS.md

## Claude Code specifics

- Hooks in `.claude/settings.json`: Prettier formats each edited file, and a Stop hook runs `pnpm check` and blocks finishing while it fails. Fix the reported problems; do not disable the hook.
- Use the OpenSpec skills (`/openspec-propose`, `/openspec-apply-change`, `/openspec-verify-change`, ...) rather than hand-writing artifacts.
- Before archiving, run `/code-review` (or a read-only reviewer subagent) to check the diff against the change's specs, skipping style.
- Subagents for the multi-agent workflow live in `.claude/agents/` (see "Multi-agent workflow" in `AGENTS.md`). Writers run in git worktrees under `.claude/worktrees/` and share the main pnpm store.
