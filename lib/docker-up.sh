#!/usr/bin/env bash

# docker-up.sh - Waits until Docker answers, and opens Docker Desktop first when it is closed.
# At a job's end the runner ends every process that carries the job's RUNNER_TRACKING_ID. A Docker started with it would go down with
# the job, under every other job on the machine. So it starts with a clean environment, hidden.


set -euo pipefail

# A stuck Docker hangs "docker info" itself, and macOS has no timeout command, so perl ends an ask after 10 seconds
up() { perl -e '$p = fork // exit 1; exec @ARGV or exit 1 unless $p; $SIG{ALRM} = sub { kill 9, $p; exit 1 }; alarm 10; waitpid $p, 0; exit($? ? 1 : 0)' docker info >/dev/null 2>&1; }

up && exit 0
command -v docker >/dev/null || { echo "::error::Docker is not installed here"; exit 1; }
if command -v open >/dev/null; then
  env -i HOME="$HOME" USER="${USER:-$(id -un)}" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" open -g -j -a Docker || echo "::warning::Docker did not open"
fi
for _ in $(seq 1 "${DOCKER_TRIES:-60}"); do up && exit 0; sleep "${DOCKER_PAUSE:-3}"; done
echo "::error::Docker did not answer"
exit 1
