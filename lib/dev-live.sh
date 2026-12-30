#!/usr/bin/env bash
# lib/dev-live.sh - Runs a hand deploy to dev only when it would not undo what dev is running.
# The commit on dev is kept in SSM (/neon1/dev-live/<name>). HEAD must contain it, so a stale checkout
# can't overwrite newer work. --rollback ships an older or side commit on purpose. A commit that only rollback branches hold
# (rollback/..., release/rollback-...) is no newer work, so the next deploy may go past it. --plan-only among the command's options
# plans, and keeps nothing.
# Usage: dev-live.sh <name> [--rollback] -- <deploy command...>
set -euo pipefail

usage="Usage: dev-live.sh <name> [--rollback] -- <deploy command...>"
die() { echo "dev-live: $*" >&2; exit 1; }

name=${1:?$usage}; shift
rollback=
if [ "${1:-}" = --rollback ]; then rollback=1; shift; fi
if [ "${1:-}" != -- ] || [ $# -lt 2 ]; then die "$usage"; fi
shift

# In GitHub Actions the workflow has signed in to its own role, and its checkout already holds every branch
[ -n "${GITHUB_ACTIONS:-}" ] || export AWS_PROFILE="${AWS_PROFILE:-neon1}"
export AWS_REGION="${AWS_REGION:-us-east-1}"
param="/neon1/dev-live/$name"

lock="${TMPDIR:-/tmp}/dev-live-$name.lock"
# A deploy that was killed can't take its lock away. Its process is gone then, so the next one removes it. Only one at a time
# may, or a second would remove the lock that the first has just made
if ! mkdir "$lock" 2>/dev/null; then
  if mkdir "$lock.take" 2>/dev/null; then
    owner=$(cat "$lock/pid" 2>/dev/null || true)
    if [ -n "$owner" ] && ! ps -p "$owner" >/dev/null; then rm -rf "$lock"; fi
    rmdir "$lock.take"
  fi
  mkdir "$lock" 2>/dev/null || die "another $name dev deploy is running (if not, remove $lock and $lock.take)"
fi
trap 'rm -rf "$lock"' EXIT
echo $$ > "$lock/pid"

[ -n "${GITHUB_ACTIONS:-}" ] || git fetch -q origin
[ -z "$(git status --porcelain --untracked-files=normal)" ] || die "files here aren't committed; commit and push first"
head=$(git rev-parse HEAD)
[ -n "$(git branch -r --contains "$head")" ] || die "${head:0:7} isn't pushed; push it first, so the next deploy can compare against it"

keep_commit() { aws ssm put-parameter --name "$param" --type String --overwrite --value "$1" >/dev/null; }

# What dev runs now. Before the first recorded deploy, the shared branch stands in for it
if live=$(aws ssm get-parameter --name "$param" --query Parameter.Value --output text 2>"$lock/err"); then
  from="on dev"
elif grep -q ParameterNotFound "$lock/err"; then
  live=
  for ref in origin/dev origin/release/next origin/main; do
    if live=$(git rev-parse -q --verify "$ref^{commit}"); then from="on $ref (no dev deploy recorded yet)"; break; fi
    live=
  done
else
  die "can't read $param: $(cat "$lock/err")"
fi

# Whether dev runs a rollback: every branch that holds its commit is a rollback branch
rolled_back() {
  local held
  held=$(git branch -r --format='%(refname:lstrip=3)' --contains "$live" 2>/dev/null) || return 1
  [ -n "$held" ] && ! grep -qvE '^(release/)?rollback[/-]' <<<"$held"
}

if [ -n "$live" ] && ! git merge-base --is-ancestor "$live" "$head" 2>/dev/null; then
  what=$(git log -1 --format='%h %s (%cr)' "$live" 2>/dev/null || echo "${live:0:7}, not in this clone")
  if [ -z "$rollback" ] && rolled_back; then
    echo "dev-live: going forward again from the rollback $what"
  elif [ -z "$rollback" ]; then
    die "refused. ${head:0:7} doesn't contain what's $from: $what. Merge it first, or add --rollback to replace it on purpose."
  else
    echo "dev-live: rolling back past $what"
  fi
fi

for option; do
  if [ "$option" = --plan-only ]; then "$@"; exit; fi
done

# A deploy that failed or was stopped after it began to apply is what dev runs too, so its commit is kept as well. apply-stack.mjs notes
# the start in GITHUB_OUTPUT. In GitHub that is the step's own file, so the note is there even when the whole deploy is killed. For the same
# reason the commit is kept before anything starts, and the old one is put back when nothing was applied
notes=${GITHUB_OUTPUT:-$lock/notes}; touch "$notes"; before=$(wc -l < "$notes"); finished=
applied() { grep -q '^applied=' <<<"$(tail -n "+$((before + 1))" "$notes")"; }
keep() {
  local result=$?
  trap - EXIT; trap '' HUP INT TERM
  [ -n "$finished" ] || [ "$result" != 0 ] || result=1
  if [ "$result" = 0 ] || applied; then
    echo "dev-live: $name dev is on ${head:0:7}"
  elif [ -n "$live" ] && ! keep_commit "$live"; then
    echo "dev-live: nothing was deployed, but $param still says ${head:0:7} and not $live" >&2
  fi
  rm -rf "$lock"
  exit "$result"
}
keep_commit "$head" || die "couldn't record ${head:0:7} in $param. Nothing was deployed"
trap keep EXIT; trap 'exit 130' HUP INT TERM
GITHUB_OUTPUT="$notes" "$@"
finished=1
