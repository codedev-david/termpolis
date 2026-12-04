#!/usr/bin/env python3
"""Account gate (pre-reg section 9): read Claude Code's /usage in this container and print JSON.

    docker exec -i -u bench <c> python3 - [--mock] < gate.py

Starts Claude Code in a scratch tmux session in /home/bench/gate (trusted in ~/.claude.json,
which the next wipe resets), types /usage, captures the screen and quits with Ctrl+C x3. /usage
makes no model request. Fails closed: anything it cannot read is "ok": false.
Limits: 5-hour (Current session) <= 20%, weekly (Current week, all models) <= 60%.
"""
import json
import os
import re
import subprocess
import sys
import time

H = "/home/bench"
G = f"{H}/gate"
os.makedirs(G, exist_ok=True)
cj = f"{H}/.claude.json"
try:
    d = json.load(open(cj))
except Exception:
    d = {}
d.setdefault("projects", {}).setdefault(G, {})["hasTrustDialogAccepted"] = True
json.dump(d, open(cj + ".new", "w"), indent=2)
os.replace(cj + ".new", cj)


def tm(*a):
    return subprocess.run(["tmux", "-L", "gate", *a], capture_output=True, text=True, timeout=30)


ansi = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
path = (f"{G}/mockbin:" if "--mock" in sys.argv else "") + os.environ.get("PATH", "")
tm("kill-server")
tm("new-session", "-d", "-s", "g", "-x", "160", "-y", "50", "-c", G, f"env PATH={path} DISABLE_AUTOUPDATER=1 claude")
out = {"ok": False, "five_hour_pct": None, "weekly_pct": None, "read_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
try:
    prev, same, end = None, 0, time.time() + 90
    while time.time() < end:
        s = tm("capture-pane", "-p", "-t", "g").stdout.strip()
        same = same + 1 if s == prev and s else 0
        prev = s
        if same >= 4:
            break
        time.sleep(1)
    tm("send-keys", "-t", "g", "-l", "/usage")
    time.sleep(0.5)
    tm("send-keys", "-t", "g", "Enter")
    screen = ""
    for _ in range(30):
        time.sleep(1)
        screen = ansi.sub("", tm("capture-pane", "-p", "-J", "-S", "-200", "-t", "g").stdout)
        if re.search(r"Current week", screen) and re.search(r"Current session", screen):
            time.sleep(2)
            screen = ansi.sub("", tm("capture-pane", "-p", "-J", "-S", "-200", "-t", "g").stdout)
            break

    def pct_after(label):
        m = re.search(re.escape(label) + r".*?(\d{1,3})\s*%\s*used", screen, re.S | re.I)
        return int(m.group(1)) if m else None

    out["five_hour_pct"] = pct_after("Current session")
    out["weekly_pct"] = pct_after("Current week (all models)")
    if out["weekly_pct"] is None:
        out["weekly_pct"] = pct_after("Current week")
    if re.search(r"/login|not logged in|invalid api key", screen, re.I):
        out["login_problem"] = True
    out["ok"] = (out["five_hour_pct"] is not None and out["weekly_pct"] is not None
                 and out["five_hour_pct"] <= 20 and out["weekly_pct"] <= 60 and not out.get("login_problem"))
finally:
    tm("send-keys", "-t", "g", "Escape")
    for _ in range(3):
        time.sleep(1)
        tm("send-keys", "-t", "g", "C-c")
    time.sleep(1)
    tm("kill-server")
print(json.dumps(out))
