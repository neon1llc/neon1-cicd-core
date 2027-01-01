#!/usr/bin/env bash

# lib/steps.test.sh - What starts a deploy, what is recorded after it, and which copy of these tools a deploy by hand runs. GitHub is a stand-in.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
fail() { echo "FAIL $1"; exit 1; }
yes() { local what=$1; shift; env "$@" >"$work/said" 2>&1 || { cat "$work/said"; fail "$what"; }; echo "ok   $what"; }
no() { local what=$1; shift; if env "$@" >"$work/said" 2>&1; then fail "$what"; fi; echo "ok   $what"; }
git() { command git -c user.name=t -c user.email=16650553+pradeeptathineni@users.noreply.github.com -c core.hooksPath=/dev/null "$@"; }

mkdir -p "$work/bin" "$work/repo"
printf '#!/usr/bin/env bash\necho "$*" >> "%s/calls"\ncase "$*" in *POST*) cat >> "%s/calls"; echo "{\\"id\\":1}" ;; esac\n' "$work" "$work" > "$work/bin/gh"
chmod +x "$work/bin/gh"; : > "$work/calls"
export PATH="$work/bin:$PATH" GITHUB_REPOSITORY=neon1llc/x GITHUB_SHA=aaa GITHUB_ENV="$work/env" GITHUB_OUTPUT="$work/output" GITHUB_RUN_ID=7
cd "$work/repo"; git init -q; echo '## v1.0.0' > CHANGELOG.md; mkdir .github; echo '{ "with": [], "oneWay": [] }' > .github/cicd.json; git add .; git commit -qm one

yes "dev starts" GITHUB_REF=refs/heads/dev GITHUB_EVENT_NAME=push "$here/start.sh"
grep -qx "CICD_CORE=$here" "$work/env" || fail "later steps find these tools"
[ ! -s "$work/calls" ] || fail "dev asks GitHub nothing"
no "nothing but a push or a person deploys dev" GITHUB_REF=refs/heads/dev GITHUB_EVENT_NAME=pull_request "$here/start.sh"
no "an approval on dev is refused" GITHUB_REF=refs/heads/dev GITHUB_EVENT_NAME=workflow_dispatch APPROVE=1-aaaaaaaaaaaaaaaaaaaa "$here/start.sh"
no "so is another branch" GITHUB_REF=refs/heads/other GITHUB_EVENT_NAME=workflow_dispatch "$here/start.sh"
no "and a push to main" GITHUB_REF=refs/heads/main GITHUB_EVENT_NAME=push "$here/start.sh"
no "and an approval nobody printed" GITHUB_REF=refs/heads/main GITHUB_EVENT_NAME=workflow_dispatch APPROVE=nonsense "$here/start.sh"

: > "$work/calls"
began=$(date +%s)
yes "a deploy that never applied leaves no record" GITHUB_REF=refs/heads/dev "$here/record.sh" failure ""
yes "nor a production plan" GITHUB_REF=refs/heads/main "$here/record.sh" success ""
yes "nor a skipped one" GITHUB_REF=refs/heads/dev "$here/record.sh" skipped ""
[ ! -s "$work/calls" ] || fail "nothing was sent"
yes "one that worked is recorded as passed" GITHUB_REF=refs/heads/dev "$here/record.sh" success "$began"
grep -q '"environment":"dev".*"passed":true' "$work/calls" || fail "on dev, passed"
: > "$work/calls"; yes "one that failed while applying is recorded as failed" GITHUB_REF=refs/heads/main "$here/record.sh" failure "$began"
: > "$work/calls"; yes "and so is one that was cancelled" GITHUB_REF=refs/heads/main "$here/record.sh" cancelled "$began"
grep -q '"environment":"production".*"passed":false' "$work/calls" || fail "in production, failed"

# Built files
mkdir -p "$work/built/out"; echo code > "$work/built/out/x"; echo out/ > .gitignore; git add .gitignore; git commit -qm ignore
tar -cf "$work/built.tar" -C "$work/built" out
yes "a build is put in place" RUNNER_TEMP="$work" "$here/unpack.sh" "$work/built.tar" out
[ "$(cat out/x)" = code ] || fail "its files are there"
no "a build without a folder it should have is refused" "$here/unpack.sh" "$work/built.tar" out other
echo more > "$work/built/more"; tar -cf "$work/more.tar" -C "$work/built" out more
no "so is one with a file it shouldn't have" "$here/unpack.sh" "$work/more.tar" out
ln "$work/built/out/x" "$work/built/out/y"; tar -cf "$work/linked.tar" -C "$work/built" out
no "and one with linked files" "$here/unpack.sh" "$work/linked.tar" out

# By hand
: > "$work/calls"; printf '#!/usr/bin/env bash\n[ "$1" = stop ] || echo "applied=$(date +%%s)" >> "$GITHUB_OUTPUT"\n[ "$1" != wait ] || sleep 5\n[ "$1" = work ]\n' > "$work/bin/ship"; chmod +x "$work/bin/ship"
no "a deploy by hand that stops early fails" GITHUB_ACTIONS= "$here/by-hand.sh" dev ship stop
[ ! -s "$work/calls" ] || fail "and leaves no record"
yes "one that works is recorded" GITHUB_ACTIONS= "$here/by-hand.sh" dev ship work
grep -q '"passed":true' "$work/calls" || fail "as passed"
: > "$work/calls"; no "one that fails after applying still fails" GITHUB_ACTIONS= "$here/by-hand.sh" prod ship fail
grep -q '"passed":false' "$work/calls" || fail "and is recorded as failed"
echo edited >> CHANGELOG.md; no "uncommitted files are refused" GITHUB_ACTIONS= "$here/by-hand.sh" dev ship work; git checkout -q CHANGELOG.md
: > "$work/calls"; GITHUB_ACTIONS='' "$here/by-hand.sh" dev ship wait >/dev/null 2>&1 & sleep 1; kill -HUP $!; wait $! && fail "a deploy that was stopped fails"
grep -q '"passed":false' "$work/calls" || fail "a deploy stopped halfway is recorded as failed"
echo "ok   a deploy stopped halfway is recorded as failed"
: > "$work/calls"; yes "in GitHub it records nothing itself" GITHUB_ACTIONS=true "$here/by-hand.sh" dev ship work
[ ! -s "$work/calls" ] || fail "another job does"

# What dev runs. aws keeps the marker in a file
printf '#!/usr/bin/env bash\ncase "$2" in get-parameter) cat "%s/marker" 2>/dev/null || { echo ParameterNotFound >&2; exit 1; } ;; put-parameter) [ -z "${AWS_DOWN:-}" ] || exit 1; while [ "$1" != --value ]; do shift; done; echo "$2" > "%s/marker" ;; esac\n' "$work" "$work" > "$work/bin/aws"; chmod +x "$work/bin/aws"
export GITHUB_ACTIONS=true TMPDIR="$work"
old=$(git rev-parse HEAD); echo old > "$work/marker"; git update-ref refs/remotes/origin/dev HEAD
no "a checkout that would undo dev is refused" "$here/dev-live.sh" x -- ship work
yes "unless that is meant" "$here/dev-live.sh" x --rollback -- ship work
[ "$(cat "$work/marker")" = "$old" ] || fail "dev's commit is kept"
grep -q '^applied=' "$work/output" || fail "the start is passed on"
git commit -q --allow-empty -m next; git update-ref refs/remotes/origin/dev HEAD
no "a deploy that stops early fails" "$here/dev-live.sh" x -- ship stop
[ "$(cat "$work/marker")" = "$old" ] || fail "and dev still runs the old commit"
no "one that fails after applying fails" "$here/dev-live.sh" x -- ship fail
[ "$(cat "$work/marker")" = "$(git rev-parse HEAD)" ] || fail "but its commit is what dev runs"
# GitHub ends a cancelled job by killing all of it, so nothing here can tidy up
was=$(cat "$work/marker"); git commit -q --allow-empty -m killed; git update-ref refs/remotes/origin/dev HEAD; : > "$work/output"
set -m; "$here/dev-live.sh" x -- ship wait >/dev/null 2>&1 & deploy=$!; set +m; sleep 1; kill -KILL -- "-$deploy"; wait "$deploy" 2>/dev/null || true
grep -q '^applied=' "$work/output" || fail "a killed deploy leaves its start"
[ "$(cat "$work/marker")" = "$(git rev-parse HEAD)" ] || fail "and its commit is what dev may run"
yes "the next deploy takes over a killed one's lock" "$here/dev-live.sh" x -- ship work
# Several that find a dead lock at the same moment
printf '#!/usr/bin/env bash\necho in >> "%s/ran"; sleep 1\n' "$work" > "$work/bin/once"; chmod +x "$work/bin/once"
true & gone=$!; wait "$gone"
for _ in 1 2 3 4 5; do
  : > "$work/ran"; mkdir "$work/dev-live-x.lock"; echo "$gone" > "$work/dev-live-x.lock/pid"
  for _ in 1 2 3 4; do "$here/dev-live.sh" x -- once >/dev/null 2>&1 & done
  wait
  [ "$(wc -l < "$work/ran")" -eq 1 ] || fail "only one of several takes over a dead lock"
done
echo "ok   only one of several takes over a dead lock"
mkdir "$work/dev-live-x.lock"; echo $$ > "$work/dev-live-x.lock/pid"
no "but never a running one's" "$here/dev-live.sh" x -- ship work
rm -r "$work/dev-live-x.lock"
[ "$was" != "$(cat "$work/marker")" ] || fail "dev moved on"
was=$(cat "$work/marker"); git commit -q --allow-empty -m planned; git update-ref refs/remotes/origin/dev HEAD
yes "a plan alone passes" "$here/dev-live.sh" x -- ship work --plan-only
[ "$(cat "$work/marker")" = "$was" ] || fail "and isn't taken for what dev runs"
yes "then its deploy goes on" "$here/dev-live.sh" x -- ship work
git checkout -q --detach HEAD~1; git commit -q --allow-empty -m back; git update-ref refs/remotes/origin/rollback/v1 HEAD
yes "a rollback branch is shipped on purpose" "$here/dev-live.sh" x --rollback -- ship work
git checkout -q --detach origin/dev
yes "and the next deploy goes past it" "$here/dev-live.sh" x -- ship work
git update-ref -d refs/remotes/origin/rollback/v1; git checkout -q --detach HEAD~1; git commit -q --allow-empty -m side; git update-ref refs/remotes/origin/feat/side HEAD
yes "a side branch is shipped on purpose too" "$here/dev-live.sh" x --rollback -- ship work
git checkout -q --detach origin/dev
no "but its work is never undone by accident" "$here/dev-live.sh" x -- ship work
yes "only on purpose" "$here/dev-live.sh" x --rollback -- ship work
touch stray; no "stray files are refused" "$here/dev-live.sh" x -- ship work; rm stray
no "a deploy that can't be kept fails" AWS_DOWN=1 "$here/dev-live.sh" x -- ship work
unset GITHUB_ACTIONS

# Docker, closed until something opens it. open keeps the environment that it was given
printf '#!/usr/bin/env bash\n[ -e "%s/opened" ]\n' "$work" > "$work/bin/docker"
printf '#!/usr/bin/env bash\nenv > "%s/opened"; echo "$*" >> "%s/opened"\n' "$work" "$work" > "$work/bin/open"
chmod +x "$work/bin/docker" "$work/bin/open"
yes "a closed Docker is opened and waited for" RUNNER_TRACKING_ID=github_1 GITHUB_TOKEN=x DOCKER_PAUSE=0 "$here/docker-up.sh"
grep -qx -- "-g -j -a Docker" "$work/opened" || fail "it opens hidden"
! grep -qE "^(RUNNER_|GITHUB_)" "$work/opened" || fail "nothing ties it to the job"
rm "$work/bin/open"; yes "one that answers is left alone" "$here/docker-up.sh"
rm "$work/opened"; no "one that never answers fails the step" DOCKER_TRIES=2 DOCKER_PAUSE=0 "$here/docker-up.sh"

# A small stand-in for this repository, and one that deploys with it
mkdir -p "$work/core/lib" scripts .github/workflows
printf '#!/usr/bin/env bash\necho "one: $*"\n' > "$work/core/lib/say.sh"; chmod +x "$work/core/lib/say.sh"
git -C "$work/core" init -q; git -C "$work/core" add .; git -C "$work/core" commit -qm one
pin=$(git -C "$work/core" rev-parse HEAD)
sed -i.bak 's/one/two/' "$work/core/lib/say.sh"; git -C "$work/core" commit -qam two
mkdir -p scripts; cp "$here/../launcher/cicd" scripts/cicd
export XDG_CACHE_HOME="$work/cache" CICD_CORE_FROM="$work/core"
no "a workflow that names no version is refused" scripts/cicd say.sh
echo "uses: neon1llc/neon1-cicd-core/start@$pin" > .github/workflows/deploy.yml
yes "by hand, the version the workflow names runs" scripts/cicd say.sh "a b"
grep -qx "one: a b" "$work/said" || fail "it ran $(cat "$work/said")"
no "a path isn't a tool" scripts/cicd ../lib/say.sh
echo "echo changed" >> "$work/cache/neon1-cicd-core/$pin/lib/say.sh"
no "an edited copy is refused" scripts/cicd say.sh
yes "in GitHub, the copy the workflow fetched runs" CICD_CORE="$work/core/lib" scripts/cicd say.sh x
grep -qx "two: x" "$work/said" || fail "it ran $(cat "$work/said")"
echo "uses: neon1llc/neon1-cicd-core/publish@$(git -C "$work/core" rev-parse HEAD)" >> .github/workflows/deploy.yml
no "two versions in one workflow are refused" scripts/cicd say.sh
printf 'uses: neon1llc/neon1-cicd-core/start@main\nuses: neon1llc/neon1-cicd-core/record@%s\n' "$pin" > .github/workflows/deploy.yml
no "so is a branch beside a commit" scripts/cicd say.sh

# Every workflow names one commit, not only deploy.yml: a second one stops a release by hand the day it reaches deploy.yml
rm .github/workflows/*.yml
no "pins: workflows that name no version are refused" scripts/cicd pins
echo "      - uses: neon1llc/neon1-cicd-core/start@$pin # v1" > .github/workflows/deploy.yml
echo "        uses: neon1llc/neon1-cicd-core/passed@$pin" > .github/workflows/states.yml
echo "# once neon1llc/neon1-cicd-core/passed@main" >> .github/workflows/states.yml
yes "pins: one commit everywhere passes, comments aside" scripts/cicd pins
echo "      - uses: neon1llc/neon1-cicd-core/passed@$(git -C "$work/core" rev-parse HEAD)" >> .github/workflows/states.yml
no "pins: another commit in another workflow is refused" scripts/cicd pins
