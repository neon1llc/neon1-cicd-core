#!/usr/bin/env bash

# lib/record.sh - Records what a deploy put live, for the rollback check in together.mjs.
# Usage: record.sh <the deploy job's result> [when it began to apply, in seconds since 1970]
# A plan, or a deploy that stopped before applying, changed nothing, so it leaves no record. One that failed or was cancelled afterwards is
# recorded as failed.
set -euo pipefail

case "${GITHUB_REF:?}" in
  refs/heads/dev) env=dev ;;
  refs/heads/main) env=prod ;;
  *) echo "::error::Only dev and main deploy"; exit 1 ;;
esac
case "${1:?}" in
  success) result=passed ;;
  *) result=failed ;;
esac
if [ -z "${2:-}" ]; then echo "Nothing was applied, so nothing is recorded"; exit 0; fi
"$(dirname "$0")/together.mjs" record "$env" "$result" "$2"
