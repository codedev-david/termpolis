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

# ---------------------------------------------------------------------------------------------------------------------
# The on-page AI ("Include on-page AI" in the Lumopolis export, package EXPORT-BRAIN): the small SmolLM2 language model an
# exported page carries so it can word its own answers with no network. It is saved at package time, like the models
# above, and the export reads it from the installed resources: nothing is downloaded at run time. It lands in
# resources/models/page-ai/ under the file name src/shared/world/ask/pageAiModel.ts (PAGE_AI_MODEL.file) expects.
#   - SmolLM2-135M-Instruct, GGUF q8_0, Hugging Face (US/EU origin), Apache-2.0.
# PIN: PAGE_AI_REV and PAGE_AI_SHA256 are the hub commit and the SHA-256 of the file, taken from the first CI run
# (2026-12-18, 144,811,360 bytes; Hugging Face's own GGUF repository is not on the hub, so the weights are bartowski's
# GGUF conversion of the same Apache-2.0 model). A changed or truncated file fails the build. Leave them empty only to
# re-pin: the build then prints the new values as a CI warning.
PAGE_AI_REPO="bartowski/SmolLM2-135M-Instruct-GGUF"
# Tried in this order when PAGE_AI_REPO is not on the hub (US or EU publishers only); the one that works is printed so
# it can be set as PAGE_AI_REPO. If none has the file, the build lists every GGUF repository the hub knows for the model.
PAGE_AI_ALT_REPOS="HuggingFaceTB/SmolLM2-135M-Instruct-GGUF ggml-org/SmolLM2-135M-Instruct-GGUF unsloth/SmolLM2-135M-Instruct-GGUF lmstudio-community/SmolLM2-135M-Instruct-GGUF"
PAGE_AI_REV="09816acd5d99df7be770d85ea30822623dab342c"
PAGE_AI_SHA256="5a1395716f7913741cc51d98581b9b1228d80987a9f7d3664106742eb06bba83"
PAGE_AI_FILE="smollm2-135m-instruct-q8_0.gguf"
PAGE_AI_DIR="resources/models/page-ai"
mkdir -p "$PAGE_AI_DIR"
echo "Downloading the on-page AI model into $PAGE_AI_DIR ..."
"$VPY" - "$PAGE_AI_REPO" "$PAGE_AI_REV" "$PAGE_AI_SHA256" "$PAGE_AI_FILE" "$PAGE_AI_DIR" "$PAGE_AI_ALT_REPOS" <<'PY'
import hashlib, os, re, shutil, sys
from huggingface_hub import HfApi

repo, rev, want_sha, name, out, alts = sys.argv[1:]
api = HfApi()
# The file is found by its quantisation, whatever the repository calls it, so a rename upstream does not break the build.
def pick_file(files):
    return [f for f in files if re.search(r"q8_0\.gguf$", f, re.I) and "135m" in f.lower() and "instruct" in f.lower()]

info = None
pick = []
for cand in [repo] + alts.split():
    try:
        got_info = api.model_info(cand, revision=(rev or None) if cand == repo else None)
    except Exception as e:
        print(f"  {cand}: not usable ({type(e).__name__})")
        continue
    files = sorted(s.rfilename for s in got_info.siblings)
    print(f"  {cand} at {got_info.sha}: {', '.join(files)}")
    found = pick_file(files)
    if len(found) == 1:
        info, pick, repo = got_info, found, cand
        break
if info is None:
    try:
        seen = [m.id for m in api.list_models(search="SmolLM2-135M-Instruct", limit=50)]
    except Exception as e:
        seen = [f"(search failed: {type(e).__name__})"]
    print("::error::no repository has the SmolLM2-135M-Instruct q8_0 GGUF; the hub lists: " + ", ".join(seen))
    raise SystemExit(1)
if repo != sys.argv[1]:
    print(f"::warning::on-page AI weights came from {repo}, not {sys.argv[1]}: set PAGE_AI_REPO={repo} (and PAGE_AI_MODEL.repo)")
from huggingface_hub import hf_hub_download
got = hf_hub_download(repo_id=repo, filename=pick[0], revision=info.sha, local_dir=out)
dest = os.path.join(out, name)
if os.path.abspath(got) != os.path.abspath(dest):
    shutil.move(got, dest)
shutil.rmtree(os.path.join(out, ".cache"), ignore_errors=True)
h = hashlib.sha256()
with open(dest, "rb") as f:
    for chunk in iter(lambda: f.read(1 << 20), b""):
        h.update(chunk)
sha = h.hexdigest()
size = os.path.getsize(dest)
print(f"  {name} ({size:,} bytes) sha256 {sha} revision {info.sha}")
if size < 50_000_000:
    raise SystemExit(f"{name} is only {size} bytes: the download failed")
with open(dest, "rb") as f:
    if f.read(4) != b"GGUF":
        raise SystemExit(f"{name} is not a GGUF file")
if rev and info.sha != rev:
    raise SystemExit(f"revision differs: {info.sha}")
if want_sha:
    if sha != want_sha:
        raise SystemExit(f"{name} hash differs: {sha}")
else:
    print(f"::warning::on-page AI weights are not pinned yet: set PAGE_AI_REV={info.sha} and PAGE_AI_SHA256={sha} in scripts/download-embedding-model.sh")
PY

cat > "$PAGE_AI_DIR/CREDITS.txt" <<'EOF'
Termpolis on-page AI: credits

Model: SmolLM2-135M-Instruct by Hugging Face (https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct),
Apache-2.0 licence (https://www.apache.org/licenses/LICENSE-2.0), in GGUF form
(https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF, a GGUF conversion by bartowski of the same Apache-2.0 model).
Runtime: wllama by Xuan Son Nguyen (https://github.com/ngxson/wllama), MIT licence, a WebAssembly build of
llama.cpp by Georgi Gerganov and contributors (https://github.com/ggml-org/llama.cpp), MIT licence.
The model is saved when Lumopolis is packaged and is only ever put into an exported page when you choose
"Include on-page AI". Nothing is downloaded when you use it.
EOF
echo "Done. On-page AI:"
ls -la "$PAGE_AI_DIR"
