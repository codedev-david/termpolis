#!/usr/bin/env bash
# run-validate.sh <image> <outdir> [ENV=VAL ...]   Harness validation (label: harness-test) with the
# mock Claude. Throwaway container, no login volume, no host mounts; results copied out with docker cp.
# Also records the whole Xvfb display with ffmpeg x11grab (display.mp4), as T4 does.
set -uo pipefail
image="${1:?usage: run-validate.sh <image> <outdir> [ENV=VAL ...]}"; out="${2:?outdir}"; shift 2
envs=(); for e in "$@"; do envs+=(-e "$e"); done
name="bench-validate-$$"
mkdir -p "$out"
timeout 900 docker run --name "$name" --init --shm-size=2g -e ELECTRON_ENABLE_LOGGING=1 ${envs[@]+"${envs[@]}"} "$image" \
  xvfb-run -a -s "-screen 0 1280x800x24" bash -c '
    mkdir -p /home/bench/out
    ffmpeg -loglevel error -f x11grab -video_size 1280x800 -framerate 10 -i "$DISPLAY" -pix_fmt yuv420p /home/bench/out/display.mp4 </dev/null & ff=$!
    timeout -s INT 600 node /opt/bench/harness/validate/validate_b.mjs; rc=$?
    ffmpeg -loglevel error -f x11grab -video_size 1280x800 -i "$DISPLAY" -frames:v 1 /home/bench/out/display-end.png </dev/null || true
    kill -INT $ff; wait $ff
    exit $rc' 2>&1 | tee "$out/console.log"
rc=${PIPESTATUS[0]}
timeout 120 docker cp "$name:/home/bench/out/." "$out/" || echo "docker cp failed"
timeout 60 docker rm -f "$name" >/dev/null 2>&1 || true
echo "VALIDATE_EXIT $rc out=$out"
exit "$rc"
