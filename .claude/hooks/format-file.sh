#!/usr/bin/env bash
# Claude Code PostToolUse hook: format the file that was just written or edited.
# Never blocks; lint/type errors are caught by the Stop hook and git hooks.
set -uo pipefail
file="$(jq -r '.tool_input.file_path // empty')"
[[ -n "$file" && -f "$file" ]] || exit 0
case "$file" in
  *.ts|*.js|*.cjs|*.mjs|*.json|*.md|*.yaml|*.yml)
    # Run from the file's own checkout so git worktrees use their own Prettier config.
    root="$(git -C "$(dirname "$file")" rev-parse --show-toplevel 2>/dev/null || echo "${CLAUDE_PROJECT_DIR:-.}")"
    cd "$root" && pnpm exec prettier --write --ignore-unknown --log-level silent "$file" >/dev/null 2>&1 ;;
esac
exit 0
