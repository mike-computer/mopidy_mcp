#!/usr/bin/env bash
# PreToolUse guard for the spec-writer subagent: it may only edit files under openspec/.
set -uo pipefail
path="$(jq -r '.tool_input.file_path // empty')"
case "$path" in
  */openspec/*) exit 0 ;;
esac
echo "spec-writer may only write under openspec/ (got: ${path:-<none>}). Code is the implementer's job." >&2
exit 2
