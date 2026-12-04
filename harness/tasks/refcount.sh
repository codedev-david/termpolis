#!/usr/bin/env bash
# refcount.sh <out-dir> [task ...]   No model calls. For each task in tasks.json: the hidden tests
# (test_dir at the BASE commit) are run twice, once against the REFERENCE implementation and once
# against the BASE stubs, each in a fresh uv venv with the task's Python and install line.
# Writes <out>/<task>.{ref,stub}.json (pytest-json-report) and <out>/refcount.tsv:
#   task  ref_passed  ref_failed  ref_error  stub_passed  collected
# The reference-passing node ids are the success denominator (PREREG section 6).
set -uo pipefail
here="$(dirname "$(readlink -f "$0")")"; out="${1:?out dir}"; shift
mkdir -p "$out"; tasks=("$@")
[ ${#tasks[@]} -gt 0 ] || mapfile -t tasks < <(jq -r '.tasks[].id' "$here/tasks.json")
printf 'task\tref_passed\tref_failed\tref_error\tstub_passed\tcollected\n' > "$out/refcount.tsv"
for t in "${tasks[@]}"; do
  j="$(jq -c --arg t "$t" '.tasks[] | select(.id==$t)' "$here/tasks.json")"
  repo=$(jq -r .repo <<<"$j"); base=$(jq -r .base <<<"$j"); ref=$(jq -r .reference <<<"$j")
  py=$(jq -r .python <<<"$j"); inst=$(jq -r .install <<<"$j"); tdir=$(jq -r .test_dir <<<"$j")
  w="$out/work/$t"; rm -rf "$w"; mkdir -p "$w"
  timeout 600 git clone -q "$repo" "$w/src" || { echo "$t clone failed"; continue; }
  git -C "$w/src" archive "$base" "$tdir" | tar -x -C "$w" --one-top-level=hidden
  for side in ref stub; do
    c=$([ $side = ref ] && echo "$ref" || echo "$base")
    git -C "$w/src" checkout -q -f "$c" && git -C "$w/src" clean -qfdx
    rm -rf "$w/src/$tdir"; mkdir -p "$(dirname "$w/src/$tdir")"; cp -r "$w/hidden/$tdir" "$w/src/$tdir"
    ( cd "$w/src"
      rm -rf .venv; uv venv -q -p "$py" .venv
      for r in $(jq -r '.requirements[]' <<<"$j"); do uv pip install -q -p .venv -r "$r"; done
      pp=$(jq -r '.pip_packages | join(" ")' <<<"$j"); [ -n "$pp" ] && uv pip install -q -p .venv $pp
      uv pip install -q -p .venv $inst pytest pytest-json-report
      timeout 1800 .venv/bin/python -m pytest "$tdir" -q -p no:cacheprovider --json-report --json-report-file="$out/$t.$side.json" >"$out/$t.$side.log" 2>&1 )
    echo "$t $side rc=$?"
  done
  [ -s "$out/$t.stub.json" ] || echo '{"summary":{"passed":0}}' > "$out/$t.stub.json"   # stubs that fail to import
  jq -r --arg t "$t" --slurpfile s "$out/$t.stub.json" \
    '[$t, (.summary.passed//0), (.summary.failed//0), (.summary.error//0), ($s[0].summary.passed//0), (.summary.collected//0)] | @tsv' \
    "$out/$t.ref.json" >> "$out/refcount.tsv"
  jq -r '.tests[] | select(.outcome=="passed") | .nodeid' "$out/$t.ref.json" | sort > "$out/$t.ref-passing.txt"
done
cat "$out/refcount.tsv"; echo REFCOUNT DONE
