#!/usr/bin/env python3
"""Bench mock of Claude Code, for harness tests ONLY (label: harness-test). No model calls.

Interactive like the real CLI as far as the drivers can see: prints an input box, reads one prompt
per line, and for each prompt writes a transcript the way Claude Code does (~/.claude/projects/
<cwd slug>/<session>.jsonl, assistant rows with requestId and usage incl. the 5m/1h split), posts
matching OTLP/HTTP JSON api_request events when CLAUDE_CODE_ENABLE_TELEMETRY=1 (plus one
OTEL-only event every 3rd turn, like a compaction call), and runs the profile's Stop and
SessionStart hooks from ~/.claude/settings.json with the documented stdin JSON.

Knobs (env): MOCK_TURN_SEC (3), MOCK_SCALE (1.0, token multiplier), MOCK_LIMIT_AT_TURN (n: show a
usage-limit message instead of answering turn n), MOCK_WEEK_PCT / MOCK_5H_PCT (what /usage shows),
MOCK_DIALOG=trust (show the folder-trust dialog first), MOCK_HANG_AT_TURN (n: never end turn n),
MOCK_WRITE_FROM=<dir> (on the first turn copy <dir>/* into the cwd: lets a test plant a src tree),
MOCK_DIALOG=unknown (show a dialog the harness does not know, then ignore all input),
MOCK_EXIT_AT_TURN (n: exit with no answer on turn n), MOCK_RELAY_PREPARED=1 (with MOCK_EXIT_AT_TURN:
first log a relay "prepared" event to ~/.config/termpolis/relay-log.jsonl, a relay that never came
back), MOCK_ERROR_AT_TURN=n:text (turn n gets a <synthetic> error row with that text, then Stop).
"""
import datetime
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
import uuid

args = sys.argv[1:]
if "--version" in args:
    print("2.1.336 (Claude Code) [bench mock]")
    sys.exit(0)
env = os.environ.get
home = os.path.expanduser("~")
cwd = os.getcwd()
sid = str(uuid.uuid4())
slug = "".join(c if c.isalnum() else "-" for c in cwd)
proj = os.path.join(home, ".claude", "projects", slug)
os.makedirs(proj, exist_ok=True)
tpath = os.path.join(proj, sid + ".jsonl")
model = args[args.index("--model") + 1] if "--model" in args else "claude-opus-5-5"
scale = float(env("MOCK_SCALE", "1"))
turn_sec = float(env("MOCK_TURN_SEC", "3"))
ctx = 20000


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def write(row):
    with open(tpath, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(row) + "\n")


def hooks(event, extra=None):
    try:
        st = json.load(open(os.path.join(home, ".claude", "settings.json"), encoding="utf-8"))
    except Exception:
        return
    payload = json.dumps({"session_id": sid, "transcript_path": tpath, "cwd": cwd, "hook_event_name": event, **(extra or {})})
    for grp in (st.get("hooks") or {}).get(event, []) or []:
        for h in grp.get("hooks", []) or []:
            if h.get("type") == "command":
                try:
                    subprocess.run(h["command"], shell=True, input=payload, capture_output=True, text=True, timeout=60)
                except Exception:
                    pass


def otel(rid, u):
    if env("CLAUDE_CODE_ENABLE_TELEMETRY") != "1" or not env("OTEL_EXPORTER_OTLP_ENDPOINT"):
        return
    attrs = {"event.name": "api_request", "request_id": rid, "model": model,
             "input_tokens": u["input_tokens"], "cache_read_tokens": u["cache_read_input_tokens"],
             "cache_creation_tokens": u["cache_creation_input_tokens"],
             "cache_creation_5m_tokens": u["cache_creation"]["ephemeral_5m_input_tokens"],
             "cache_creation_1h_tokens": u["cache_creation"]["ephemeral_1h_input_tokens"],
             "output_tokens": u["output_tokens"], "event.timestamp": now_iso()}
    body = {"resourceLogs": [{"resource": {"attributes": [{"key": "service.name", "value": {"stringValue": "claude-code"}}]},
            "scopeLogs": [{"logRecords": [{"timeUnixNano": str(time.time_ns()), "body": {"stringValue": "claude_code.api_request"},
                                           "attributes": [{"key": k, "value": {"stringValue": str(v)}} for k, v in attrs.items()]}]}]}]}
    try:
        req = urllib.request.Request(env("OTEL_EXPORTER_OTLP_ENDPOINT").rstrip("/") + "/v1/logs",
                                     data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
        urllib.request.urlopen(req, timeout=5).read()
    except Exception as e:
        print(f"[mock] otel post failed: {e}", flush=True)


def usage_block(read, w1h, w5m, out):
    return {"input_tokens": 6, "cache_read_input_tokens": read, "cache_creation_input_tokens": w1h + w5m,
            "cache_creation": {"ephemeral_5m_input_tokens": w5m, "ephemeral_1h_input_tokens": w1h},
            "output_tokens": out, "service_tier": "standard"}


HISTORY = []


def api_call(turn, step):
    """Arm D mock: POST a Messages body shaped like Claude Code's (system and message cache_control
    breakpoints, a growing history) to $ANTHROPIC_BASE_URL and read the SSE answer to the end."""
    HISTORY.append({"role": "user", "content": [{"type": "text", "text": f"mock turn {turn} step {step}"}]})
    msgs = [dict(m) for m in HISTORY]
    last = dict(msgs[-1])
    last["content"] = [dict(last["content"][0], cache_control={"type": "ephemeral", "ttl": "1h"})]
    msgs[-1] = last
    body = {"model": model, "max_tokens": 64, "stream": True,
            "system": [{"type": "text", "text": "mock system prompt"},
                       {"type": "text", "text": "mock system tail", "cache_control": {"type": "ephemeral", "ttl": "1h"}}],
            "tools": [{"name": "Bash", "description": "mock", "input_schema": {"type": "object"}}],
            "messages": msgs}
    req = urllib.request.Request(env("ANTHROPIC_BASE_URL").rstrip("/") + "/v1/messages?beta=true",
                                 data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "x-api-key": "mock-not-a-key"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            r.read()
    except Exception as e:
        print(f"[mock] api call failed: {type(e).__name__}", flush=True)
    HISTORY.append({"role": "assistant", "content": [{"type": "text", "text": f"mock answer {turn}.{step}"}]})


def box():
    print("\n╭────────────────────────────────────────╮\n│ >                                      │\n╰────────────────────────────────────────╯", flush=True)


print(f"Claude Code (bench mock) model={model} session={sid}", flush=True)
if env("MOCK_DIALOG") == "unknown":
    print("Choose the text style that looks best with your terminal\n❯ 1. Dark mode\n  2. Light mode", flush=True)
    while True:
        sys.stdin.readline() or time.sleep(0.5)
if env("MOCK_DIALOG") == "trust":
    print("Do you trust the files in this folder?\n❯ 1. Yes, proceed\n  2. No, exit", flush=True)
    sys.stdin.readline()
hooks("SessionStart", {"source": "startup"})
box()
turn = 0
try:
    while True:
        line = sys.stdin.readline()
        if not line:
            time.sleep(0.2)
            continue
        text = line.strip()
        if not text:
            continue
        if text == "/usage":
            print(f"\n Current session\n ██▌        {env('MOCK_5H_PCT', '5')}% used\n Resets 3am (America/New_York)\n\n"
                  f" Current week (all models)\n █████      {env('MOCK_WEEK_PCT', '30')}% used\n Resets Dec 9, 11pm (America/New_York)\n", flush=True)
            box()
            continue
        turn += 1
        write({"type": "user", "sessionId": sid, "cwd": cwd, "timestamp": now_iso(), "message": {"role": "user", "content": text}})
        if env("MOCK_LIMIT_AT_TURN") and int(env("MOCK_LIMIT_AT_TURN")) == turn:
            write({"type": "assistant", "sessionId": sid, "timestamp": now_iso(), "isApiErrorMessage": True,
                   "message": {"model": "<synthetic>", "role": "assistant", "content": [{"type": "text", "text": "Claude usage limit reached. Your limit will reset at 5am."}],
                               "usage": usage_block(0, 0, 0, 0)}})
            print("● Claude usage limit reached. Your limit will reset at 5am (America/New_York).", flush=True)
            box()
            continue
        exit_now = bool(env("MOCK_EXIT_AT_TURN")) and int(env("MOCK_EXIT_AT_TURN")) == turn
        if env("MOCK_ERROR_AT_TURN") and int(env("MOCK_ERROR_AT_TURN").split(":", 1)[0]) == turn:
            etext = env("MOCK_ERROR_AT_TURN").split(":", 1)[1]
            write({"type": "assistant", "sessionId": sid, "timestamp": now_iso(), "isApiErrorMessage": True,
                   "message": {"model": "<synthetic>", "role": "assistant", "content": [{"type": "text", "text": etext}],
                               "usage": usage_block(0, 0, 0, 0)}})
            print(f"● {etext}", flush=True)
            if not exit_now:  # an error row and then an exit on the same turn: infrastructure evidence
                hooks("Stop", {"stop_hook_active": False})
                box()
                continue
        if exit_now:
            if env("MOCK_RELAY_PREPARED"):
                d = os.path.expanduser("~/.config/termpolis")
                os.makedirs(d, exist_ok=True)
                with open(os.path.join(d, "relay-log.jsonl"), "a") as fh:
                    fh.write(json.dumps({"event": "prepared", "terminalId": "t1", "oldSessionId": sid, "context": 0, "calls": turn}) + "\n")
            print("[mock] exiting mid-turn", flush=True)
            sys.exit(0)
        if env("MOCK_WRITE_FROM") and turn == 1:
            shutil.copytree(env("MOCK_WRITE_FROM"), cwd, dirs_exist_ok=True)
        if env("MOCK_HANG_AT_TURN") and int(env("MOCK_HANG_AT_TURN")) == turn:
            print("✻ Thinking… (mock hang)", flush=True)
            while True:
                time.sleep(60)
        for step in range(2):                      # a tool loop: two requests per turn
            time.sleep(turn_sec / 2)
            w1h, w5m, out = int(7000 * scale), int(300 * scale), int(1200 * scale)
            u = usage_block(ctx, w1h, w5m, out)
            rid = "req_" + uuid.uuid4().hex[:24]
            msg = {"id": "msg_" + uuid.uuid4().hex[:24], "model": model, "role": "assistant",
                   "content": [{"type": "text", "text": f"mock step {step} of turn {turn}"}], "usage": u}
            write({"type": "assistant", "sessionId": sid, "requestId": rid, "timestamp": now_iso(), "message": msg})
            otel(rid, u)
            if env("ANTHROPIC_BASE_URL"):              # arm D: the request goes through fwd.py
                api_call(turn, step)
            ctx += w1h + w5m
        if turn % 3 == 0:                          # a request the transcript never shows
            otel("req_" + uuid.uuid4().hex[:24], usage_block(ctx, 0, int(2000 * scale), int(800 * scale)))
        print(f"● mock answer to turn {turn}", flush=True)
        hooks("Stop", {"stop_hook_active": False})
        box()
except KeyboardInterrupt:
    print("\n[mock] interrupted, bye", flush=True)
    sys.exit(0)
