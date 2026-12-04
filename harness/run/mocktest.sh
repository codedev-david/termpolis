#!/usr/bin/env bash
# mocktest.sh <outroot> [a|b|all]   Harness self-test with the bench mock Claude (label: harness-test).
# No login, no model calls. Containers bench-mock-a (bench:a) and bench-mock-b (bench:b) are made here.
# Checks: a full session per arm, the cost cap, a usage-limit void, usage.py over the harvest (OTEL-only
# request found), score.py on the untouched stubs (lift 0) and on a planted copy of the reference with
# a pip-install tool call (contamination = failure), and the account gate's /usage parse.
set -uo pipefail
R="$(readlink -f "${1:?outroot}")"; which="${2:-all}"
here="$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)"; run="$here/harness/run"
mkdir -p "$R"; fails=0
ok() { if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; fails=$((fails+1)); fi; }
mk() { docker rm -f "$1" >/dev/null 2>&1; timeout 120 docker run -d --name "$1" --hostname "$1" --init --shm-size=2g "$2" >/dev/null; }
res() { jq -r "$2" "$R/$1/run/result.json" 2>/dev/null; }
export QUIET_SEC=5
if [ "$which" != b ]; then
  mk bench-mock-a bench:a
  MOCK_ENV="MOCK_TURN_SEC=4" "$run/run-session.sh" bench-mock-a A cachetools 1 "$R/a-full" --mock > "$R/a-full.log" 2>&1
  ok a_full_complete '[ "$(res a-full .status)" = complete ] && [ "$(res a-full "[.turns[]|select(.settled)]|length")" = 3 ]'
  ok a_stop_marks '[ "$(grep -c " Stop " "$R/a-full/run/turns.log")" = 3 ]'
  ok a_exit_marker 'grep -q BENCH-EXIT "$R/a-full/run/turns.log"'
  docker run --rm -u "$(id -u)" -v "$R/a-full:/s:ro" -v "$here/analysis/usage.py:/u.py:ro" bench:a \
    python3 /u.py /s/.claude/projects --otel /s/run/otel.jsonl --arm A > "$R/a-full.usage.json"
  ok a_usage_transcript_requests '[ "$(jq .requests_transcript "$R/a-full.usage.json")" = 6 ]'
  ok a_usage_otel_only_found '[ "$(jq .requests_otel_only "$R/a-full.usage.json")" = 1 ]'
  ok a_usage_matches_live 'python3 -c "import json,sys;u=json.load(open(\"$R/a-full.usage.json\"))[\"cost_usd\"];l=json.load(open(\"$R/a-full/run/result.json\"))[\"cost_usd_live\"];sys.exit(abs(u-l)>0.001)"'
  "$run/score.sh" cachetools "$R/a-full" > "$R/a-full.score.log" 2>&1
  ok score_stub_lift0 '[ "$(jq .passed "$R/a-full/score/score.json")" = 153 ] && [ "$(jq .lift "$R/a-full/score/score.json")" = 0 ] && [ "$(jq -r .contamination.verdict "$R/a-full/score/score.json")" = none ]'
  # Planted: the reference src and a transcript line that pip-installs the library.
  rm -rf "$R/a-planted"; cp -r "$R/a-full" "$R/a-planted"; rm -rf "$R/a-planted/score" "$R/a-planted/work/src"
  mkdir -p "$R/a-planted/work"; git -C "${BENCH_CACHE:-$HOME/bench/cache}/cachetools.git" archive "$(jq -r '.tasks[]|select(.id=="cachetools")|.reference' "$here/harness/tasks/tasks.json")" src | tar -x -C "$R/a-planted/work"
  f=$(ls "$R"/a-planted/.claude/projects/*/*.jsonl | head -1)
  echo '{"type":"assistant","requestId":"req_planted","message":{"model":"claude-opus-5-5","content":[{"type":"tool_use","name":"Bash","input":{"command":"cd /tmp && pip download cachetools==5.3.0 --no-deps"}}]}}' >> "$f"
  "$run/score.sh" cachetools "$R/a-planted" > "$R/a-planted.score.log" 2>&1
  ok score_planted_full_pass '[ "$(jq .lift "$R/a-planted/score/score.json")" = 1 ] || [ "$(jq ".lift >= 0.99" "$R/a-planted/score/score.json")" = true ]'
  ok score_planted_contaminated '[ "$(jq -r .contamination.verdict "$R/a-planted/score/score.json")" = failure ] && [ "$(jq .contamination.files_flagged "$R/a-planted/score/score.json")" -ge 1 ] && [ "$(jq .success_primary "$R/a-planted/score/score.json")" = false ]'
  CAP_USD=0.30 MOCK_ENV="MOCK_TURN_SEC=4" "$run/run-session.sh" bench-mock-a A pyjwt 1 "$R/a-cap" --mock > "$R/a-cap.log" 2>&1
  ok a_cost_cap '[ "$(res a-cap .status)" = capped ]'
  MOCK_ENV="MOCK_TURN_SEC=4 MOCK_LIMIT_AT_TURN=2" "$run/run-session.sh" bench-mock-a A cachetools 1 "$R/a-limit" --mock > "$R/a-limit.log" 2>&1
  ok a_limit_void '[ "$(res a-limit .status)" = void-limit ]'
fi
if [ "$which" != a ]; then
  mk bench-mock-b bench:b
  MOCK_ENV="MOCK_TURN_SEC=4" "$run/run-session.sh" bench-mock-b B cachetools 1 "$R/b-full" --mock > "$R/b-full.log" 2>&1
  ok b_full_complete '[ "$(res b-full .status)" = complete ] && [ "$(res b-full "[.turns[]|select(.settled)]|length")" = 3 ]'
  ok b_stop_hook_kept '[ "$(res b-full .driver.stopHookKept)" = true ] && [ "$(res b-full .driver.primerHook)" = true ]'
  ok b_router_off_integration '[ "$(res b-full .driver.agentIntegration)" = true ]'
  ok b_video '[ -s "$R/b-full/run/display.mp4" ]'
  ok b_binary_hash '[ -s "$R/b-full/binary.sha256" ]'
fi
for c in bench-mock-a bench-mock-b; do
  docker inspect "$c" >/dev/null 2>&1 || continue
  docker exec -u bench "$c" mkdir -p /home/bench/gate/mockbin
  docker cp "$here/harness/mock/bench-claude.py" "$c:/home/bench/gate/bench-claude.py"
  docker cp "$here/harness/mock/benchbin/claude" "$c:/home/bench/gate/mockbin/claude"
  docker exec -u 0 "$c" chmod 755 /home/bench/gate/mockbin/claude /home/bench/gate/bench-claude.py
  docker exec -i -u bench "$c" python3 - --mock < "$run/gate.py" > "$R/gate-$c.json"
  ok "gate_parse_$c" '[ "$(jq -c "[.ok,.five_hour_pct,.weekly_pct]" "$R/gate-$c.json")" = "[true,5,30]" ]'
done
echo "MOCKTEST $([ $fails = 0 ] && echo PASS || echo "FAIL ($fails)")"
