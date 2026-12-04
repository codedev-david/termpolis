#!/usr/bin/env python3
"""The pilot's nightly runner on david-linux (pre-reg sections 7 and 9).

    python3 pilot.py run   [--mock] [--ignore-hours] [--max N]   run sessions until a stop rule
    python3 pilot.py status                                        print the state
    python3 pilot.py check [--mock]    the startup check before session 1 (lead ruling 2026-12-04):
                                       per arm, Claude Code started with no prompt and every screen
                                       captured, then ONE prompt "reply with the word ok"; same hours,
                                       budget, pins and gates; cost counted in spent_usd; not results
    python3 pilot.py release <slot>    after the lead rules on a held slot: queue it again

State: $BENCH_PILOT (~/bench/pilot)/state.json. Session dirs: <pilot>/sessions/<slot>-<task>-<arm><rep>-<try>.
Stop rules, in order before every session: hours (01:00-07:00 ET, no start after 05:00), budget
(no start at >= $360 cumulative list cost, void sessions included), pins (any blank stops), the
account gate (/usage in the arm's container), and no slot held for a lead ruling. After a session
(statuses: session.py; pre-reg section 13, 2026-12-04 amendment):
  complete, capped                     done (capped = failure with its cost)
  relay-failure, unexplained-exit      done, scored as-is, FLAGGED for the lead the same night
  void-infra, void-validity            queued again for a later night (evidence recorded); twice = stop
  void-limit                           queued again; the night stops
  login-lapsed                         the night stops (never re-sign)
  unrecognized (or anything unknown)   slot HELD, the night stops, the lead rules (then: release)
Flags and stops go to <pilot>/REPORT.txt. Only numbers leave this host.
With --mock: containers bench-mock-a / bench-mock-b (no login), the bench mock Claude, no pins,
state under <pilot>-mock. Label: harness-test, never results.
"""
import datetime
import json
import os
import random
import subprocess
import sys
import zoneinfo

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
ARGS = sys.argv[1:]
MOCK = "--mock" in ARGS
PILOT = os.environ.get("BENCH_PILOT", os.path.expanduser("~/bench/pilot")) + ("-mock" if MOCK else "")
STATE = os.path.join(PILOT, "state.json")
ET = zoneinfo.ZoneInfo("America/New_York")
BUDGET_NO_START = 360.0
TASKS = ["marshmallow", "simpy", "pyjwt", "cachetools"]
TABLE = [("simpy", "B", 1), ("cachetools", "A", 1), ("pyjwt", "B", 1), ("pyjwt", "A", 1), ("cachetools", "B", 1),
         ("marshmallow", "B", 1), ("marshmallow", "A", 1), ("simpy", "A", 1), ("simpy", "A", 2), ("cachetools", "B", 2),
         ("cachetools", "A", 2), ("simpy", "B", 2), ("pyjwt", "A", 2), ("marshmallow", "A", 2), ("marshmallow", "B", 2),
         ("pyjwt", "B", 2)]


D_SEED = 20261205  # diagnostic arm D (pre-reg section 14): unscored, its own seed, off the pilot table


def d_slots():
    """Arm D's 4 sessions (one per task), each placed after a pilot slot: [(after_slot, task)]."""
    rng = random.Random(D_SEED)
    tasks = list(TASKS)
    rng.shuffle(tasks)
    return list(zip(sorted(rng.sample(range(1, len(TABLE) + 1), len(tasks))), tasks))


SCORED = ("complete", "relay-failure", "unexplained-exit")
VOIDS = ("void-infra", "void-validity", "void-limit")


def seeded_order():
    """random.Random(20261203), each repeat block shuffled; must equal the pre-reg table."""
    rng = random.Random(20261203)
    order = []
    for rep in (1, 2):
        block = [(t, a, rep) for t in TASKS for a in ("A", "B")]
        rng.shuffle(block)
        order += block
    return order


def pins():
    p = {}
    f = os.path.join(HERE, "pins.env")
    for line in open(f) if os.path.exists(f) else []:
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.strip().split("=", 1)
            p[k] = v
    return p


def sh(cmd, timeout=None, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, **kw)


def now_et():
    return datetime.datetime.now(ET)


def load():
    if os.path.exists(STATE):
        return json.load(open(STATE))
    queue, ds = [], d_slots()
    for i, (t, a, r) in enumerate(TABLE):
        queue.append({"slot": i + 1, "task": t, "arm": a, "rep": r, "status": "pending", "tries": []})
        for k, (after, dt) in enumerate(ds):
            if after == i + 1:
                queue.append({"slot": len(TABLE) + k + 1, "task": dt, "arm": "D", "rep": 1, "status": "pending",
                              "tries": [], "diagnostic": True})
    return {"created": now_et().isoformat(), "mock": MOCK, "spent_usd": 0.0, "nights": [], "queue": queue}


def save(st):
    os.makedirs(PILOT, exist_ok=True)
    json.dump(st, open(STATE + ".new", "w"), indent=1)
    os.replace(STATE + ".new", STATE)


def container(arm):
    a = "a" if arm.upper() == "D" else arm.lower()  # D runs in the A container (same image, same login)
    return f"bench-mock-{a}" if MOCK else f"bench-{a}"


def gate(c):
    if MOCK:  # the gate's mock Claude
        sh(["docker", "exec", "-u", "bench", c, "mkdir", "-p", "/home/bench/gate/mockbin"])
        for src, dst in (("harness/mock/bench-claude.py", "/home/bench/gate/bench-claude.py"),
                         ("harness/mock/benchbin/claude", "/home/bench/gate/mockbin/claude")):
            sh(["docker", "cp", os.path.join(ROOT, src), f"{c}:{dst}"])
        sh(["docker", "exec", "-u", "0", c, "chmod", "+x", "/home/bench/gate/mockbin/claude"])
    r = sh(["docker", "exec", "-i", "-u", "bench", c, "python3", "-", *(["--mock"] if MOCK else [])],
           input=open(os.path.join(HERE, "gate.py")).read(), timeout=240)
    try:
        return json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:
        return {"ok": False, "error": (r.stderr or r.stdout)[-300:]}


def in_container_py(script_args, mounts, timeout=600):
    """Run a harness python script in a throwaway bench:a container (no login volume)."""
    v = []
    for h, c in mounts:
        v += ["-v", f"{h}:{c}"]
    return sh(["docker", "run", "--rm", "-u", str(os.getuid()), "-e", "HOME=/tmp", "-w", "/tmp", *v, "bench:a",
               "python3", *script_args], timeout=timeout)


def usage_of(d, arm):
    arm = "A" if arm.upper() == "D" else arm  # D prices like A (plain Claude Code); usage.py is pinned
    r = in_container_py(["/t/usage.py", "/s/.claude/projects", "--otel", "/s/run/otel.jsonl", "--arm", arm],
                        [(d, "/s:ro"), (os.path.join(ROOT, "analysis", "usage.py"), "/t/usage.py:ro")])
    try:
        u = json.loads(r.stdout)
    except Exception:
        return {"cost_usd": None, "error": r.stderr[-300:]}
    json.dump(u, open(os.path.join(d, "usage.json"), "w"), indent=1)
    return u


def validity(d, pin):
    r = in_container_py(["/t/validity_b.py", "/s", pin or "none", *(["--mock"] if MOCK else [])],
                        [(d, "/s"), (os.path.join(HERE, "validity_b.py"), "/t/validity_b.py:ro"),
                         (os.path.join(ROOT, "analysis", "usage.py"), "/t/usage.py:ro")])
    try:
        return json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:
        return {"valid": False, "error": r.stderr[-300:]}


def report(line):
    """A line the lead must see tonight (flags and stops)."""
    with open(os.path.join(PILOT, "REPORT.txt"), "a") as fh:
        fh.write(f"{now_et().isoformat(timespec='seconds')} {line}\n")
    print(f"REPORT: {line}", flush=True)


def preflight(st, arm, c, pn, n_tonight, max_n):
    """The registered stop rules before any start. Returns a reason to stop, or None."""
    t = now_et()
    if "--ignore-hours" not in ARGS and not MOCK:
        if not (1 <= t.hour < 7):
            return "outside 01:00-07:00 ET"
        if t.hour >= 5:
            return "no start after 05:00 ET"
    if st["spent_usd"] >= BUDGET_NO_START:
        return f"budget: ${st['spent_usd']:.2f} >= ${BUDGET_NO_START:.0f}"
    if n_tonight >= max_n:
        return f"--max {max_n} reached"
    held = [x["slot"] for x in st["queue"] if x["status"] == "held"]
    if held:
        return f"slot(s) {held} held for a lead ruling (then: pilot.py release <slot>)"
    if not MOCK:
        need = ["IMAGE_A", "IMAGE_B", "DEB_SHA256", "HARNESS_COMMIT"]
        blank = [k for k in need if not pn.get(k)]
        if blank:
            return f"pins blank: {blank}"
        img = sh(["docker", "inspect", "-f", "{{.Image}}", c], timeout=30).stdout.strip()
        key = "IMAGE_A" if arm == "D" else f"IMAGE_{arm}"  # D runs in the A container
        if img != pn[key]:
            return f"{c} runs {img[:19]}, pinned {pn[key][:19]}"
        head = sh(["git", "-C", ROOT, "rev-parse", "HEAD"]).stdout.strip()
        if head != pn["HARNESS_COMMIT"]:
            return f"harness at {head[:12]}, pinned {pn['HARNESS_COMMIT'][:12]}"
    return None


def fwd_check(d):
    """Arm D: the harvested forwarder log and manifest (section 14). {"problem": None} when sound."""
    try:
        m = json.load(open(os.path.join(d, "manifest.json")))
    except Exception:
        return {"problem": "no manifest.json"}
    rows = []
    try:
        rows = [json.loads(x) for x in open(os.path.join(d, "run", "fwd.jsonl")) if x.strip()]
    except Exception:
        pass
    ok200 = [r for r in rows if r.get("ep") == "messages" and r.get("status") == 200 and r.get("usage")]
    out = {"rows": len(rows), "messages_200_with_usage": len(ok200), "sha256": m.get("fwd_jsonl_sha256"),
           "stopped": m.get("fwd_stopped"), "parse_errors": sum(1 for r in rows if r.get("usage_parse_error")),
           "upstream_errors": sum(1 for r in rows if r.get("upstream_error"))}
    out["problem"] = ("still running after the session" if m.get("fwd_stopped") is not True else
                      "harvested copy differs from the container's" if not m.get("copy_matches_container") else
                      "no /v1/messages 200 with usage logged" if not ok200 else None)
    return out


def session_result(d, rc):
    f = os.path.join(d, "run", "result.json")
    if os.path.exists(f):
        return json.load(open(f))
    # run-session.sh stopped before session.py wrote a result: wipe, docker or prepare failure
    return {"status": "void-infra", "reason": f"no result.json (run-session exit {rc})",
            "evidence": {"run_session_exit": rc, "log_tail": open(os.path.join(d, "run-session.log")).read()[-800:]
                         if os.path.exists(os.path.join(d, "run-session.log")) else ""}}


def run():
    assert seeded_order() == TABLE, "seeded order differs from the pre-reg table"
    st = load()
    night = {"started": now_et().isoformat(), "sessions": [], "stop": None}
    st["nights"].append(night)
    pn = pins()
    max_n = int(ARGS[ARGS.index("--max") + 1]) if "--max" in ARGS else 99
    today = now_et().date().isoformat()

    def stop(why, tell=False):
        night["stop"] = why
        save(st)
        print(f"STOP: {why}")
        if tell:
            report(f"night stopped: {why}")

    while True:
        todo = [s for s in st["queue"] if s["status"] == "pending" and (MOCK or s.get("not_before", "") <= today)]
        if not todo and not [x for x in st["queue"] if x["status"] == "held"]:
            return stop("nothing left to run tonight")
        s = todo[0] if todo else st["queue"][0]
        arm, c = s["arm"], container(s["arm"])
        why = preflight(st, arm, c, pn, len(night["sessions"]), max_n)
        if why:
            return stop(why, tell=why.startswith("slot("))
        if not todo:
            return stop("nothing left to run tonight")
        g = gate(c)
        if not g.get("ok"):
            night["gate_fail"] = g
            return stop(f"account gate: {g}")
        k = len(s["tries"]) + 1
        d = os.path.join(PILOT, "sessions", f"{s['slot']:02d}-{s['task']}-{arm}{s['rep']}-{k}")
        print(f"== slot {s['slot']} {s['task']} {arm}{s['rep']} try {k} -> {d}", flush=True)
        env = dict(os.environ)
        r = subprocess.run([os.path.join(HERE, "run-session.sh"), c, arm, s["task"], str(s["rep"]), d,
                            *(["--mock"] if MOCK else [])], env=env)
        res = session_result(d, r.returncode)
        json.dump(g, open(os.path.join(d, "usage-before.json"), "w"))
        json.dump(gate(c), open(os.path.join(d, "usage-after.json"), "w"))
        u = usage_of(d, arm)
        cost = float(u.get("cost_usd") or res.get("cost_usd_live") or 0.0)
        st["spent_usd"] = round(st["spent_usd"] + cost, 4)
        tr = {"dir": os.path.basename(d), "status": res["status"], "reason": res.get("reason"), "cost_usd": cost,
              "otel_only_share": u.get("otel_only_share"), "elapsed_sec": res.get("elapsed_sec"),
              "evidence": res.get("evidence"), "api_errors": len(res.get("api_errors") or [])}
        if arm == "B" and res["status"] in SCORED + ("capped",):
            v = validity(d, pn.get("IMAGE_B"))
            # a relay that never came back cannot pass checks 2-3 (its new session does not exist):
            # for a relay failure only the measurement checks (binary, proxy coverage, video) count
            skip = ("2_relay_ids_in_transcripts", "3_handoff_marker") if res["status"] == "relay-failure" else ()
            bad = [k2 for k2, c2 in (v.get("checks") or {}).items() if not c2["ok"] and k2 not in skip]
            tr["valid"] = not bad and bool(v.get("checks"))
            if not tr["valid"] and not MOCK:  # a mock cannot meet the pins or use the proxy
                tr["status"], tr["reason"] = "void-validity", bad or ["no validity result"]
        if arm == "D":  # diagnostic: never scored; the forwarder must have logged and stopped
            tr["fwd"] = fwd_check(d)
        if tr["status"] in SCORED and arm != "D":  # D is never scored (section 14)
            sc = subprocess.run([os.path.join(HERE, "score.sh"), s["task"], d], capture_output=True, text=True)
            try:
                tr["score"] = json.load(open(os.path.join(d, "score", "score.json")))
            except Exception:
                tr["score"] = {"error": sc.stderr[-300:]}
        s["tries"].append(tr)
        night["sessions"].append({"slot": s["slot"], **{k3: tr[k3] for k3 in ("status", "cost_usd")}})
        st_ = tr["status"]
        label = f"slot {s['slot']} {s['task']} {arm}{s['rep']} try {k}" + (" (diagnostic D, unscored)" if arm == "D" else "")
        if arm == "D" and (tr.get("fwd") or {}).get("problem") and st_ not in VOIDS:
            s["status"] = "held"
            save(st)
            return stop(f"{label}: forwarder {tr['fwd']['problem']}; see {d}/manifest.json", tell=True)
        if st_ in ("complete", "capped"):
            s["status"] = "done"  # capped: failure with its cost (section 9)
        elif st_ in ("relay-failure", "unexplained-exit"):
            s["status"] = "done"  # scored as-is (section 13 amendment), flagged tonight
            sc = tr.get("score") or {}
            report(f"FLAG {label}: {st_} ({tr['reason']}); lift={sc.get('lift')} success={sc.get('success_primary')} "
                   f"cost=${cost:.2f}; evidence={json.dumps(tr.get('evidence'))[:300]}")
        elif st_ == "login-lapsed":
            s["status"] = "pending"
            save(st)
            return stop(f"login lapsed in {label}: never re-sign automatically", tell=True)
        elif st_ not in VOIDS:  # unrecognized, or a status this runner does not know: never void, never go on
            s["status"] = "held"
            save(st)
            return stop(f"{label} {st_}: {tr['reason']}; evidence={json.dumps(tr.get('evidence'))[:300]}; "
                        f"screens in {d}/run/screens", tell=True)
        else:  # void: usage limit, infrastructure fault with evidence, B validity
            voids = sum(1 for x in s["tries"] if x["status"] not in ("complete", "capped"))
            st["queue"].remove(s)
            s["not_before"] = (now_et().date() + datetime.timedelta(days=1)).isoformat()
            st["queue"].append(s)
            save(st)
            if voids >= 2:
                return stop(f"slot {s['slot']} void twice ({st_}: {tr['reason']})", tell=True)
            if st_ == "void-limit":
                return stop(f"usage limit reached in {label}", tell=True)
        save(st)
        print(f"   -> {tr['status']} ${cost:.2f} spent ${st['spent_usd']:.2f}", flush=True)


def release():
    st = load()
    slot = int(ARGS[1])
    for s in st["queue"]:
        if s["slot"] == slot and s["status"] == "held":
            s["status"] = "pending"
            s.setdefault("released", []).append(now_et().isoformat())
            save(st)
            print(f"slot {slot} queued again")
            return
    print(f"slot {slot} is not held")


CHECK_PROMPT = "reply with the word ok"


def check():
    """Startup check: per arm, (1) no prompt, every screen captured, first-run dialogs left on;
    (2) one prompt, the registered settings. Then arm D (section 14) once: one prompt through the
    forwarder, which must log a 200 with usage and stop afterwards. Same gates; cost counted toward
    the pilot budget."""
    st = load()
    pn = pins()
    st.setdefault("checks", [])
    one = ("one-prompt", {"TURNS_JSON": json.dumps([CHECK_PROMPT]), "CAPTURE": "1"})
    for arm in ("A", "B", "D"):
        c = container(arm)
        steps = (("startup", {"TURNS_JSON": "[]", "CAPTURE": "1", "NO_SKIP": "1"}), one) if arm != "D" else (one,)
        for step, env_add in steps:
            why = preflight(st, arm, c, pn, 0, 99)
            if why:
                print(f"STOP: {why}")
                return save(st)
            g = gate(c)
            if not g.get("ok"):
                print(f"STOP: account gate: {g}")
                return save(st)
            d = os.path.join(PILOT, "checks", f"{now_et().strftime('%Y%m%d-%H%M')}-{arm}-{step}")
            print(f"== check {arm} {step} -> {d}", flush=True)
            r = subprocess.run([os.path.join(HERE, "run-session.sh"), c, arm, "cachetools", "0", d,
                                *(["--mock"] if MOCK else [])], env={**os.environ, **env_add})
            res = session_result(d, r.returncode)
            json.dump(g, open(os.path.join(d, "usage-before.json"), "w"))
            u = usage_of(d, arm)
            cost = float(u.get("cost_usd") or res.get("cost_usd_live") or 0.0)
            st["spent_usd"] = round(st["spent_usd"] + cost, 4)
            marks_ = open(os.path.join(d, "run", "turns.log")).read().split() if os.path.exists(os.path.join(d, "run", "turns.log")) else []
            row = {"arm": arm, "step": step, "dir": d, "status": res["status"], "reason": res.get("reason"),
                   "dialogs": res.get("dialogs"), "stop_marks": marks_.count("Stop"), "exit_marks": marks_.count("BENCH-EXIT"),
                   "turns_settled": sum(1 for t in res.get("turns", []) if t.get("settled")), "cost_usd": cost,
                   "screens": sorted(os.listdir(os.path.join(d, "run", "screens"))) if os.path.isdir(os.path.join(d, "run", "screens")) else []}
            fwd_bad = None
            if arm == "D":
                row["fwd"] = fwd_check(d)
                fwd_bad = row["fwd"].get("problem")
            st["checks"].append(row)
            save(st)
            print(json.dumps({k: v for k, v in row.items() if k != "screens"}), flush=True)
            want_turns = 0 if step == "startup" else 1
            if fwd_bad:
                report(f"startup check D {step}: forwarder {fwd_bad}; see {d}/manifest.json")
                print("CHECK FAIL")
                return
            if res["status"] != "complete" or row["turns_settled"] != want_turns or row["stop_marks"] != want_turns:
                report(f"startup check {arm} {step} did not pass: {res['status']} ({res.get('reason')}); screens in {d}/run/screens")
                print("CHECK FAIL")
                return
    print(f"CHECK PASS  spent ${st['spent_usd']:.2f}")


def status():
    st = load()
    print(f"spent ${st['spent_usd']:.2f}  nights {len(st['nights'])}")
    for s in st["queue"]:
        last = s["tries"][-1] if s["tries"] else {}
        sc = (last.get("score") or {})
        print(f"{s['slot']:2d} {s['task']:12s} {s['arm']}{s['rep']} {s['status']:8s} tries={len(s['tries'])} "
              f"{last.get('status', '')} ${last.get('cost_usd') or 0:.2f} lift={sc.get('lift')} ok={sc.get('success_primary')}")


def pin_check():
    """Lead's ruling 2026-12-04: run and check refuse unless this is the PREREG-pinned harness."""
    r = subprocess.run([os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "bin", "bench-pin-check")])
    if r.returncode != 0:
        print("STOP: harness pin check failed (see above); nothing started", flush=True)
        sys.exit(6)


if __name__ == "__main__":
    if ARGS and ARGS[0] in ("run", "check"):
        pin_check()
    {"run": run, "status": status, "check": check, "release": release}.get(ARGS[0] if ARGS else "status", status)()
