#!/usr/bin/env python3
"""Scores an eval run (package BRAIN). Standard library only; run it anywhere, python3 score.py <pack dir>.

Reads, from the directory build-pack.mjs, run-commands.mjs and run-pack.mjs wrote into:
  pack.jsonl, results.jsonl (+ run.json), commands-results.json
Prints, as plain text and as <dir>/score.json:
  1. ROUTING   how the app routed each question (model / command / agent / extractive), and any question with an
               expected route in the pack (a "want" field) that was routed differently.
  2. MODEL     validator pass rate (the share of answers the app would have SAID rather than falling back from), the
               reasons the others failed, faithfulness (an independent check: the share of an answer's content words
               that appear in the facts it was given or in the question, mean and minimum), cite coverage, answer length
               in words, and latency (median, p90, max; the first answer apart, as it includes warming up).
  3. COMMANDS  the command layer's cases on the fixture worlds (no model): how many pass, and which did not.
"""
import json, os, re, statistics, sys

SMALL = set(("the a an and or of to in on for with from by is are was were be been it its this that these those as at not no "
             "but so if then than which who what when where how why does do did has have had can will would should could may "
             "might there here they them their you your we our i me my he she his her").split())


def read_jsonl(path):
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as fh:
        return [json.loads(line) for line in fh if line.strip()]


def content_words(text):
    return [w for w in re.findall(r"[\w']+", text.lower()) if w not in SMALL and len(w) > 1]


def faithfulness(answer, facts, question):
    supplied = set(content_words(question))
    for f in facts:
        supplied.update(content_words(f["part"] + " " + f["text"]))
    words = content_words(answer)
    if not words:
        return 0.0
    return sum(1 for w in words if w in supplied) / len(words)


def pct(n, d):
    return "n/a" if d == 0 else f"{100.0 * n / d:.1f}% ({n}/{d})"


def quantile(values, q):
    s = sorted(values)
    return s[min(len(s) - 1, int(q * len(s)))] if s else None


def main(argv):
    d = argv[1] if len(argv) > 1 else "."
    pack = {r["id"]: r for r in read_jsonl(os.path.join(d, "pack.jsonl"))}
    results = read_jsonl(os.path.join(d, "results.jsonl"))
    run = {}
    if os.path.exists(os.path.join(d, "run.json")):
        with open(os.path.join(d, "run.json"), encoding="utf-8") as fh:
            run = json.load(fh)
    report = {}

    # 1. routing
    routes = {}
    for r in pack.values():
        routes[r["route"]] = routes.get(r["route"], 0) + 1
    wrong = [r["id"] for r in pack.values() if r.get("want") and r["want"] != r["route"]]
    report["routing"] = {"routes": routes, "unexpected": wrong}
    print("1. ROUTING:", ", ".join(f"{k} {v}" for k, v in sorted(routes.items())) or "no questions")
    if wrong:
        print("   routed differently than wanted:", ", ".join(wrong))

    # 2. model
    ok = [r for r in results if r["verdict"].get("ok")]
    fails = {}
    for r in results:
        if not r["verdict"].get("ok"):
            reason = r["verdict"].get("reason", "?")
            fails[reason] = fails.get(reason, 0) + 1
    faith, words, cites = [], [], []
    for r in ok:
        rec = pack[r["id"]]
        answer = r["verdict"]["answer"]
        faith.append(faithfulness(answer, rec["facts"], rec["question"]))
        words.append(len(answer.split()))
        cites.append(len(r["verdict"].get("cites", [])))
    warm = [r["ms"] for r in results if not r["first"]]
    first = [r["ms"] for r in results if r["first"]]
    model = {
        "answers": len(results), "validated": len(ok), "failures": fails,
        "faithfulness_mean": round(statistics.mean(faith), 3) if faith else None,
        "faithfulness_min": round(min(faith), 3) if faith else None,
        "words_median": statistics.median(words) if words else None,
        "cites_mean": round(statistics.mean(cites), 2) if cites else None,
        "latency_ms_median": statistics.median(warm) if warm else None,
        "latency_ms_p90": quantile(warm, 0.9), "latency_ms_max": max(warm) if warm else None,
        "first_answer_ms": first[0] if first else None, "load_ms": run.get("loadMs"),
        "timeouts": sum(1 for r in results if r.get("timedOut")),
    }
    report["model"] = model
    print("2. MODEL:", run.get("model", "(no run.json)"), f"threads {run.get('threads')}, context {run.get('contextSize')}")
    print("   validator pass rate (said, not fallen back from):", pct(len(ok), len(results)))
    if fails:
        print("   failures:", ", ".join(f"{k} {v}" for k, v in sorted(fails.items())))
    if faith:
        print(f"   faithfulness (independent): mean {model['faithfulness_mean']}, min {model['faithfulness_min']}; words median {model['words_median']}; cites mean {model['cites_mean']}")
    if warm or first:
        print(f"   latency ms: median {model['latency_ms_median']}, p90 {model['latency_ms_p90']}, max {model['latency_ms_max']}; first answer {model['first_answer_ms']}; model load {model['load_ms']}; timeouts {model['timeouts']}")

    # 3. commands
    path = os.path.join(d, "commands-results.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            cmd = json.load(fh)
        bad = [c for c in cmd if not c["pass"]]
        report["commands"] = {"cases": len(cmd), "passed": len(cmd) - len(bad), "failed": [f"[{c['world']}] {c['q']}: {c['why']}" for c in bad]}
        print("3. COMMANDS (no model):", pct(len(cmd) - len(bad), len(cmd)))
        for c in bad:
            print(f"   FAIL [{c['world']}] {c['q']}: {c['why']}")
    else:
        print("3. COMMANDS: not run (node run-commands.mjs --pack <dir>)")

    with open(os.path.join(d, "score.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=2)


if __name__ == "__main__":
    main(sys.argv)
