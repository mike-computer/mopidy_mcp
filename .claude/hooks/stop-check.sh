#!/usr/bin/env bash
# Claude Code Stop hook: block "done" while `pnpm check` fails.
# Skips when the working tree is unchanged since the last passing run, so
# conversation-only turns stay fast. Exit 2 + stderr sends Claude back to work.
set -uo pipefail
cd "${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}" || exit 0

state_file="$(git rev-parse --git-dir)/claude-check-ok"
fingerprint="$( { git rev-parse HEAD; git status --porcelain=v1 --untracked-files=all; git diff HEAD; } 2>/dev/null | sha256sum | cut -d' ' -f1)"

if [[ -f "$state_file" && "$(cat "$state_file")" == "$fingerprint" ]]; then
  exit 0
fi

if output="$(pnpm -s check 2>&1)"; then
  echo "$fingerprint" > "$state_file"
  exit 0
fi

{
  echo "pnpm check failed. Fix the problems below before finishing (do not skip or weaken checks):"
  echo "$output" | tail -n 60
} >&2
exit 2
