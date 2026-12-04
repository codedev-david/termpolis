"""Paired, task-level analysis of the billed-usage benchmark.

Input: a JSONL file with one record per session:
  {"session_id", "task", "task_class": "long"|"short", "arm": "A"|"B",
   "repeat": int, "status": "ok"|"capped"|"void", "success": bool,
   "usage": <usage.session_usage() output>}

Pre-registered rules (prereg/PREREG.md section 5):
  * status "void" (usage limit hit, login lapse, infrastructure fault) is
    excluded everywhere and rerun; it is listed but never scored.
  * status "capped" (3 h or $40) is a failure; its cost stays in its arm.
  * Per task, an arm's cost is the mean over its scored sessions. The task's
    saving is 1 - cost_B / cost_A. A task counts only if both arms have at
    least one scored session.
  * Headline: median of the per-task savings, with a 95% percentile
    bootstrap CI (two-stage: resample tasks, then sessions within each task
    and arm; 10,000 resamples; seed 20261203). Secondary: pooled saving
    1 - sum(cost_B) / sum(cost_A) over the same tasks, same bootstrap.
  * Views: long tasks only (the headline) and all tasks.
  * Success rate per arm = successes / scored sessions. If B's rate is
    below A's, the result carries STOP and no saving is claimed.
  * Dollars are at list price of the model that served each request
    (Opus 5.5 run); the Fable 5.2 view reprices the same tokens.
"""
from __future__ import annotations

import json
import random
import statistics
import sys
from collections import defaultdict

SEED = 20261203
RESAMPLES = 10_000
OTEL_ONLY_FLAG = 0.02


def load(path: str) -> list[dict]:
    rows = []
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def scored(rows):
    return [r for r in rows if r.get("status") != "void"]


def cost(r, view="opus"):
    u = r["usage"]
    return float(u["fable_view"] if view == "fable" else u["cost_usd"])


def by_task(rows, view="opus"):
    """{task: {"A": [costs], "B": [costs]}} over scored sessions, paired tasks only."""
    t = defaultdict(lambda: {"A": [], "B": []})
    for r in scored(rows):
        t[r["task"]][r["arm"].upper()].append(cost(r, view))
    return {k: v for k, v in sorted(t.items()) if v["A"] and v["B"]}


def task_savings(tasks: dict) -> dict:
    out = {}
    for k, v in tasks.items():
        a = statistics.fmean(v["A"])
        b = statistics.fmean(v["B"])
        out[k] = 1 - b / a if a > 0 else 0.0
    return out


def pooled(tasks: dict) -> float:
    sa = sum(statistics.fmean(v["A"]) for v in tasks.values())
    sb = sum(statistics.fmean(v["B"]) for v in tasks.values())
    return 1 - sb / sa if sa > 0 else 0.0


def bootstrap(tasks: dict, resamples=RESAMPLES, seed=SEED):
    """Two-stage percentile CIs for the median and pooled savings."""
    rng = random.Random(seed)
    names = sorted(tasks)
    meds, pools = [], []
    if not names:
        return None
    for _ in range(resamples):
        sample = {}
        for i in range(len(names)):
            k = names[rng.randrange(len(names))]
            v = tasks[k]
            sample[f"{i}"] = {
                "A": [v["A"][rng.randrange(len(v["A"]))] for _ in v["A"]],
                "B": [v["B"][rng.randrange(len(v["B"]))] for _ in v["B"]],
            }
        meds.append(statistics.median(task_savings(sample).values()))
        pools.append(pooled(sample))

    def ci(xs):
        xs = sorted(xs)
        lo = xs[int(0.025 * (len(xs) - 1))]
        hi = xs[int(round(0.975 * (len(xs) - 1)))]
        return [round(lo, 6), round(hi, 6)]
    return {"median_ci95": ci(meds), "pooled_ci95": ci(pools)}


def success(rows):
    out = {}
    for arm in ("A", "B"):
        s = [r for r in scored(rows) if r["arm"].upper() == arm]
        n = len(s)
        k = sum(1 for r in s if r.get("success") and r.get("status") != "capped")
        out[arm] = {"sessions": n, "successes": k, "rate": round(k / n, 6) if n else None}
    a, b = out["A"]["rate"], out["B"]["rate"]
    out["stop_b_below_a"] = a is not None and b is not None and b < a
    return out


def arm_totals(rows):
    out = {}
    for arm in ("A", "B"):
        s = [r for r in scored(rows) if r["arm"].upper() == arm]
        tok = defaultdict(int)
        dollars = defaultdict(float)
        total = otel = 0.0
        for r in s:
            u = r["usage"]
            for k, v in u["tokens"].items():
                tok[k] += v
            for k, v in u["cost_by_bucket"].items():
                dollars[k] += v
            total += u["cost_usd"]
            otel += u["otel_only_cost_usd"]
        share = otel / total if total else 0.0
        out[arm] = {
            "sessions": len(s),
            "cost_usd": round(total, 4),
            "tokens": dict(tok),
            "cost_by_bucket": {k: round(v, 4) for k, v in dollars.items()},
            "otel_only_cost_usd": round(otel, 4),
            "otel_only_share": round(share, 6),
            "otel_only_over_2pct": share > OTEL_ONLY_FLAG,
            "offpin_transcript_requests": sum(r["usage"].get("offpin_transcript_requests", 0) for r in s),
            "unpriced_requests": sum(len(r["usage"].get("unpriced_requests", [])) for r in s),
        }
    return out


def view(rows, cls=None, price="opus", resamples=RESAMPLES):
    sel = [r for r in rows if cls is None or r.get("task_class") == cls]
    tasks = by_task(sel, price)
    sv = task_savings(tasks)
    res = {
        "tasks": len(tasks),
        "per_task": {k: {"cost_A": round(statistics.fmean(v["A"]), 4),
                         "cost_B": round(statistics.fmean(v["B"]), 4),
                         "n_A": len(v["A"]), "n_B": len(v["B"]),
                         "saving": round(sv[k], 6)} for k, v in tasks.items()},
        "median_saving": round(statistics.median(sv.values()), 6) if sv else None,
        "pooled_saving": round(pooled(tasks), 6) if tasks else None,
        "success": success(sel),
    }
    res.update(bootstrap(tasks, resamples) or {})
    return res


def claim(v: dict) -> str:
    if v["success"]["stop_b_below_a"]:
        return ("STOP: Termpolis's success rate was below Claude Code's; "
                "no saving is claimed.")
    if v.get("median_saving") is None:
        return "No paired tasks."
    x = round(100 * v["median_saving"])
    lo, hi = (round(100 * c) for c in v["median_ci95"])
    if lo <= 0 <= hi:
        return (f"In our pre-registered benchmark, the difference in billed dollars "
                f"between Termpolis and Claude Code alone was not significant "
                f"(median {x}% over {v['tasks']} tasks, 95% CI {lo}% to {hi}%).")
    word = "fewer" if x > 0 else "more"
    return (f"In our pre-registered benchmark, Termpolis used {abs(x)}% {word} billed "
            f"dollars at list price than Claude Code alone on the same "
            f"{v['tasks']} tasks with the same model (median per task, 95% CI "
            f"{lo}% to {hi}%).")


def analyze(rows, resamples=RESAMPLES) -> dict:
    # Diagnostic arm D (pre-reg section 14) is never scored: out of every saving and success number.
    diagnostic = [r.get("session_id") for r in rows if str(r.get("arm", "")).upper() not in ("A", "B")]
    rows = [r for r in rows if str(r.get("arm", "")).upper() in ("A", "B")]
    voids = [{"session_id": r.get("session_id"), "task": r.get("task"), "arm": r.get("arm"),
              "reason": r.get("void_reason")} for r in rows if r.get("status") == "void"]
    long_v = view(rows, "long", "opus", resamples)
    return {
        "headline_long": long_v,
        "all_tasks": view(rows, None, "opus", resamples),
        "fable_view_long": view(rows, "long", "fable", resamples),
        "fable_view_all": view(rows, None, "fable", resamples),
        "arms": arm_totals(rows),
        "excluded_diagnostic_sessions": diagnostic,
        "first_request_cache": [
            {"session_id": r.get("session_id"), "arm": r.get("arm"), "task": r.get("task"),
             "order": r.get("order"),
             "cache_read": r["usage"].get("first_request_cache_read"),
             "cache_write": r["usage"].get("first_request_cache_write")}
            for r in scored(rows)],
        "void_sessions": voids,
        "claim": claim(long_v),
        "method": {"seed": SEED, "resamples": resamples, "otel_only_flag": OTEL_ONLY_FLAG},
    }


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser(description="Paired benchmark analysis")
    ap.add_argument("sessions", help="sessions.jsonl")
    ap.add_argument("--resamples", type=int, default=RESAMPLES)
    a = ap.parse_args(argv)
    json.dump(analyze(load(a.sessions), a.resamples), sys.stdout, indent=1)
    print()


if __name__ == "__main__":
    main()
