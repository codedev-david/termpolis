#!/usr/bin/env python3
"""The pilot's nightly runner on david-linux (pre-reg sections 7 and 9).

    python3 pilot.py run   [--mock] [--ignore-hours] [--max N]   run sessions until a stop rule
    python3 pilot.py status                                        print the state

State: $BENCH_PILOT (~/bench/pilot)/state.json. Session dirs: <pilot>/sessions/<slot>-<task>-<arm><rep>-<try>.
Stop rules, in order before every session: hours (01:00-07:00 ET, no start after 05:00), budget
(no start at >= $360 cumulative list cost, void sessions included), pins (any blank stops), the
account gate (/usage in the arm's container). After a session: login lapse stops the night; a
void (usage limit, infrastructure fault, B validity) is queued again for a later night, and the
same slot void twice stops the night. Capped = failure with its cost. Only numbers leave this host.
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
    return {"created": now_et().isoformat(), "mock": MOCK, "spent_usd": 0.0, "nights": [],
            "queue": [{"slot": i + 1, "task": t, "arm": a, "rep": r, "status": "pending", "tries": []}
                      for i, (t, a, r) in enumerate(TABLE)]}


def save(st):
    os.makedirs(PILOT, exist_ok=True)
    json.dump(st, open(STATE + ".new", "w"), indent=1)
    os.replace(STATE + ".new", STATE)


def container(arm):
    return f"bench-mock-{arm.lower()}" if MOCK else f"bench-{arm.lower()}"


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


def run():
    assert seeded_order() == TABLE, "seeded order differs from the pre-reg table"
    st = load()
    night = {"started": now_et().isoformat(), "sessions": [], "stop": None}
    st["nights"].append(night)
    pn = pins()
    max_n = int(ARGS[ARGS.index("--max") + 1]) if "--max" in ARGS else 99
    today = now_et().date().isoformat()

    def stop(why):
        night["stop"] = why
        save(st)
        print(f"STOP: {why}")

    while True:
        t = now_et()
        if "--ignore-hours" not in ARGS and not MOCK:
            if not (1 <= t.hour < 7):
                return stop("outside 01:00-07:00 ET")
            if t.hour >= 5:
                return stop("no start after 05:00 ET")
        if st["spent_usd"] >= BUDGET_NO_START:
            return stop(f"budget: ${st['spent_usd']:.2f} >= ${BUDGET_NO_START:.0f}")
        if len(night["sessions"]) >= max_n:
            return stop(f"--max {max_n} reached")
        todo = [s for s in st["queue"] if s["status"] == "pending" and (MOCK or s.get("not_before", "") <= today)]
        if not todo:
            return stop("nothing left to run tonight")
        s = todo[0]
        arm, c = s["arm"], container(s["arm"])
        if not MOCK:
            need = ["IMAGE_A", "IMAGE_B", "DEB_SHA256", "HARNESS_COMMIT"]
            blank = [k for k in need if not pn.get(k)]
            if blank:
                return stop(f"pins blank: {blank}")
            img = sh(["docker", "inspect", "-f", "{{.Image}}", c], timeout=30).stdout.strip()
            if img != pn[f"IMAGE_{arm}"]:
                return stop(f"{c} runs {img[:19]}, pinned {pn[f'IMAGE_{arm}'][:19]}")
            head = sh(["git", "-C", ROOT, "rev-parse", "HEAD"]).stdout.strip()
            if head != pn["HARNESS_COMMIT"]:
                return stop(f"harness at {head[:12]}, pinned {pn['HARNESS_COMMIT'][:12]}")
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
        res = json.load(open(os.path.join(d, "run", "result.json"))) if os.path.exists(os.path.join(d, "run", "result.json")) else {"status": "error", "reason": f"no result (exit {r.returncode})"}
        json.dump(g, open(os.path.join(d, "usage-before.json"), "w"))
        json.dump(gate(c), open(os.path.join(d, "usage-after.json"), "w"))
        u = usage_of(d, arm)
        cost = float(u.get("cost_usd") or res.get("cost_usd_live") or 0.0)
        st["spent_usd"] = round(st["spent_usd"] + cost, 4)
        tr = {"dir": os.path.basename(d), "status": res["status"], "reason": res.get("reason"), "cost_usd": cost,
              "otel_only_share": u.get("otel_only_share"), "elapsed_sec": res.get("elapsed_sec")}
        if arm == "B" and res["status"] in ("complete", "capped"):
            v = validity(d, pn.get("IMAGE_B"))
            tr["valid"] = v.get("valid")
            if not v.get("valid") and not MOCK:  # a mock cannot meet the pins or use the proxy
                tr["status"], tr["reason"] = "void-validity", [k2 for k2, c2 in (v.get("checks") or {}).items() if not c2["ok"]]
        if tr["status"] == "complete":
            sc = subprocess.run([os.path.join(HERE, "score.sh"), s["task"], d], capture_output=True, text=True)
            try:
                tr["score"] = json.load(open(os.path.join(d, "score", "score.json")))
            except Exception:
                tr["score"] = {"error": sc.stderr[-300:]}
        s["tries"].append(tr)
        night["sessions"].append({"slot": s["slot"], **{k3: tr[k3] for k3 in ("status", "cost_usd")}})
        st_ = tr["status"]
        if st_ == "complete":
            s["status"] = "done"
        elif st_ == "capped":
            s["status"] = "done"  # failure with its cost (section 9)
        elif st_ == "login-lapsed":
            s["status"] = "pending"
            save(st)
            return stop("login lapsed: report, never re-sign automatically")
        else:  # void: usage limit, infrastructure fault, B validity
            voids = sum(1 for x in s["tries"] if x["status"] not in ("complete", "capped"))
            st["queue"].remove(s)
            s["not_before"] = (now_et().date() + datetime.timedelta(days=1)).isoformat()
            st["queue"].append(s)
            save(st)
            if voids >= 2:
                return stop(f"slot {s['slot']} void twice")
            if st_ == "void-limit":
                return stop("usage limit reached")
        save(st)
        print(f"   -> {tr['status']} ${cost:.2f} spent ${st['spent_usd']:.2f}", flush=True)


def status():
    st = load()
    print(f"spent ${st['spent_usd']:.2f}  nights {len(st['nights'])}")
    for s in st["queue"]:
        last = s["tries"][-1] if s["tries"] else {}
        sc = (last.get("score") or {})
        print(f"{s['slot']:2d} {s['task']:12s} {s['arm']}{s['rep']} {s['status']:8s} tries={len(s['tries'])} "
              f"{last.get('status', '')} ${last.get('cost_usd') or 0:.2f} lift={sc.get('lift')} ok={sc.get('success_primary')}")


if __name__ == "__main__":
    {"run": run, "status": status}.get(ARGS[0] if ARGS else "status", status)()
