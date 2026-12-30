#!/usr/bin/env bash

# lib/clear.sh - Cancels waiting check runs of other branches whose commit is already in the one being deployed.
# Usage: clear.sh "<workflow files to leave alone, separated by spaces>", with GH_TOKEN and GitHub Actions' own variables
# Such a branch is merged, and its checks run again on the merged commit. A run that has started is left to finish. So are the runs of dev, main,
# releases, and tags, and every run of a workflow that is named here.
set -euo pipefail

repo="repos/${GITHUB_REPOSITORY:?}"
read -ra keep <<< "${1:?}"

while read -r id commit branch path; do
  [[ "$path" == .github/workflows/* ]] || continue
  file=${path%%@*}; file=${file##*/}
  case "$branch" in dev | main | release/* | v[0-9]*) continue ;; esac
  case " ${keep[*]} " in *" $file "*) continue ;; esac
  # "behind" and "identical" both mean that the commit is in this one
  case "$(gh api "$repo/compare/${GITHUB_SHA:?}...$commit" --jq .status 2>/dev/null || true)" in behind | identical) ;; *) continue ;; esac
  # A run that has a finished or running job is under way, whatever its own status says
  [ "$(gh api "$repo/actions/runs/$id/jobs?per_page=100" --jq '[.jobs[] | select(.status != "queued" and .status != "waiting" and .conclusion != "skipped")] | length')" = 0 ] || continue
  if gh api -X POST "$repo/actions/runs/$id/cancel" >/dev/null; then echo "Cancelled $file of $branch at ${commit:0:7}: run $id"; fi
done < <(gh api "$repo/actions/runs?status=queued&per_page=100" --jq '.workflow_runs[] | select(.head_branch and .path) | [.id, .head_sha, .head_branch, .path] | join(" ")')
