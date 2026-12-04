#!/usr/bin/env python3
"""Validity of a B session (pre-reg section 10). Any failed check makes the session VOID.

    python3 validity_b.py <session-dir> <pinned bench:t4 image id> [--mock]

Reads only the harvest: image.id, run/result.json, run/relay-log.jsonl (ids, states, counts; never
the note), run/proxy-totals.json, run/display.mp4 and the transcripts. Prints and writes
<session-dir>/validity.json. Uses analysis/usage.py (next to this file in the scoring container).
"""
import json
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import usage  # noqa: E402

S, PIN = sys.argv[1], sys.argv[2]
MOCK = "--mock" in sys.argv
P = os.path.join(S, ".claude", "projects")
checks = {}


def check(k, ok, detail=None):
    checks[k] = {"ok": bool(ok), "detail": detail}


def load(path, default=None):
    try:
        return json.load(open(path, encoding="utf-8"))
    except Exception:
        return default


# 1. the installed binary is the pinned build: the container's image id is the pinned bench:t4
img = (open(os.path.join(S, "image.id")).read().strip() if os.path.exists(os.path.join(S, "image.id")) else "")
check("1_binary_pinned", img and img == PIN, {"image": img[:19], "pin": PIN[:19]})

sessions = {}
for d, _s, fs in os.walk(P):
    for f in fs:
        if f.endswith(".jsonl"):
            sessions[f[:-6]] = os.path.join(d, f)

# 2. relay-log ids are transcript session ids; 3. each relayed new session carries the handoff marker
rows = []
try:
    rows = [json.loads(l) for l in open(os.path.join(S, "run", "relay-log.jsonl"), encoding="utf-8") if l.strip()]
except FileNotFoundError:
    pass
ids = {r.get(k) for r in rows for k in ("sessionId", "oldSessionId") if isinstance(r.get(k), str)}
missing = sorted(i for i in ids if i not in sessions)
check("2_relay_ids_in_transcripts", not missing, {"relay_rows": len(rows), "ids": len(ids), "missing": len(missing)})
claimed = [r["sessionId"] for r in rows if r.get("event") == "claimed" and isinstance(r.get("sessionId"), str)]
MARK = re.compile(r"\[termpolis-handoff-end [0-9a-f]{16}\]")
no_mark = [c for c in claimed if c not in sessions or not MARK.search(open(sessions[c], encoding="utf-8", errors="replace").read())]
check("3_handoff_marker", not no_mark, {"relayed_sessions": len(claimed), "without_marker": len(no_mark)})

# 4. proxy-totals cover >= 95% of the transcript requests
reqs, _st = usage.read_transcripts(P)
pt = load(os.path.join(S, "run", "proxy-totals.json"), {}) or {}
n_proxy = int(pt.get("requests") or 0)
cover = n_proxy / len(reqs) if reqs else 0.0
check("4_proxy_coverage", reqs and cover >= 0.95, {"proxy_requests": n_proxy, "transcript_requests": len(reqs), "cover": round(cover, 4)})

# 5. the pane video exists and covers the session (within 120 s)
res = load(os.path.join(S, "run", "result.json"), {}) or {}
vid = os.path.join(S, "run", "display.mp4")
dur = None
if os.path.exists(vid):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", vid],
                       capture_output=True, text=True)
    try:
        dur = float(r.stdout.strip())
    except ValueError:
        dur = None
el = float(res.get("elapsed_sec") or 0)
check("5_video_covers", dur is not None and dur >= el - 120, {"video_sec": dur, "session_sec": el})

out = {"valid": all(c["ok"] for c in checks.values()), "mock": MOCK, "checks": checks}
json.dump(out, open(os.path.join(S, "validity.json"), "w"), indent=1)
print(json.dumps(out))
