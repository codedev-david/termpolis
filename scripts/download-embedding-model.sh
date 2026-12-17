#!/usr/bin/env bash
# Download the local memory models into resources/models/ so electron-builder can
# bundle them for fully-offline semantic search in shipped builds:
#   - bge-small-en-v1.5 (q8 ONNX + tokenizer): the embedder (first-stage recall).
#     MIT-licensed (Xenova ONNX export of BAAI/bge-small-en-v1.5).
#   - ms-marco-MiniLM-L-6-v2 (q8 ONNX + tokenizer, ~23 MB): the cross-encoder that
#     re-ranks the top recall candidates (crossEncoderRerank.ts). Apache-2.0
#     (Xenova ONNX export of cross-encoder/ms-marco-MiniLM-L-6-v2).
#
# Run at CI build time (see .github/workflows/release.yml) — these files are NOT
# committed to the repo (same pattern as download-tools.sh). A network that blocks
# huggingface.co can fetch them with the "Fetch models" workflow instead.
#
# WHY NOT curl (changed 2026-07-13): HuggingFace moved this repo's LFS objects to
# Xet storage. `resolve/main/onnx/model_quantized.onnx` now 302s to a signed
# cas-bridge.xethub.hf.co CloudFront URL that answers 403 AccessDenied. This is
# NOT a curl quirk — Python urllib gets the same 403 and a browser User-Agent does
# not help. Anonymous Xet reads need the xet-auth token exchange that the response
# advertises in its `Link:` header. The plain-text files (tokenizer, config) are
# not LFS-backed and still fetch fine over curl, which is exactly why the breakage
# looked like a partial outage rather than a storage migration.
#
# It failed EVERY platform of the v1.25.11 release with `curl: (22) 403` — and the
# six-retry loop could not save it, because the error was never transient.
# huggingface_hub implements the Xet protocol, so let the supported client fetch
# rather than reimplementing a token dance in bash.
set -euo pipefail

# "<hub repo> <revision> <local dir>" per model; every model ships the same four files. Each revision is pinned to
# the hub commit downloaded on 2026-11-30, so the files are byte-identical on every run: CI caches the download under a
# hash of this script (test.yml's and e2e-soak.yml's model jobs) and asks Hugging Face only when the script changes.
# Moving a model on means a new revision here, which is a new cache key.
MODELS=(
  "Xenova/bge-small-en-v1.5 ea104dacec62c0de699686887e3f920caeb4f3e3 resources/models/bge-small-en-v1.5"
  "Xenova/ms-marco-MiniLM-L-6-v2 a09144355adeed5f58c8ed011d209bf8ee5a1fec resources/models/ms-marco-MiniLM-L-6-v2"
)
FILES=(tokenizer.json tokenizer_config.json config.json onnx/model_quantized.onnx)

# GitHub runners ship Python 3 on every platform; on Windows it is `python`, not `python3`.
PY="$(command -v python3 || command -v python || true)"
if [ -z "$PY" ]; then
  echo "ERROR: python3 not found — required to fetch Xet-backed model files." >&2
  exit 1
fi

# Install into a VENV, not the system interpreter. The macOS runner's Python is Homebrew-managed, so
# a bare `pip install` dies with PEP 668 `externally-managed-environment` — which is exactly how the
# first attempt at this fix failed macOS while Linux and Windows sailed through. A venv sidesteps the
# protection honestly (rather than forcing it with --break-system-packages) and behaves identically on
# all three runners. Note the interpreter lives in Scripts/ on Windows and bin/ everywhere else.
VENV="$(mktemp -d)/hfvenv"
"$PY" -m venv "$VENV"
if [ -x "$VENV/bin/python" ]; then
  VPY="$VENV/bin/python"
else
  VPY="$VENV/Scripts/python.exe"
fi

"$VPY" -m pip install --quiet --disable-pip-version-check --upgrade "huggingface_hub[hf_xet]"

for spec in "${MODELS[@]}"; do
  read -r REPO REV DIR <<<"$spec"
  mkdir -p "$DIR/onnx"
  echo "Downloading $REPO at $REV into $DIR ..."
  "$VPY" - "$REPO" "$REV" "$DIR" "${FILES[@]}" <<'PY'
import sys, os
from huggingface_hub import hf_hub_download

repo, rev, out, *files = sys.argv[1:]
for f in files:
    # local_dir preserves the repo-relative layout, so onnx/model_quantized.onnx
    # lands under <out>/onnx/ exactly where electron-builder expects it.
    p = hf_hub_download(repo_id=repo, filename=f, revision=rev, local_dir=out)
    print(f"  {f} ({os.path.getsize(p):,} bytes)")
PY

  # hf_hub_download leaves a .cache/huggingface metadata dir inside local_dir. It is only ~14 KB (no
  # blobs), but resources/** is bundled wholesale — so it would ship inside the app for no reason.
  rm -rf "$DIR/.cache"

  # Sanity: the ONNX file must be a real multi-MB model, not an HTML error page.
  # (Kept from the curl era — the check that catches a silently truncated download.)
  SIZE=$(wc -c < "$DIR/onnx/model_quantized.onnx")
  if [ "$SIZE" -lt 1000000 ]; then
    echo "ERROR: $DIR/onnx/model_quantized.onnx is only $SIZE bytes — download failed." >&2
    exit 1
  fi
  echo "Done. Bundled model:"
  ls -la "$DIR" "$DIR/onnx"
done

# ---------------------------------------------------------------------------------------------------------------------
# The natural voice ("Speak answers", package TALK): a Piper voice that runs on this computer, shipped INSIDE the
# installer so nothing is downloaded at run time (David 2026-12-17). It lands in resources/models/piper-libritts-high/,
# which package.json "build.extraResources" already ships, and src/main/voice/voiceFiles.ts reads from there.
#   - en-us-libritts-high.onnx + .onnx.json: rhasspy/piper voice release v0.0.2 (Piper: MIT; the LibriTTS recordings the
#     voice learned from: CC BY 4.0, which asks for the credit line CREDITS.txt, NOTICE and Settings carry).
#   - cmudict.dict + cmudict.LICENSE: the CMU Pronouncing Dictionary, at a pinned commit (BSD-style CMU licence). The app
#     turns words into sounds with it. espeak-ng (what Piper itself uses) is GPL-3.0, which Termpolis (Apache-2.0)
#     cannot ship, so it is not used.
# Every file is checked against a pinned SHA-256, so a changed or truncated download fails the build instead of shipping.
VOICE_DIR="resources/models/piper-libritts-high"
mkdir -p "$VOICE_DIR"
echo "Downloading the natural voice into $VOICE_DIR ..."
"$VPY" - "$VOICE_DIR" <<'PY'
import hashlib, io, os, sys, tarfile, time, urllib.request

out = sys.argv[1]
PIPER = "https://github.com/rhasspy/piper/releases/download/v0.0.2/voice-en-us-libritts-high.tar.gz"
PIPER_SHA = "328e3e9cb573a43a6c5e1aeca386e971232bdb1418a74d4674cf726c973a0ea8"
CMU = "https://raw.githubusercontent.com/cmusphinx/cmudict/74790861f652b15e4ac49015a90074ad62a27690/"
FILES = {  # name inside the voice archive -> sha256 of the extracted file
    "en-us-libritts-high.onnx": "9127a559e11603f10b366d1a20ac7426826081dbc521de4c2420c57728d73f0f",
    "en-us-libritts-high.onnx.json": "91e9f6f51ad1dc3e7ee57bbdfaaa549c0cb9e88a1c3aeed224e4469ddd745add",
}
CMU_FILES = {
    "cmudict.dict": ("cmudict.dict", "81917843c7f44ce2b094ac63873c2c7a4cf802040792c455ba3ca406891c3d22"),
    "LICENSE": ("cmudict.LICENSE", "bd4ce8e44170a5f9f481310ca85c51de3c4f851a65e679b40e603b143bd3542a"),
}

def fetch(url):
    for attempt in range(1, 7):
        try:
            with urllib.request.urlopen(url, timeout=120) as r:
                return r.read()
        except Exception as e:  # network blips and GitHub 5xx are retried; a wrong hash below is not
            print(f"  attempt {attempt} failed: {e}")
            time.sleep(5 * attempt)
    raise SystemExit(f"could not download {url}")

def sha(b):
    return hashlib.sha256(b).hexdigest()

blob = fetch(PIPER)
if sha(blob) != PIPER_SHA:
    raise SystemExit(f"voice archive hash differs: {sha(blob)}")
with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as tar:
    for member in tar.getmembers():
        base = os.path.basename(member.name)
        if base == "MODEL_CARD":
            open(os.path.join(out, "MODEL_CARD"), "wb").write(tar.extractfile(member).read())
        if base in FILES:
            data = tar.extractfile(member).read()
            if sha(data) != FILES[base]:
                raise SystemExit(f"{base} hash differs: {sha(data)}")
            open(os.path.join(out, base), "wb").write(data)
            print(f"  {base} ({len(data):,} bytes)")
for src, (dest, want) in CMU_FILES.items():
    data = fetch(CMU + src)
    if sha(data) != want:
        raise SystemExit(f"{src} hash differs: {sha(data)}")
    open(os.path.join(out, dest), "wb").write(data)
    print(f"  {dest} ({len(data):,} bytes)")
for name in list(FILES) + [v[0] for v in CMU_FILES.values()]:
    if not os.path.getsize(os.path.join(out, name)):
        raise SystemExit(f"{name} is empty")
PY

cat > "$VOICE_DIR/CREDITS.txt" <<'EOF'
Termpolis natural voice: credits

Speech engine: Piper (https://github.com/rhasspy/piper), MIT licence, Copyright (c) Michael Hansen.
Voice: en_US LibriTTS-R "high" (piper-voices en-us-libritts-high). It was trained on the LibriTTS corpus
(https://www.openslr.org/60/, Google and contributors), licensed CC BY 4.0
(https://creativecommons.org/licenses/by/4.0/). The voice is used here under that licence; no endorsement is implied.
Runtime: ONNX Runtime (https://github.com/microsoft/onnxruntime), MIT licence, Copyright (c) Microsoft Corporation.
Pronunciations: the CMU Pronouncing Dictionary (https://github.com/cmusphinx/cmudict), Carnegie Mellon University.
Its licence text is in cmudict.LICENSE next to this file.
EOF
echo "Done. Natural voice:"
ls -la "$VOICE_DIR"
