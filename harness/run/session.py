#!/usr/bin/env python3
"""One bench session, run INSIDE the arm container as user bench (both arms, same loop).

    python3 session.py /home/bench/run/session.json

session.json (written by run-session.sh): {"arm": "A"|"B", "task": id, "turns": [text, ...],
"launch": "claude ...", "cap_usd": 40, "cap_sec": 10800, "quiet_sec": 20, "mock": bool}

Turn loop (pre-reg section 7): type turn i, wait for a new Stop line in run/turns.log, then for
quiet_sec with no growth in turns.log or any transcript (and, in B, the relay chip settled), then
type turn i+1. Every 60 s the live list-price cost is computed with analysis/usage.py over the
transcripts and the OTEL sink; past cap_usd or cap_sec the session is stopped (Ctrl+C x3) and
marked capped. A usage-limit message makes it void; a login prompt makes it login-lapsed (the
night stops). Writes run/result.json; the transport (tmux or Playwright) is the only arm difference.
"""
import json
import os
import re
import subprocess
import sys
import time

H = "/home/bench"
RUN = f"{H}/run"
TOOLS = f"{RUN}/tools"
TURNS_LOG = f"{RUN}/turns.log"
PROJECTS = f"{H}/.claude/projects"
OTEL = f"{RUN}/otel.jsonl"
sys.path.insert(0, TOOLS)
import usage  # noqa: E402  (analysis/usage.py, copied in by run-session.sh)

ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]|\x1b[=>78]")
LIMIT_RE = re.compile(r"usage limit reached|you've hit your (?:usage )?limit|you.ve reached your .*limit|out of extra usage", re.I)
LOGIN_RE = re.compile(r"please run /login|invalid api key|not logged in|log ?in again|session expired", re.I)
DLG_TRUST = re.compile(r"trust the files in this folder|do you trust", re.I)
DLG_BYPASS = re.compile(r"bypass permissions mode.*accept|yes, i accept", re.I | re.S)


def log(msg):
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    with open(f"{RUN}/session.log", "a", encoding="utf-8") as fh:
        fh.write(line + "\n")


def marks():
    try:
        return [l.split() for l in open(TURNS_LOG, encoding="utf-8").read().splitlines() if l.strip()]
    except FileNotFoundError:
        return []


def activity():
    """A number that grows whenever anything is written: turns.log plus every transcript."""
    n = os.path.getsize(TURNS_LOG) if os.path.exists(TURNS_LOG) else 0
    for d, _s, fs in os.walk(PROJECTS):
        for f in fs:
            if f.endswith(".jsonl"):
                try:
                    n += os.path.getsize(os.path.join(d, f))
                except OSError:
                    pass
    return n


def synthetic_texts():
    """Text of Claude Code's own error rows (model <synthetic> / isApiErrorMessage)."""
    out = []
    for d, _s, fs in os.walk(PROJECTS):
        for f in fs:
            if not f.endswith(".jsonl"):
                continue
            with open(os.path.join(d, f), encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    if '"<synthetic>"' not in line and "isApiErrorMessage" not in line:
                        continue
                    try:
                        row = json.loads(line)
                    except ValueError:
                        continue
                    for c in (row.get("message") or {}).get("content") or []:
                        if isinstance(c, dict) and c.get("type") == "text":
                            out.append(c.get("text", ""))
    return out


class Tmux:
    """Arm A: plain Claude Code in a tmux pane."""
    S = "bench"

    def tm(self, *a, check=False):
        return subprocess.run(["tmux", *a], capture_output=True, text=True, timeout=30, check=check)

    def start(self, line):
        self.tm("kill-server")
        self.tm("new-session", "-d", "-s", self.S, "-x", "220", "-y", "60", "-c", f"{H}/work", "bash --norc --noprofile", check=True)
        time.sleep(1)
        self.type(line)
        return {}

    def type(self, text):
        self.tm("send-keys", "-t", self.S, "-l", "--", text, check=True)
        time.sleep(0.5)
        self.tm("send-keys", "-t", self.S, "Enter", check=True)

    def key(self, k):
        self.tm("send-keys", "-t", self.S, {"Control+C": "C-c", "Enter": "Enter", "2": "2"}[k])

    def screen(self):
        return self.tm("capture-pane", "-p", "-t", self.S).stdout

    def phase(self):
        return None

    def stop(self):
        self.tm("kill-server")
        return {}


class Playwright:
    """Arm B: Claude Code in a Termpolis pane, through run/driver_b.mjs (JSON lines on stdio)."""

    def __init__(self, mock):
        env = dict(os.environ)
        if mock:
            env["BENCH_MOCK"] = "1"
        self.p = subprocess.Popen(["node", f"{TOOLS}/driver_b.mjs"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=open(f"{RUN}/driver_b.err", "a"), text=True, env=env, bufsize=1)

    def call(self, op, **kw):
        self.p.stdin.write(json.dumps({"op": op, **kw}) + "\n")
        self.p.stdin.flush()
        while True:
            line = self.p.stdout.readline()
            if not line:
                raise RuntimeError(f"driver_b ended during {op}")
            if line.startswith("{"):
                r = json.loads(line)
                if not r.get("ok"):
                    raise RuntimeError(f"driver_b {op}: {r.get('error')}")
                return r
            log(f"driver_b: {line.rstrip()}")

    def start(self, line):
        return self.call("start", launch=line)

    def type(self, text):
        self.call("type", text=text)

    def key(self, k):
        self.call("key", key=k)

    def screen(self):
        return self.call("screen").get("text", "")

    def phase(self):
        return self.call("phase").get("phase")

    def stop(self):
        try:
            return self.call("stop")
        finally:
            try:
                self.p.wait(timeout=60)
            except Exception:
                self.p.kill()


def main():
    cfg = json.load(open(sys.argv[1], encoding="utf-8"))
    arm = cfg["arm"].upper()
    cap_usd, cap_sec, quiet = float(cfg.get("cap_usd", 40)), float(cfg.get("cap_sec", 10800)), float(cfg.get("quiet_sec", 20))
    res = {"arm": arm, "task": cfg["task"], "mock": bool(cfg.get("mock")), "status": "error", "reason": "",
           "turns_planned": len(cfg["turns"]), "turns": [], "dialogs": [], "exits": 0}
    t0 = time.time()
    res["started"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t0))
    tr = Tmux() if arm == "A" else Playwright(cfg.get("mock"))
    last_cost = [0.0, 0.0]  # value, when

    def cost(force=False):
        if force or time.time() - last_cost[1] >= 60:
            try:
                last_cost[0] = usage.session_usage(PROJECTS, OTEL, arm)["cost_usd"]
            except Exception as e:  # never let a parse hiccup end a session
                log(f"cost check failed: {e}")
            last_cost[1] = time.time()
        return last_cost[0]

    def problems():
        """void / login / cap / dead, else None. The screen check looks at the bottom lines only."""
        tail = "\n".join([l for l in ANSI.sub("", tr.screen()).splitlines() if l.strip()][-15:])
        syn = "\n".join(synthetic_texts())
        if LIMIT_RE.search(syn) or LIMIT_RE.search(tail):
            return "void-limit", "usage limit message"
        if LOGIN_RE.search(syn) or LOGIN_RE.search(tail):
            return "login-lapsed", "login prompt"
        if time.time() - t0 > cap_sec:
            return "capped", f"time cap {cap_sec:.0f} s"
        c = cost()
        if c > cap_usd:
            return "capped", f"cost cap ${c:.2f} > ${cap_usd:.0f}"
        exits = sum(1 for m in marks() if len(m) > 1 and m[1] == "BENCH-EXIT")
        if exits > res["exits"]:
            res["exits"] = exits
            res.setdefault("exit_seen_at", time.time())
            res["exit_activity"] = activity()
        if "exit_seen_at" in res:  # B's relay restarts Claude in the pane: dead only if nothing follows
            if activity() != res["exit_activity"]:
                res.pop("exit_seen_at")
            elif time.time() - res["exit_seen_at"] > 90:
                return "error", "claude exited and nothing followed in 90 s"
        return None

    def answer_dialogs():
        scr = ANSI.sub("", tr.screen())
        if DLG_BYPASS.search(scr):
            res["dialogs"].append("bypass-accept")
            tr.key("2")
            return True
        if DLG_TRUST.search(scr):
            res["dialogs"].append("trust")
            tr.key("Enter")
            return True
        return False

    try:
        info = tr.start(cfg["launch"])
        res["driver"] = {k: v for k, v in (info or {}).items() if k != "ok"}
        # Ready: the screen has been non-empty and unchanged for 5 s (no hook is needed for this).
        end, prev, same_since = time.time() + 180, None, time.time()
        while time.time() < end:
            if answer_dialogs():
                same_since = time.time()
                time.sleep(2)
                continue
            s = ANSI.sub("", tr.screen()).strip()
            if s != prev:
                prev, same_since = s, time.time()
            elif s and time.time() - same_since >= 5 and len(s.splitlines()) >= 3:
                break
            time.sleep(1)
        else:
            raise RuntimeError("Claude Code did not settle in 180 s")
        p = problems()
        if p:
            res["status"], res["reason"] = p
            raise StopIteration
        for i, text in enumerate(cfg["turns"]):
            n_stop = sum(1 for m in marks() if len(m) > 1 and m[1] == "Stop")
            rec = {"i": i + 1, "sent": time.time()}
            res["turns"].append(rec)
            tr.type(text)
            log(f"turn {i + 1}/{len(cfg['turns'])} sent ({len(text)} chars)")
            stop_at, act, act_at = None, activity(), time.time()
            while True:
                time.sleep(2)
                p = problems()
                if p:
                    res["status"], res["reason"] = p
                    raise StopIteration
                answer_dialogs() and log("answered a dialog mid-turn")
                a = activity()
                if a != act:
                    act, act_at = a, time.time()
                if stop_at is None and sum(1 for m in marks() if len(m) > 1 and m[1] == "Stop") > n_stop:
                    stop_at = time.time()
                    rec["stop"] = stop_at
                ph = tr.phase()
                settled = ph in (None, "done", "failed", "error", "idle")
                if stop_at and settled and time.time() - act_at >= quiet:
                    rec["settled"] = time.time()
                    rec["cost_after"] = cost(force=True)
                    log(f"turn {i + 1} ended (stop +{stop_at - rec['sent']:.0f} s), cost ${rec['cost_after']:.2f}")
                    break
        res["status"], res["reason"] = "complete", f"{len(cfg['turns'])} turns"
    except StopIteration:
        log(f"session stopped: {res['status']} ({res['reason']})")
    except Exception as e:
        res["status"], res["reason"] = "error", f"{type(e).__name__}: {e}"
        log(f"session error: {res['reason']}")
    finally:
        # Quit Claude Code: Ctrl+C three times (never Ctrl+D), then wait for its exit marker.
        try:
            for _ in range(3):
                tr.key("Control+C")
                time.sleep(1.2)
            n_exit = res["exits"]
            end = time.time() + 30
            while time.time() < end and sum(1 for m in marks() if len(m) > 1 and m[1] == "BENCH-EXIT") <= n_exit:
                time.sleep(1)
            time.sleep(8)  # OTEL export interval is 5 s; Claude also flushes on exit
            res["driver_stop"] = {k: v for k, v in (tr.stop() or {}).items() if k != "ok"}
        except Exception as e:
            res["quit_error"] = str(e)
        res["elapsed_sec"] = round(time.time() - t0, 1)
        res["cost_usd_live"] = round(cost(force=True), 4)
        res.pop("exit_seen_at", None)
        res.pop("exit_activity", None)
        json.dump(res, open(f"{RUN}/result.json", "w"), indent=1)
        log(f"RESULT {res['status']} turns={sum(1 for t in res['turns'] if 'settled' in t)}/{res['turns_planned']} "
            f"cost=${res['cost_usd_live']:.2f} elapsed={res['elapsed_sec']:.0f}s")


if __name__ == "__main__":
    main()
