#!/usr/bin/env bash

# lib/by-hand.sh - Runs a deploy command, and records what it put live when a person started it. In GitHub Actions a job of its own records.
# Usage: by-hand.sh <dev|prod> <command...>
# The command has to include the live check, because its success is recorded as a pass. A failed record never fails the deploy.
set -euo pipefail

env=${1:?}; shift
if [ -n "${GITHUB_ACTIONS:-}" ]; then exec "$@"; fi
# A record names a commit, so the files have to be that commit's
[ -z "$(git status --porcelain --untracked-files=normal)" ] || { echo "Files here aren't committed. Commit or remove them first" >&2; exit 1; }
commit=$(git rev-parse HEAD)
said=$(mktemp)
record() {
  local result=$? began
  trap - EXIT; trap '' HUP INT TERM
  [ -n "$finished" ] || [ "$result" != 0 ] || result=1
  # apply-stack.mjs notes when it begins to apply. A plan, or a stop before that, changed nothing
  began=$(sed -n 's/^applied=//p' "$said" | tail -1); rm -f "$said"
  if [ -n "$began" ]; then
    { [ "$(git rev-parse HEAD)" = "$commit" ] && "$(dirname "$0")/together.mjs" record "$env" "$([ "$result" = 0 ] && echo passed || echo failed)" "$began"; } \
      || echo "This deploy could not be recorded, so the rollback check doesn't know of it" >&2
  fi
  exit "$result"
}
finished=
trap record EXIT; trap 'exit 130' HUP INT TERM
GITHUB_OUTPUT="$said" "$@"
finished=1
