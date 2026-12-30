#!/usr/bin/env bash

# lib/clear.test.sh - Which waiting runs are cancelled. GitHub is a stand-in.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd); work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
cat > "$work/gh" <<'G'
#!/usr/bin/env bash
case "$*" in
  *POST*) echo "$*" | grep -oE 'runs/[0-9]+' >> "$CANCELLED" ;;
  *status=queued*) while [ "$1" != --jq ]; do shift; done
    # The last has no branch, as GitHub lists some. Read as text, its fields would shift
    printf '%s\n' "1 merged fix/a .github/workflows/ci.yml" "2 open fix/b .github/workflows/ci.yml" "3 merged fix/a .github/workflows/deploy.yml" \
    "4 merged dev .github/workflows/ci.yml" "5 merged v1.0.0 .github/workflows/ci.yml" "6 merged fix/busy .github/workflows/ci.yml" "7 same fix/c .github/workflows/ci.yml@refs/heads/fix/c" "8 gone fix/d .github/workflows/ci.yml" "9 merged null .github/workflows/deploy.yml" \
      | jq -Rn '{workflow_runs: [inputs | split(" ") | {id: .[0], head_sha: .[1], head_branch: (if .[2] == "null" then null else .[2] end), path: .[3]}]}' | jq -r "$2" ;;
  *...merged*) echo behind ;;
  *...same*) echo identical ;;
  *...open*) echo diverged ;;
  *...gone*) exit 1 ;;
  *runs/6/jobs*) echo 1 ;;
  */jobs*) echo 0 ;;
esac
G
chmod +x "$work/gh"; export CANCELLED="$work/cancelled"
PATH="$work:$PATH" GITHUB_REPOSITORY=o/r GITHUB_SHA=head "$here/clear.sh" "other.yml deploy.yml" > "$work/said"
[ "$(tr '\n' ' ' < "$CANCELLED")" = "runs/1 runs/7 " ] || { echo "FAIL cancelled $(cat "$CANCELLED")"; exit 1; }
echo "ok   only the waiting checks of merged branches are cancelled"
