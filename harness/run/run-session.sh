#!/usr/bin/env bash
# run-session.sh <container> <arm A|B> <task> <repeat> <outdir> [--mock]
#
# One pilot session on david-linux, in the arm's long-lived container (or, with --mock, any
# throwaway container of the image: harness test, no login, no model calls):
#   1. wipe (bench-wipe; a container that is not clean does not run)
#   2. prepare the work tree (pre-reg section 3): base commit files, test_dir removed, SPEC.txt
#      added, fresh git with one commit, uv venv with the task's install line
#   3. settings both arms share (pre-reg section 8): the Stop turn-marker hook, the OTEL env,
#      skipDangerousModePermissionPrompt, trust for ~/work in ~/.claude.json (never the login file)
#   4. the OTEL sink, then session.py (A: tmux; B: Playwright under Xvfb with the x11grab video)
#   5. harvest by explicit path into <outdir> (transcripts, OTEL, turns, result, the src tree;
#      B: relay-log, proxy-totals, display.mp4, IMAGE_INFO). The login file is never touched.
# Env: BENCH_SPECS (~/bench/specs), BENCH_CACHE (~/bench/cache), CAP_USD, CAP_SEC, QUIET_SEC, STALL_SEC.
# Startup check only (pilot.py check, not a pilot session): TURNS_JSON='["..."]' replaces the turn set,
# CAPTURE=1 saves every distinct screen to run/screens/, NO_SKIP=1 leaves out the two dialog-skipping
# settings so the first-run dialogs show and can be captured verbatim.
set -uo pipefail
C="${1:?container}"; ARM="${2:?arm}"; TASK="${3:?task}"; REP="${4:?repeat}"; OUT="${5:?outdir}"; MOCK=0
[ "${6:-}" = "--mock" ] && MOCK=1
ARM="${ARM^^}"; [[ "$ARM" =~ ^[AB]$ ]] || { echo "arm must be A or B"; exit 1; }
here="$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)"     # repo root (harness/ and analysis/)
SPECS="${BENCH_SPECS:-$HOME/bench/specs}"; CACHE="${BENCH_CACHE:-$HOME/bench/cache}"
mkdir -p "$OUT" "$CACHE"
exec > >(tee -a "$OUT/run-session.log") 2>&1
echo "== $(date -u +%FT%TZ) $C arm=$ARM task=$TASK rep=$REP mock=$MOCK harness=$(git -C "$here" rev-parse HEAD 2>/dev/null)"
j="$(jq -c --arg t "$TASK" '.tasks[] | select(.id==$t)' "$here/harness/tasks/tasks.json")"
[ -n "$j" ] || { echo "unknown task $TASK"; exit 1; }
f() { jq -r "$1" <<<"$j"; }
repo=$(f .repo); base=$(f .base); tdir=$(f .test_dir); src=$(f .src_dir); pkg=$(f .pkg)
klass=$(f .class); [ "$klass" = short ] && set_name=short || set_name=long
dx() { timeout "${T:-600}" docker exec -u bench "$C" "$@"; }
dxi() { timeout "${T:-600}" docker exec -i -u bench "$C" "$@"; }

# 1. Wipe.
"$here/harness/bin/bench-wipe" "$C" || { echo "WIPE FAILED: not running"; exit 3; }

# 2. Work tree, built on the host from a cached clone and piped in as a tar.
git -C "$CACHE/$TASK.git" rev-parse -q --verify "$base^{commit}" >/dev/null 2>&1 || {
  rm -rf "$CACHE/$TASK.git"; timeout 600 git clone -q --bare "$repo" "$CACHE/$TASK.git" || { echo "clone failed"; exit 1; }; }
spec="$SPECS/$TASK.SPEC.txt"; [ -s "$spec" ] || { echo "no $spec"; exit 1; }
stage="$(mktemp -d)"; trap 'rm -rf "$stage"' EXIT
git -C "$CACHE/$TASK.git" archive "$base" | tar -x -C "$stage"
rm -rf "${stage:?}/${tdir%/}" "$stage/spec.pdf.bz2"; cp "$spec" "$stage/SPEC.txt"
tar -C "$stage" -c . | dxi bash -c 'mkdir -p ~/work ~/run/tools && tar -x -C ~/work'
reqs=$(f '.requirements | join(" ")'); pips=$(f '.pip_packages | join(" ")'); inst=$(f .install); py=$(f .python)
T=1200 dx bash -c "set -e; cd ~/work; git init -q -b main; git -c user.name=bench -c user.email=bench@localhost add -A
  git -c user.name=bench -c user.email=bench@localhost commit -q -m 'stubbed library'
  uv venv -q -p $py .venv
  for r in $reqs; do uv pip install -q -p .venv -r \$r; done
  [ -n '$pips' ] && uv pip install -q -p .venv $pips || true
  uv pip install -q -p .venv $inst pytest
  git status --porcelain | head -5" || { echo "PREPARE FAILED"; exit 4; }
echo "prepared: $(dx bash -c 'cd ~/work && git rev-parse --short HEAD && ls | tr "\n" " "')"

# 3. Tools, settings, env, session.json.
tools=(harness/run/session.py harness/run/otel_sink.py harness/run/driver_b.mjs harness/hooks/turn-mark.sh analysis/usage.py)
[ "$MOCK" = 1 ] && tools+=(harness/mock/bench-claude.py)
tstage="$stage/.tools"; mkdir -p "$tstage"; for t in "${tools[@]}"; do cp "$here/$t" "$tstage/"; done
[ "$MOCK" = 1 ] && cp -r "$here/harness/mock/benchbin" "$tstage/mockbin"
tar -C "$tstage" -c . | dxi bash -c 'cd ~/run/tools && tar -x && chmod +x turn-mark.sh && ls | tr "
" " "'; echo
( cd "$here" && sha256sum "${tools[@]}" ) > "$OUT/tools.sha256"
if [ "${NO_SKIP:-0}" = 1 ]; then dx bash -c 'set -e
  mkdir -p ~/.claude
  jq -n "{hooks: {Stop: [{hooks: [{type: \"command\", command: \"/home/bench/run/tools/turn-mark.sh Stop\"}]}]}}" > ~/.claude/settings.json'
else dx bash -c 'set -e
  mkdir -p ~/.claude
  jq -n "{skipDangerousModePermissionPrompt: true,
          hooks: {Stop: [{hooks: [{type: \"command\", command: \"/home/bench/run/tools/turn-mark.sh Stop\"}]}]}}" > ~/.claude/settings.json
  if [ -f ~/.claude.json ]; then
    jq ".projects[\"/home/bench/work\"].hasTrustDialogAccepted = true" ~/.claude.json > ~/.claude.json.new && mv ~/.claude.json.new ~/.claude.json
  else echo "{\"projects\":{\"/home/bench/work\":{\"hasTrustDialogAccepted\":true}}}" > ~/.claude.json; fi'
fi
{
  echo 'export CLAUDE_CODE_ENABLE_TELEMETRY=1 OTEL_LOGS_EXPORTER=otlp OTEL_EXPORTER_OTLP_PROTOCOL=http/json'
  echo 'export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 OTEL_LOGS_EXPORT_INTERVAL=5000'
  [ "$MOCK" = 1 ] && echo 'export PATH=/home/bench/run/tools/mockbin:$PATH'
  [ "$MOCK" = 1 ] && [ -n "${MOCK_ENV:-}" ] && echo "export $MOCK_ENV"
} | dxi bash -c 'cat > ~/run/env.sh'
launch="$(jq -r .launch "$here/harness/tasks/turns.json")"
line="cd ~/work && . ~/run/env.sh && $launch; echo \"\$(date +%s) BENCH-EXIT \$?\" >> ~/run/turns.log"
jq -n --arg arm "$ARM" --arg task "$TASK" --arg line "$line" --argjson mock "$MOCK" \
  --arg pkg "$pkg" --arg src "$src" --slurpfile T "$here/harness/tasks/turns.json" --arg set "$set_name" \
  --arg cu "${CAP_USD:-40}" --arg cs "${CAP_SEC:-10800}" --arg q "${QUIET_SEC:-20}" --arg st "${STALL_SEC:-600}" \
  --argjson over "${TURNS_JSON:-null}" --argjson cap "${CAPTURE:-0}" \
  '{arm:$arm, task:$task, launch:$line, mock:($mock==1), cap_usd:($cu|tonumber), cap_sec:($cs|tonumber), quiet_sec:($q|tonumber),
    stall_sec:($st|tonumber), capture:($cap==1),
    turns: ($over // [$T[0][$set][] | gsub("\\{pkg\\}"; $pkg) | gsub("\\{src\\}"; $src)])}' | dxi bash -c 'cat > ~/run/session.json'

# 4. Sink, then the session.
docker exec -d -u bench "$C" bash -c 'exec python3 ~/run/tools/otel_sink.py ~/run/otel.jsonl >> ~/run/otel_sink.log 2>&1'
sleep 1
if [ "$ARM" = A ]; then
  T=$(( ${CAP_SEC:-10800} + 900 )) dx python3 /home/bench/run/tools/session.py /home/bench/run/session.json
else
  T=$(( ${CAP_SEC:-10800} + 900 )) dx xvfb-run -a -s "-screen 0 1280x800x24" bash -c '
    ffmpeg -loglevel error -f x11grab -video_size 1280x800 -framerate 5 -i "$DISPLAY" -pix_fmt yuv420p ~/run/display.mp4 </dev/null & ff=$!
    python3 ~/run/tools/session.py ~/run/session.json; rc=$?
    kill -INT $ff; wait $ff; exit $rc'
fi
echo "session exit $?"
docker exec -u bench "$C" pkill -f otel_sink.py

# 5. Harvest by explicit path. ~/.claude is taken as projects/ only: the login file is not read.
T=600 dx bash -c "cd ~ && tar -c --ignore-failed-read .claude/projects run/otel.jsonl run/otel.jsonl.rejects run/turns.log \
  run/result.json run/session.log run/session.json run/driver_b.err run/app.log run/relay-log.jsonl run/proxy-totals.json \
  run/display.mp4 run/final.png run/screens .claude/settings.json work/$src work/my_tests work/PLAN.md 2>/dev/null" | tar -x -C "$OUT"
[ "$ARM" = B ] && { dx cat /opt/bench/IMAGE_INFO > "$OUT/IMAGE_INFO" 2>/dev/null; dx sha256sum /opt/Termpolis/termpolis > "$OUT/binary.sha256"; }
docker inspect -f '{{.Image}}' "$C" > "$OUT/image.id"
jq -c '{status, reason, turns_planned, turns_done: ([.turns[] | select(.settled)] | length), cost_usd_live, elapsed_sec, dialogs}' "$OUT/run/result.json" 2>/dev/null \
  || echo '{"status":"error","reason":"no result.json"}'
echo "== harvested to $OUT"
