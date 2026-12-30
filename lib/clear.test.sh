#!/usr/bin/env bash

# lib/clear.test.sh - Which waiting runs are cancelled. GitHub is a stand-in.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd); work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
cat > "$work/gh" <<'G'
#!/usr/bin/env bash
case "$*" in
  *POST*) echo "$*" | grep -oE 'runs/[0-9]+' >> "$CANCELLED" ;;
  *status=queued*) printf '%s\n' "1 merged fix/a .github/workflows/ci.yml" "2 open fix/b .github/workflows/ci.yml" "3 merged fix/a .github/workflows/deploy.yml" \
    "4 merged dev .github/workflows/ci.yml" "5 merged v1.0.0 .github/workflows/ci.yml" "6 merged fix/busy .github/workflows/ci.yml" "7 same fix/c .github/workflows/ci.yml@refs/heads/fix/c" "8 gone fix/d .github/workflows/ci.yml" ;;
  *...merged*) echo behind ;;
  *...same*) echo identical ;;
  *...open*) echo diverged ;;
  *...gone*) exit 1 ;;
  *runs/6/jobs*) echo 1 ;;
  */jobs*) echo 0 ;;
esac
G
chmod +x "$work/gh"; export CANCELLED="$work/cancelled"
PATH="$work:$PATH" GITHUB_REPOSITORY=o/r GITHUB_SHA=head "$here/clear.sh" "deploy.yml other.yml" > "$work/said"
[ "$(tr '\n' ' ' < "$CANCELLED")" = "runs/1 runs/7 " ] || { echo "FAIL cancelled $(cat "$CANCELLED")"; exit 1; }
echo "ok   only the waiting checks of merged branches are cancelled"
