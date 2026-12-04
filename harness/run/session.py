#!/usr/bin/env python3
"""One bench session, run INSIDE the arm container as user bench (both arms, same loop).

    python3 session.py /home/bench/run/session.json

session.json (written by run-session.sh): {"arm": "A"|"B"|"D", "task": id, "turns": [text, ...],
"launch": "claude ...", "cap_usd": 40, "cap_sec": 10800, "quiet_sec": 20, "mock": bool}

Turn loop (pre-reg section 7): type turn i, wait for a new Stop line in run/turns.log, then for
quiet_sec with no growth in turns.log or any transcript (and, in B, the relay chip settled), then
type turn i+1. Every 60 s the live list-price cost is computed with analysis/usage.py over the
transcripts and the OTEL sink; past cap_usd or cap_sec the session is stopped (Ctrl+C x3) and
marked capped. Writes run/result.json; the transport (tmux or Playwright) is the only arm difference.
Arm D (pre-reg section 14, unscored) is arm A's tmux loop with ANTHROPIC_BASE_URL in its session env
only, pointing at fwd.py, which run-session.sh starts before and stops after the session.

Arm A purity (section 14): before a scored A session starts, ANTHROPIC_BASE_URL must be absent from
this process's env, run/env.sh, ~/.claude/settings.json env and the shell rc files, and run/fwd.pid
must be absent or name a dead process. Any failure voids the session as infrastructure, with evidence.

Statuses (pre-reg section 13, 2026-12-04 amendment):
  complete          every turn ended
  capped            time or cost cap (a failure, scored as such)
  relay-failure     B: Claude exited during a relay and nothing followed in 90 s (scored as-is, reported)
  unexplained-exit  Claude exited, no relay, no infrastructure evidence, nothing in 90 s (scored as-is, reported)
  void-infra        infrastructure trouble WITH recorded evidence (API 5xx/overload text, harness crash)
  void-limit        a usage-limit message (void; the night stops)
  login-lapsed      a login prompt (the night stops; never re-sign)
  unrecognized      a screen or message the harness does not know: an error row it cannot classify,
                    no ready screen in 180 s, or screen and files unchanged for stall_sec (the night
                    stops and the lead is told; never voided or continued silently)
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
INFRA_RE = re.compile(r"api error:? *5\d\d|\b5\d\d\b.*(?:error|overload)|overloaded|internal server error|"
                      r"connection error|econnreset|econnrefused|etimedout|fetch failed|network error|socket hang up", re.I)
BENIGN_RE = re.compile(r"^\s*no response requested\.?\s*$", re.I)


def log(msg):
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    with open(f"{RUN}/session.log", "a", encoding="utf-8") as fh:
        fh.write(line + "\n")


def a_purity():
    """Arm A purity failures (pre-reg section 14), as evidence strings; [] means pure."""
    bad = []
    if os.environ.get("ANTHROPIC_BASE_URL"):
        bad.append("ANTHROPIC_BASE_URL in the session env")
    for f in (f"{RUN}/env.sh", f"{H}/.bashrc", f"{H}/.profile", f"{H}/.bash_profile"):
        try:
            if "ANTHROPIC_BASE_URL" in open(f, encoding="utf-8", errors="replace").read():
                bad.append(f"ANTHROPIC_BASE_URL in {f}")
        except FileNotFoundError:
            pass
    try:
        env = (json.load(open(f"{H}/.claude/settings.json", encoding="utf-8")) or {}).get("env") or {}
        if "ANTHROPIC_BASE_URL" in env:
            bad.append("env.ANTHROPIC_BASE_URL in ~/.claude/settings.json")
    except FileNotFoundError:
        pass
    except Exception as e:
        bad.append(f"~/.claude/settings.json unreadable: {type(e).__name__}")
    try:
        pid = int(open(f"{RUN}/fwd.pid").read().strip())
        try:
            os.kill(pid, 0)
            bad.append(f"forwarder pidfile names a live process ({pid})")
        except ProcessLookupError:
            pass
        except PermissionError:
            bad.append(f"forwarder pidfile names a live process ({pid}, other user)")
    except FileNotFoundError:
        pass
    except ValueError:
        bad.append("forwarder pidfile unreadable")
    return bad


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

    def relay(self):
        return []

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

    def relay(self):
        return self.call("relay").get("events") or []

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
    stall_sec = float(cfg.get("stall_sec", 600))
    res = {"arm": arm, "task": cfg["task"], "mock": bool(cfg.get("mock")), "status": "error", "reason": "",
           "turns_planned": len(cfg["turns"]), "turns": [], "dialogs": [], "exits": 0}
    t0 = time.time()
    res["started"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t0))
    if arm == "A":
        bad = a_purity()
        if bad:  # checked before anything starts: nothing to quit, the session never ran
            res.update(status="void-infra", reason="arm A purity check failed", evidence={"a_purity": bad},
                       elapsed_sec=0.0, cost_usd_live=0.0)
            json.dump(res, open(f"{RUN}/result.json", "w"), indent=1)
            log(f"RESULT void-infra: arm A purity check failed: {bad}")
            return
        res["a_purity"] = "ok"
    tr = Tmux() if arm in ("A", "D") else Playwright(cfg.get("mock"))
    last_cost = [0.0, 0.0]  # value, when
    st = {"screen": None, "screen_at": time.time(), "act": -1, "act_at": time.time(), "turn": 0,
          "relay0": 0, "phases": set(), "api": []}
    os.makedirs(f"{RUN}/screens", exist_ok=True)

    def save_screen(name, text=None):
        try:
            text = ANSI.sub("", tr.screen()) if text is None else text
            with open(f"{RUN}/screens/{len(os.listdir(RUN + '/screens')):02d}-{name}.txt", "w", encoding="utf-8") as fh:
                fh.write(text)
        except Exception as e:
            log(f"screen save failed: {e}")

    def cost(force=False):
        if force or time.time() - last_cost[1] >= 60:
            try:
                last_cost[0] = usage.session_usage(PROJECTS, OTEL, arm)["cost_usd"]
            except Exception as e:  # never let a parse hiccup end a session
                log(f"cost check failed: {e}")
            last_cost[1] = time.time()
        return last_cost[0]

    def problems():
        """A (status, reason) that ends the session, else None. The screen check looks at the bottom lines."""
        scr = ANSI.sub("", tr.screen())
        tail = "\n".join([l for l in scr.splitlines() if l.strip()][-15:])
        syn = synthetic_texts()
        joined = "\n".join(syn)
        if LIMIT_RE.search(joined) or LIMIT_RE.search(tail):
            return "void-limit", "usage limit message"
        if LOGIN_RE.search(joined) or LOGIN_RE.search(tail):
            return "login-lapsed", "login prompt"
        for t in syn:  # every error row must be one the harness knows
            if INFRA_RE.search(t):
                if t[:200] not in [a["text"] for a in st["api"]]:
                    st["api"].append({"turn": st["turn"], "text": t[:200]})
                    res["api_errors"] = st["api"]
                    log(f"API error row (turn {st['turn']}): {t[:120]}")
            elif not BENIGN_RE.search(t):
                res["evidence"] = {"error_row": t[:300]}
                return "unrecognized", "an error row the harness does not know"
        if time.time() - t0 > cap_sec:
            return "capped", f"time cap {cap_sec:.0f} s"
        c = cost()
        if c > cap_usd:
            return "capped", f"cost cap ${c:.2f} > ${cap_usd:g}"
        a = activity()
        if a != st["act"]:
            st["act"], st["act_at"] = a, time.time()
        if scr != st["screen"]:
            st["screen"], st["screen_at"] = scr, time.time()
        exits = sum(1 for m in marks() if len(m) > 1 and m[1] == "BENCH-EXIT")
        if exits > res["exits"]:
            res["exits"] = exits
            res.setdefault("exit_seen_at", time.time())
            res["exit_activity"] = a
        if "exit_seen_at" in res:  # a normal B relay restarts Claude in the pane within 90 s: not an event
            if a != res["exit_activity"]:
                res.pop("exit_seen_at")
            elif time.time() - res["exit_seen_at"] > 90:
                api_now = [x for x in st["api"] if x["turn"] == st["turn"]]
                if api_now or INFRA_RE.search(tail):
                    res["evidence"] = {"api_errors_this_turn": api_now, "screen_infra": bool(INFRA_RE.search(tail))}
                    return "void-infra", "claude exited after an API/network error and nothing followed in 90 s"
                ev = tr.relay()
                relay_new = ev[st["relay0"]:]
                phases = sorted(p for p in st["phases"] if p)
                if arm == "B" and (relay_new or phases):
                    res["evidence"] = {"relay_events_this_turn": relay_new, "chip_phases_this_turn": phases}
                    return "relay-failure", "claude exited during a relay and no new session followed in 90 s"
                res["evidence"] = {"relay_events_this_turn": relay_new, "chip_phases_this_turn": phases}
                return "unexplained-exit", "claude exited, no relay or infrastructure evidence, nothing in 90 s"
            return None
        if time.time() - max(st["act_at"], st["screen_at"]) > stall_sec:
            return "unrecognized", f"screen unchanged and nothing written for {stall_sec:.0f} s"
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
        seen = set()
        # Ready: the screen has been non-empty and unchanged for 5 s (no hook is needed for this).
        end, prev, same_since = time.time() + 180, None, time.time()
        while time.time() < end:
            if answer_dialogs():
                same_since = time.time()
                time.sleep(2)
                continue
            s = ANSI.sub("", tr.screen()).strip()
            if cfg.get("capture") and s and s not in seen and len(seen) < 40:
                seen.add(s)
                save_screen("startup", s)
            if s != prev:
                prev, same_since = s, time.time()
            elif s and time.time() - same_since >= 5 and len(s.splitlines()) >= 3:
                break
            time.sleep(1)
        else:
            res["status"], res["reason"] = "unrecognized", "no settled screen in 180 s"
            raise StopIteration
        p = problems()
        if p:
            res["status"], res["reason"] = p
            raise StopIteration
        for i, text in enumerate(cfg["turns"]):
            n_stop = sum(1 for m in marks() if len(m) > 1 and m[1] == "Stop")
            rec = {"i": i + 1, "sent": time.time()}
            res["turns"].append(rec)
            st["turn"], st["phases"], st["relay0"] = i + 1, set(), len(tr.relay())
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
                if ph and ph != "idle":
                    st["phases"].add(ph)
                    rec.setdefault("phases", [])
                    ph in rec["phases"] or rec["phases"].append(ph)
                settled = ph in (None, "done", "failed", "error", "idle")
                if stop_at and settled and time.time() - act_at >= quiet:
                    rec["settled"] = time.time()
                    rec["cost_after"] = cost(force=True)
                    log(f"turn {i + 1} ended (stop +{stop_at - rec['sent']:.0f} s), cost ${rec['cost_after']:.2f}")
                    if cfg.get("capture"):
                        save_screen(f"turn{i + 1}")
                    break
        res["status"], res["reason"] = "complete", f"{len(cfg['turns'])} turns"
    except StopIteration:
        log(f"session stopped: {res['status']} ({res['reason']})")
    except Exception as e:  # the harness itself failed: infrastructure, with the traceback as evidence
        import traceback
        res["status"], res["reason"] = "void-infra", f"harness crash: {type(e).__name__}: {e}"
        res["evidence"] = {"traceback": traceback.format_exc()[-1500:]}
        log(f"session error: {res['reason']}")
    finally:
        if res["status"] != "complete":
            save_screen(f"at-stop-{res['status']}")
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
