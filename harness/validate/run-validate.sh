#!/usr/bin/env bash
# run-validate.sh <image> <outdir>   Harness validation (label: harness-test) with the mock Claude.
# Throwaway container, no login volume, no host mounts; results copied out with docker cp.
set -uo pipefail
image="${1:?usage: run-validate.sh <image> <outdir>}"; out="${2:?outdir}"
name="bench-validate-$$"
mkdir -p "$out"
timeout 900 docker run --name "$name" --init --shm-size=2g "$image" \
  bash -lc 'xvfb-run -a -s "-screen 0 1280x800x24" node /opt/bench/harness/validate/validate_b.mjs' 2>&1 | tee "$out/console.log"
rc=${PIPESTATUS[0]}
timeout 120 docker cp "$name:/home/bench/out/." "$out/" || echo "docker cp failed"
timeout 60 docker rm -f "$name" >/dev/null 2>&1 || true
echo "VALIDATE_EXIT $rc out=$out"
exit "$rc"
