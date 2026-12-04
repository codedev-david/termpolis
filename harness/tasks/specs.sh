#!/usr/bin/env bash
# specs.sh <out-dir> [task ...]   No model calls. Freezes each task's SPEC.txt: spec.pdf.bz2 from the
# BASE commit, decompressed and converted to text with pypdf (pinned), written to <out>/<task>.SPEC.txt.
# prepare_task copies the frozen file into the work tree; its sha256 is in the pre-registration.
set -euo pipefail
here="$(dirname "$(readlink -f "$0")")"; out="${1:?out dir}"; shift; mkdir -p "$out"; tasks=("$@")
[ ${#tasks[@]} -gt 0 ] || mapfile -t tasks < <(jq -r '.tasks[].id' "$here/tasks.json")
for t in "${tasks[@]}"; do
  repo=$(jq -r --arg t "$t" '.tasks[]|select(.id==$t).repo' "$here/tasks.json")
  base=$(jq -r --arg t "$t" '.tasks[]|select(.id==$t).base' "$here/tasks.json")
  timeout 120 curl -fsSL "${repo/github.com/raw.githubusercontent.com}/$base/spec.pdf.bz2" -o "$out/$t.spec.pdf.bz2"   # decompressed by Python: the image has no bzip2
  uv run -q --no-project -p 3.12 --with pypdf==5.1.0 python -c '
import bz2, sys, pypdf
open(sys.argv[1][:-4], "wb").write(bz2.decompress(open(sys.argv[1], "rb").read()))
r = pypdf.PdfReader(sys.argv[1][:-4])
open(sys.argv[2], "w", encoding="utf-8").write("\n\n".join((p.extract_text() or "") for p in r.pages))
print(sys.argv[2], len(r.pages), "pages")' "$out/$t.spec.pdf.bz2" "$out/$t.SPEC.txt"
done
cd "$out" && sha256sum *.spec.pdf *.SPEC.txt && wc -c *.SPEC.txt && echo SPECS DONE
