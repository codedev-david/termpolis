"""Known-answer tests for analyze.py. Run: python -I -m unittest discover -s analysis"""
import unittest

import analyze


def row(task, arm, cost, success=True, status="ok", cls="long", rep=1, fable=None, otel=0.0):
    return {"session_id": f"{task}-{arm}-{rep}-{cost}", "task": task, "task_class": cls,
            "arm": arm, "repeat": rep, "status": status, "success": success,
            "usage": {"cost_usd": cost, "fable_view": cost * 2 if fable is None else fable,
                      "tokens": {"in": 1, "w5m": 2, "w1h": 3, "read": 4, "out": 5},
                      "cost_by_bucket": {"in": 0, "w5m": cost / 2, "w1h": cost / 2, "read": 0, "out": 0},
                      "otel_only_cost_usd": otel, "offpin_transcript_requests": 0,
                      "unpriced_requests": [], "first_request_cache_read": 0,
                      "first_request_cache_write": 0}}


ROWS = [
    row("t1", "A", 10), row("t1", "A", 10, rep=2), row("t1", "B", 5), row("t1", "B", 5, rep=2),
    row("t2", "A", 10), row("t2", "B", 8),
    row("t3", "A", 10), row("t3", "B", 9),
    row("t3", "B", 1000, status="void"),           # excluded everywhere
    row("t4", "A", 10),                              # unpaired: dropped
    row("s1", "A", 2, cls="short"), row("s1", "B", 3, cls="short"),
]


class TestAnalyze(unittest.TestCase):
    def test_known_savings(self):
        r = analyze.analyze(ROWS, resamples=200)
        h = r["headline_long"]
        self.assertEqual(h["tasks"], 3)
        self.assertEqual({k: v["saving"] for k, v in h["per_task"].items()},
                         {"t1": 0.5, "t2": 0.2, "t3": 0.1})
        self.assertAlmostEqual(h["median_saving"], 0.2)
        self.assertAlmostEqual(h["pooled_saving"], 1 - 22 / 30, places=6)
        a = r["all_tasks"]
        self.assertEqual(a["tasks"], 4)
        self.assertAlmostEqual(a["median_saving"], (0.1 + 0.2) / 2)
        lo, hi = h["median_ci95"]
        self.assertLessEqual(lo, 0.2)
        self.assertGreaterEqual(hi, 0.2)
        self.assertGreaterEqual(lo, 0.1)
        self.assertLessEqual(hi, 0.5)

    def test_void_listed_not_scored(self):
        r = analyze.analyze(ROWS, resamples=50)
        self.assertEqual(len(r["void_sessions"]), 1)
        self.assertEqual(r["arms"]["B"]["sessions"], 5)
        self.assertAlmostEqual(r["arms"]["B"]["cost_usd"], 5 + 5 + 8 + 9 + 3)

    def test_fable_view_uses_fable_costs(self):
        rows = [row("t1", "A", 10, fable=20), row("t1", "B", 5, fable=16)]
        r = analyze.analyze(rows, resamples=50)
        self.assertAlmostEqual(r["headline_long"]["median_saving"], 0.5)
        self.assertAlmostEqual(r["fable_view_long"]["median_saving"], 0.2)

    def test_bootstrap_deterministic_and_degenerate(self):
        rows = [row(t, a, c) for t in ("x", "y", "z") for a, c in (("A", 10), ("B", 6))]
        r1 = analyze.analyze(rows, resamples=300)
        r2 = analyze.analyze(rows, resamples=300)
        self.assertEqual(r1["headline_long"]["median_ci95"], r2["headline_long"]["median_ci95"])
        self.assertEqual(r1["headline_long"]["median_ci95"], [0.4, 0.4])

    def test_capped_is_failure_with_cost_kept(self):
        rows = [row("t1", "A", 10), row("t1", "B", 40, success=True, status="capped")]
        r = analyze.analyze(rows, resamples=50)
        h = r["headline_long"]
        self.assertAlmostEqual(h["median_saving"], -3.0)
        self.assertEqual(h["success"]["B"], {"sessions": 1, "successes": 0, "rate": 0.0})
        self.assertTrue(h["success"]["stop_b_below_a"])
        self.assertTrue(r["claim"].startswith("STOP"))

    def test_success_rates(self):
        rows = [row("t1", "A", 10, success=False), row("t1", "A", 10, rep=2),
                row("t1", "B", 5), row("t1", "B", 5, rep=2)]
        s = analyze.analyze(rows, resamples=50)["headline_long"]["success"]
        self.assertEqual(s["A"]["rate"], 0.5)
        self.assertEqual(s["B"]["rate"], 1.0)
        self.assertFalse(s["stop_b_below_a"])

    def test_otel_only_share_flag(self):
        rows = [row("t1", "A", 100, otel=1), row("t1", "B", 100, otel=3)]
        arms = analyze.analyze(rows, resamples=10)["arms"]
        self.assertFalse(arms["A"]["otel_only_over_2pct"])
        self.assertTrue(arms["B"]["otel_only_over_2pct"])
        self.assertAlmostEqual(arms["B"]["otel_only_share"], 0.03)

    def test_claim_wording(self):
        sig = {"success": {"stop_b_below_a": False}, "median_saving": 0.234, "tasks": 9,
               "median_ci95": [0.12, 0.31]}
        self.assertEqual(analyze.claim(sig),
                         "In our pre-registered benchmark, Termpolis used 23% fewer billed "
                         "dollars at list price than Claude Code alone on the same 9 tasks "
                         "with the same model (median per task, 95% CI 12% to 31%).")
        ns = dict(sig, median_ci95=[-0.05, 0.31])
        self.assertIn("not significant", analyze.claim(ns))
        more = dict(sig, median_saving=-0.2, median_ci95=[-0.3, -0.1])
        self.assertIn("20% more billed", analyze.claim(more))


if __name__ == "__main__":
    unittest.main()
