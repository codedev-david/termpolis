#!/usr/bin/env bash
# Download the small language model that answers questions about a world on this computer (package BRAIN) into
# resources/models/brain/<dir>/, so electron-builder ships it INSIDE the installer (package.json "build.extraResources") and
# nothing is fetched at run time. Which file it is lives in ONE place, scripts/brain-model.json (a one-line swap:
# repo, revision, file, sha256, size window, licence, credit line); src/shared/brain/config.ts mirrors it and a test
# keeps the two equal.
#
# Fail-closed, like the voice: the file is checked against the pinned sha256, so a changed or truncated download fails
# the build instead of shipping. If the sha256 or the revision is still empty the script REFUSES to run, unless
#   BRAIN_PIN_MODE=1 bash scripts/download-brain-model.sh
# is used (the "Fetch models" workflow does): it downloads the newest revision, prints the revision and sha256 to put
# into scripts/brain-model.json, and leaves the file in place for the eval harness. Release builds never use pin mode.
set -euo pipefail

CONFIG="scripts/brain-model.json"
PIN_MODE="${BRAIN_PIN_MODE:-0}"

PY="$(command -v python3 || command -v python || true)"
if [ -z "$PY" ]; then
  echo "ERROR: python3 not found; required to fetch the model with the Hugging Face client." >&2
  exit 1
fi

# A venv, as download-embedding-model.sh does: the macOS runner's Python is Homebrew-managed (PEP 668).
VENV="$(mktemp -d)/hfvenv"
"$PY" -m venv "$VENV"
if [ -x "$VENV/bin/python" ]; then
  VPY="$VENV/bin/python"
else
  VPY="$VENV/Scripts/python.exe"
fi
"$VPY" -m pip install --quiet --disable-pip-version-check --upgrade "huggingface_hub[hf_xet]"

"$VPY" - "$CONFIG" "$PIN_MODE" <<'PY'
import hashlib, json, os, shutil, sys

cfg_path, pin_mode = sys.argv[1], sys.argv[2] == "1"
with open(cfg_path, encoding="utf-8") as fh:
    cfg = json.load(fh)

repo, rev, want = cfg["repo"], cfg["revision"], cfg["sha256"]
out = os.path.join("resources", "models", "brain", cfg["dir"])
unpinned = not rev or not want
if unpinned and not pin_mode:
    raise SystemExit(
        f"ERROR: {cfg_path} has no pinned revision and sha256 for {repo}. Run the 'Fetch models' workflow (it uses "
        "BRAIN_PIN_MODE=1), put the printed revision and sha256 into the file, and commit it. A release never "
        "ships an unchecked model."
    )

from huggingface_hub import HfApi, hf_hub_download

if not rev:
    rev = HfApi().model_info(repo).sha
    print(f"  newest revision of {repo}: {rev}")

os.makedirs(out, exist_ok=True)
print(f"Downloading {repo} {cfg['file']} at {rev} into {out} ...")
path = hf_hub_download(repo_id=repo, filename=cfg["file"], revision=rev, local_dir=out)
# hf_hub_download leaves a .cache metadata dir; resources/** is bundled wholesale, so do not ship it.
shutil.rmtree(os.path.join(out, ".cache"), ignore_errors=True)

size = os.path.getsize(path)
if size < cfg["minBytes"] or size > cfg["maxBytes"]:
    raise SystemExit(f"ERROR: {path} is {size:,} bytes, outside {cfg['minBytes']:,}..{cfg['maxBytes']:,} (download failed?)")
with open(path, "rb") as fh:
    if fh.read(4) != b"GGUF":
        raise SystemExit(f"ERROR: {path} is not a GGUF file")

digest = hashlib.sha256()
with open(path, "rb") as fh:
    for chunk in iter(lambda: fh.read(1 << 20), b""):
        digest.update(chunk)
got = digest.hexdigest()
print(f"  {cfg['file']} ({size:,} bytes) sha256 {got}")

if unpinned:
    print("PIN MODE: put these into scripts/brain-model.json:")
    print(f'  "revision": "{rev}",')
    print(f'  "sha256": "{got}",')
    print(f'  "bytes": {size},')
elif got != want:
    raise SystemExit(f"ERROR: sha256 differs from the pinned one.\n  pinned {want}\n  got    {got}")

# The licence text and the credit line travel with the weights, like the voice's CREDITS.txt.
with open(os.path.join(out, "CREDITS.txt"), "w", encoding="utf-8") as fh:
    fh.write(cfg["credit"] + "\n\nModel licence: " + cfg["license"] + "\nSource: https://huggingface.co/" + repo + "\n")
print("Done.")
PY
