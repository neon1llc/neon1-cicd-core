#!/usr/bin/env bash

# scripts/no-private.sh - Fails when a file in this public repository holds an AWS account number or an email address that isn't neon1's public one or GitHub's no-reply form.
# 111122223333 is AWS's own example number.
set -euo pipefail

cd "$(dirname "$0")/.."
found=$(git grep -nIE '(^|[^0-9A-Za-z])[0-9]{12}([^0-9A-Za-z]|$)|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}' \
  | grep -vE '111122223333|@(t\.)?example\.com|(security|hello)@neon1\.tech|@users\.noreply\.github\.com' || true)
if [ -n "$found" ]; then echo "$found"; echo "Take these out"; exit 1; fi
