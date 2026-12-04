#!/usr/bin/env bash
# score.sh <task> <session-dir> [image=bench:a]   Pre-reg section 6, outside the arm container:
# a throwaway container (no login volume, no network beyond uv's package index) builds the scoring
# tree and runs the hidden tests. Writes <session-dir>/score/{score.json,contamination.json,pytest.*}.
# Env: BENCH_REFCOUNT (~/bench/refcount), BENCH_CACHE (~/bench/cache).
set -uo pipefail
TASK="${1:?task}"; S="$(readlink -f "${2:?session dir}")"; IMG="${3:-bench:a}"
here="$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)"
REF="${BENCH_REFCOUNT:-$HOME/bench/refcount}"; CACHE="${BENCH_CACHE:-$HOME/bench/cache}"
jq -c --arg t "$TASK" '.tasks[] | select(.id==$t)' "$here/harness/tasks/tasks.json" > "$S/task.json"
[ -s "$S/task.json" ] || { echo "unknown task"; exit 1; }
[ -d "$CACHE/$TASK.git" ] || { echo "no clone $CACHE/$TASK.git"; exit 1; }
mkdir -p "$S/score"
timeout 3600 docker run --rm -u "$(id -u)" -e HOME=/tmp -w /tmp \
  -v "$S:/s" -v "$REF:/ref:ro" -v "$CACHE/$TASK.git:/bare:ro" -v "$here/harness/run/score.py:/score.py:ro" \
  "$IMG" python3 /score.py /s/task.json /s /ref /bare /s/score
