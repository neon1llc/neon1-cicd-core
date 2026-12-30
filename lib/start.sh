#!/usr/bin/env bash

# lib/start.sh - The first step of every deploy: refuses a wrong branch, then checks the version to plan or the approval to apply.
# Usage: start.sh, with GH_TOKEN, APPROVE, and ROLLBACK set by start/action.yml. Later steps find this folder in CICD_CORE.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
stop() { echo "::error::$1"; exit 1; }
case "${GITHUB_REF:?}" in
  refs/heads/dev)
    case "${GITHUB_EVENT_NAME:?}" in push | workflow_dispatch) ;; *) stop "Dev deploys from a push, or by hand" ;; esac
    [ -z "${APPROVE:-}" ] || stop "An approval is only for main" ;;
  refs/heads/main) [ "${GITHUB_EVENT_NAME:?}" = workflow_dispatch ] || stop "Production starts only by hand" ;;
  *) stop "Start this on dev, or on main" ;;
esac
echo "CICD_CORE=$here" >> "${GITHUB_ENV:?}"
[ "$GITHUB_REF" = refs/heads/main ] || exit 0
if [ -n "${APPROVE:-}" ]; then "$here/release.sh" approved "$APPROVE"; else "$here/release.sh" version "${ROLLBACK:-}"; fi
