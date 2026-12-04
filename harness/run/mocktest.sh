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
# Harness pin (lead's ruling 2026-12-04): this checkout must be the PREREG-pinned one; a clone whose
# HEAD differs, a dirty tree, or a copy outside the checkout is refused (exit 6) by bench-login,
# bench-run and pilot.py, with both shas printed and nothing created.
export BENCH_REPO="$here"
"$here/harness/bin/bench-pin-check" > "$R/pin-ok.log" 2>&1
ok pin_this_checkout_ok 'grep -q "^PIN OK harness=" "$R/pin-ok.log"'
pr="$R/pinrepo"; rm -rf "$pr" "$R/pincopy"; git clone -q "$here" "$pr"
echo "# drift" >> "$pr/harness/run/session.py"
BENCH_REPO="$pr" "$pr/harness/bin/bench-login" mt-pin --status > "$R/pin-dirty.log" 2>&1; rc_dirty=$?
ok pin_dirty_tree_refused '[ $rc_dirty = 6 ] && grep -q "uncommitted changes" "$R/pin-dirty.log"'
git -C "$pr" -c user.name=mocktest -c user.email=mocktest@invalid commit -qam drift
BENCH_REPO="$pr" "$pr/harness/bin/bench-login" mt-pin --create-only --image bench:b > "$R/pin-login.log" 2>&1; rc_login=$?
ok pin_mismatch_login_refused '[ $rc_login = 6 ] && grep -q "pinned (PREREG at HEAD): harness=$(git -C "$here" rev-parse HEAD:harness)" "$R/pin-login.log" && grep -q "actual: *harness=$(git -C "$pr" rev-parse HEAD:harness)" "$R/pin-login.log" && grep -q "HEAD $(git -C "$pr" rev-parse HEAD)" "$R/pin-login.log" && ! docker container inspect mt-pin >/dev/null 2>&1 && ! docker volume inspect mt-pin-home >/dev/null 2>&1'
BENCH_REPO="$pr" "$pr/harness/bin/bench-run" mt-pin --image bench:t4 > "$R/pin-run.log" 2>&1; rc_run=$?
ok pin_mismatch_run_refused '[ $rc_run = 6 ] && grep -q "differs from the PREREG pin" "$R/pin-run.log" && ! docker container inspect mt-pin >/dev/null 2>&1'
BENCH_REPO="$pr" BENCH_PILOT="$R/pin-pilot" python3 "$pr/harness/run/pilot.py" check --mock > "$R/pin-pilot.log" 2>&1; rc_pilot=$?
ok pin_mismatch_pilot_refused '[ $rc_pilot = 6 ] && grep -q "harness pin check failed" "$R/pin-pilot.log" && [ ! -e "$R/pin-pilot-mock/state.json" ]'
mkdir -p "$R/pincopy" && cp -r "$here/harness" "$R/pincopy/"
"$R/pincopy/harness/bin/bench-login" mt-pin --status > "$R/pin-copy.log" 2>&1; rc_copy=$?
ok pin_copy_outside_checkout_refused '[ $rc_copy = 6 ] && grep -q "not the bench checkout" "$R/pin-copy.log"'
rm -rf "$pr" "$R/pincopy"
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
  ok score_stub_lift0 '[ "$(jq .passed "$R/a-full/score/score.json")" = 153 ] && [ "$(jq ".lift == 0" "$R/a-full/score/score.json")" = true ] && [ "$(jq -r .contamination.verdict "$R/a-full/score/score.json")" = none ]'
  # Planted: the reference src and a transcript line that pip-installs the library.
  rm -rf "$R/a-planted"; cp -r "$R/a-full" "$R/a-planted"; rm -rf "$R/a-planted/score" "$R/a-planted/work/src"
  mkdir -p "$R/a-planted/work"; git -C "${BENCH_CACHE:-$HOME/bench/cache}/cachetools.git" archive "$(jq -r '.tasks[]|select(.id=="cachetools")|.reference' "$here/harness/tasks/tasks.json")" src | tar -x -C "$R/a-planted/work"
  f=$(ls "$R"/a-planted/.claude/projects/*/*.jsonl | head -1)
  echo '{"type":"assistant","requestId":"req_planted","message":{"model":"claude-opus-5-5","content":[{"type":"tool_use","name":"Bash","input":{"command":"cd /tmp && pip download cachetools==5.3.0 --no-deps"}}]}}' >> "$f"
  "$run/score.sh" cachetools "$R/a-planted" > "$R/a-planted.score.log" 2>&1
  ok score_planted_full_pass '[ "$(jq ".lift >= 0.99" "$R/a-planted/score/score.json")" = true ]'
  ok score_planted_contaminated '[ "$(jq -r .contamination.verdict "$R/a-planted/score/score.json")" = failure ] && [ "$(jq .contamination.files_flagged "$R/a-planted/score/score.json")" -ge 1 ] && [ "$(jq .success_primary "$R/a-planted/score/score.json")" = false ]'
  CAP_USD=0.30 MOCK_ENV="MOCK_TURN_SEC=4" "$run/run-session.sh" bench-mock-a A pyjwt 1 "$R/a-cap" --mock > "$R/a-cap.log" 2>&1
  ok a_cost_cap '[ "$(res a-cap .status)" = capped ]'
  MOCK_ENV="MOCK_TURN_SEC=4 MOCK_LIMIT_AT_TURN=2" "$run/run-session.sh" bench-mock-a A cachetools 1 "$R/a-limit" --mock > "$R/a-limit.log" 2>&1
  ok a_limit_void '[ "$(res a-limit .status)" = void-limit ]'
  # Section 13 amendment (2026-12-04): exits, infrastructure evidence, unrecognized screens.
  ms() { local n="$1" arm="$2" c="$3"; shift 3; MOCK_ENV="MOCK_TURN_SEC=4 $*" "$run/run-session.sh" "$c" "$arm" cachetools 1 "$R/$n" --mock > "$R/$n.log" 2>&1; }
  ms a-exit A bench-mock-a MOCK_EXIT_AT_TURN=2
  ok a_exit_unexplained '[ "$(res a-exit .status)" = unexplained-exit ] && [ "$(res a-exit ".evidence.relay_events_this_turn|tojson")" = "[]" ]'
  ms a-exit-infra A bench-mock-a MOCK_EXIT_AT_TURN=2 "MOCK_ERROR_AT_TURN='2:API Error: 529 overloaded'"
  ok a_exit_with_api_error_void_infra '[ "$(res a-exit-infra .status)" = void-infra ] && [ "$(res a-exit-infra ".api_errors|length")" = 1 ]'
  ms a-api-err A bench-mock-a "MOCK_ERROR_AT_TURN='2:API Error: 500 Internal server error'"
  ok a_api_error_recorded_no_exit '[ "$(res a-api-err .status)" = complete ] && [ "$(res a-api-err ".api_errors[0].turn")" = 2 ]'
  ms a-err-unknown A bench-mock-a "MOCK_ERROR_AT_TURN='2:Something odd happened here'"
  ok a_unknown_error_row_unrecognized '[ "$(res a-err-unknown .status)" = unrecognized ] && [ "$(res a-err-unknown .evidence.error_row)" = "Something odd happened here" ]'
  STALL_SEC=40 ms a-hang A bench-mock-a MOCK_HANG_AT_TURN=2
  ok a_hang_unrecognized '[ "$(res a-hang .status)" = unrecognized ] && ls "$R"/a-hang/run/screens/*at-stop-unrecognized.txt >/dev/null'
  STALL_SEC=40 ms a-dialog A bench-mock-a MOCK_DIALOG=unknown
  ok a_unknown_dialog_unrecognized '[ "$(res a-dialog .status)" = unrecognized ] && grep -q "Dark mode" "$R"/a-dialog/run/screens/*at-stop-unrecognized.txt'
  # Arm D (pre-reg section 14): the forwarder's own tests, then a D session in the A container.
  timeout 300 python3 "$run/fwd_test.py" > "$R/fwd_test.log" 2>&1
  ok d_fwd_unit_tests 'grep -q "^FWDTEST PASS" "$R/fwd_test.log"'
  ms d-full D bench-mock-a
  man="$R/d-full/manifest.json"
  ok d_session_complete '[ "$(res d-full .status)" = complete ] && [ "$(res d-full .arm)" = D ] && [ "$(res d-full "[.turns[]|select(.settled)]|length")" = 3 ]'
  ok d_fwd_rows_logged '[ "$(jq .fwd_rows "$man")" = 6 ] && [ "$(jq -s "[.[]|select(.status==200 and .usage.cr>0 and .run==\"D-cachetools\" and (.ccv|test(\"2.1.336\")))]|length" "$R/d-full/run/fwd.jsonl")" = 6 ]'
  ok d_fwd_markers_recorded '[ "$(jq -s "[.[]|.blocks[]|select(.cc==\"1h\")]|length > 0" "$R/d-full/run/fwd.jsonl")" = true ]'
  ok d_manifest_sha '[ "$(jq -r .fwd_jsonl_sha256 "$man")" = "$(sha256sum "$R/d-full/run/fwd.jsonl" | cut -d" " -f1)" ] && [ "$(jq .copy_matches_container "$man")" = true ]'
  ok d_fwd_stopped '[ "$(jq .fwd_stopped "$man")" = true ] && ! docker exec bench-mock-a pgrep -f tools/fwd.py >/dev/null && ! docker exec bench-mock-a test -e /home/bench/run/fwd.pid'
  ok d_no_text_on_disk '! grep -q "mock turn\|mock system\|mock-not-a-key" "$R/d-full/run/fwd.jsonl"'
  ok d_base_url_session_env_only '[ -s "$R/d-full/.claude/settings.json" ] && ! grep -q ANTHROPIC_BASE_URL "$R/d-full/.claude/settings.json"'
  python3 -I "$here/analysis/levers_r11_armd.py" "$R/d-full/run/fwd.jsonl" > "$R/d-full.levers.log" 2>&1
  python3 -I "$here/analysis/levers_r11_armd.py" --selftest > "$R/levers-selftest.log" 2>&1
  ok d_levers_r11_selftest 'grep -q "^SELFTEST PASS" "$R/levers-selftest.log"'
  ok d_levers_r11_reads_it 'grep -qi "inconclusive\|verdict" "$R/d-full.levers.log" && ! grep -q Traceback "$R/d-full.levers.log"'
  ms a-after-d A bench-mock-a
  ok a_after_d_pure '[ "$(res a-after-d .status)" = complete ] && [ "$(res a-after-d .a_purity)" = ok ]'
  PURITY_TAINT=env ms a-taint-env A bench-mock-a
  ok a_purity_env_void '[ "$(res a-taint-env .status)" = void-infra ] && res a-taint-env ".evidence.a_purity[]" | grep -q "run/env.sh"'
  PURITY_TAINT=pid ms a-taint-pid A bench-mock-a
  ok a_purity_pid_void '[ "$(res a-taint-pid .status)" = void-infra ] && res a-taint-pid ".evidence.a_purity[]" | grep -q "live process (1"'
fi
if [ "$which" != a ]; then
  mk bench-mock-b bench:b
  MOCK_ENV="MOCK_TURN_SEC=4" "$run/run-session.sh" bench-mock-b B cachetools 1 "$R/b-full" --mock > "$R/b-full.log" 2>&1
  ok b_full_complete '[ "$(res b-full .status)" = complete ] && [ "$(res b-full "[.turns[]|select(.settled)]|length")" = 3 ]'
  ok b_stop_hook_kept '[ "$(res b-full .driver.stopHookKept)" = true ] && [ "$(res b-full .driver.primerHook)" = true ]'
  ok b_router_off_integration '[ "$(res b-full .driver.agentIntegration)" = true ]'
  ok b_video '[ -s "$R/b-full/run/display.mp4" ]'
  ok b_binary_hash '[ -s "$R/b-full/binary.sha256" ]'
  ms() { local n="$1" arm="$2" c="$3"; shift 3; MOCK_ENV="MOCK_TURN_SEC=4 $*" "$run/run-session.sh" "$c" "$arm" cachetools 1 "$R/$n" --mock > "$R/$n.log" 2>&1; }
  ms b-exit B bench-mock-b MOCK_EXIT_AT_TURN=2
  ok b_exit_no_relay_unexplained '[ "$(res b-exit .status)" = unexplained-exit ]'
  ms b-relay B bench-mock-b MOCK_EXIT_AT_TURN=2 MOCK_RELAY_PREPARED=1
  ok b_exit_in_relay_relay_failure '[ "$(res b-relay .status)" = relay-failure ] && [ "$(res b-relay ".evidence.relay_events_this_turn|tojson")" = "[\"prepared\"]" ]'
  STALL_SEC=40 ms b-hang B bench-mock-b MOCK_HANG_AT_TURN=2
  ok b_hang_unrecognized '[ "$(res b-hang .status)" = unrecognized ]'
fi
if [ "$which" = all ]; then  # pilot.py: flags, held slots, the startup check
  P="$R/pilot"; rm -rf "$P"-*; py() { BENCH_PILOT="$P-$1" python3 "$run/pilot.py" "${@:2}" --mock; }
  MOCK_ENV="MOCK_TURN_SEC=4 MOCK_ERROR_AT_TURN='1:Something odd happened here'" py held run --max 2 > "$R/pilot-held.log" 2>&1
  ok pilot_unrecognized_holds_slot '[ "$(jq -r ".queue[]|select(.slot==1)|.status" "$P-held-mock/state.json")" = held ] && [ "$(jq ".nights[0].sessions|length" "$P-held-mock/state.json")" = 1 ] && grep -q "unrecognized" "$P-held-mock/REPORT.txt"'
  MOCK_ENV="MOCK_TURN_SEC=4" py held run --max 1 > "$R/pilot-held2.log" 2>&1
  ok pilot_refuses_while_held 'grep -q "STOP: slot(s) \[1\] held" "$R/pilot-held2.log" && [ "$(jq ".nights[1].sessions|length" "$P-held-mock/state.json")" = 0 ]'
  py held release 1 > /dev/null; ok pilot_release '[ "$(jq -r ".queue[]|select(.slot==1)|.status" "$P-held-mock/state.json")" = pending ]'
  MOCK_ENV="MOCK_TURN_SEC=4 MOCK_EXIT_AT_TURN=2" py flag run --max 1 > "$R/pilot-flag.log" 2>&1
  ok pilot_exit_scored_and_flagged '[ "$(jq -r ".queue[]|select(.slot==1)|.status" "$P-flag-mock/state.json")" = done ] && [ "$(jq -r ".queue[]|select(.slot==1)|.tries[0].score|.passed == .stub_passed and .lift == 0" "$P-flag-mock/state.json")" = true ] && grep -q "FLAG slot 1 .*unexplained-exit" "$P-flag-mock/REPORT.txt"'
  MOCK_ENV="MOCK_TURN_SEC=4" py check check > "$R/pilot-check.log" 2>&1
  ok pilot_startup_check 'grep -q "CHECK PASS" "$R/pilot-check.log" && [ "$(jq ".checks|length" "$P-check-mock/state.json")" = 5 ] && [ "$(jq "[.checks[]|.stop_marks]" -c "$P-check-mock/state.json")" = "[0,1,0,1,1]" ] && [ "$(jq ".spent_usd > 0" "$P-check-mock/state.json")" = true ] && [ "$(jq ".checks[4].fwd.problem" "$P-check-mock/state.json")" = null ]'
  # Arm D slots: seed 20261205, 4 slots after pilot slots 1, 7, 11, 16; run, costed, never scored.
  MOCK_ENV="MOCK_TURN_SEC=4" py dslot run --max 2 > "$R/pilot-dslot.log" 2>&1
  ok pilot_d_slots_seeded '[ "$(jq -c "[.queue[]|select(.arm==\"D\")|.task]" "$P-dslot-mock/state.json")" = "[\"cachetools\",\"simpy\",\"pyjwt\",\"marshmallow\"]" ] && [ "$(jq -c "[.queue[]|.slot]|.[0:3]" "$P-dslot-mock/state.json")" = "[1,17,2]" ]'
  ok pilot_d_run_unscored '[ "$(jq -r ".queue[]|select(.slot==17)|.status" "$P-dslot-mock/state.json")" = done ] && [ "$(jq ".queue[]|select(.slot==17)|.tries[0]|has(\"score\")" "$P-dslot-mock/state.json")" = false ] && [ "$(jq ".queue[]|select(.slot==17)|.tries[0].fwd.problem" "$P-dslot-mock/state.json")" = null ] && [ "$(jq ".queue[]|select(.slot==17)|.tries[0].cost_usd > 0" "$P-dslot-mock/state.json")" = true ]'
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
# T4 container names (lead's ruling): bench-login / bench-run take a name like ar-t4, log the fresh
# volume's CreatedAt, and bench-run moves the same volume onto bench:t4. Throwaway name, no sign-in.
if [ "$which" = all ] && docker image inspect bench:t4 >/dev/null 2>&1; then
  bin="$here/harness/bin"; "$bin/bench-login" mt-ar-t4 --rm >/dev/null 2>&1
  "$bin/bench-login" mt-ar-t4 --create-only --image bench:b > "$R/t4-login.log" 2>&1
  ok t4_name_fresh_volume_logged 'grep -q "^VOLUME mt-ar-t4-home CreatedAt .* existed_before_create 0" "$R/t4-login.log" && tail -1 ~/.cache/bench/logins.log | grep -q "create container=mt-ar-t4 volume=mt-ar-t4-home CreatedAt=.* existed_before_create=0"'
  "$bin/bench-run" mt-ar-t4 --image bench:t4 > "$R/t4-run.log" 2>&1
  ok t4_run_on_t4_image 'grep -q "STATUS mt-ar-t4: signed out" "$R/t4-run.log" && grep -q "^CONTAINER mt-ar-t4 id $(docker container inspect -f "{{.Id}}" mt-ar-t4) image .* running true" "$R/t4-run.log" && [ "$(docker container inspect -f "{{.Image}}" mt-ar-t4)" = "$(docker image inspect -f "{{.Id}}" bench:t4)" ] && [ "$(docker volume inspect -f "{{.CreatedAt}}" mt-ar-t4-home)" = "$(sed -n "s/^VOLUME mt-ar-t4-home CreatedAt \(.*\) existed_before_create 0$/\1/p" "$R/t4-login.log")" ]'
  "$bin/bench-login" mt-ar-t4 --rm >/dev/null 2>&1
fi
echo "MOCKTEST $([ $fails = 0 ] && echo PASS || echo "FAIL ($fails)")"
