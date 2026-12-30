#!/usr/bin/env bash

# lib/unpack.sh - Puts the files that an earlier job built into the checkout, before this one signs in to the cloud.
# Usage: unpack.sh <built.tar> <folder>...
# Only those folders may be in the archive, as plain files. Links and special files are refused or dropped, so nothing outside is reached.
set -euo pipefail

stop() { echo "::error::$1"; exit 1; }
tar=${1:?}; shift
files=$(mktemp -d "${RUNNER_TEMP:-/tmp}/files.XXXXXX"); trap 'rm -rf "$files"' EXIT
tar -xf "$tar" -C "$files"
find "$files" ! -type f ! -type d -delete
[ -z "$(find "$files" -type f -links +1)" ] || stop "The build holds linked files"
for path in "$@"; do
  [ -d "$files/$path" ] || stop "The build has no $path"
  rm -rf "$path"
  mkdir -p "$(dirname "$path")"
  mv "$files/$path" "$path"
done
[ -z "$(find "$files" -type f)" ] || stop "The build holds files it shouldn't"
[ -z "$(git status --porcelain --untracked-files=all)" ] || stop "The build changed the checkout"
