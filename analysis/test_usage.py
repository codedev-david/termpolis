"""Known-answer tests for usage.py. Run: python -I -m unittest discover -s analysis"""
import json
import os
import shutil
import tempfile
import unittest

import usage


def a_line(rid, model="claude-opus-5-5", inp=0, read=0, w=None, w5=None, w1=None, out=0,
           ts="2026-12-04T06:00:00Z", **extra):
    u = {"input_tokens": inp, "cache_read_input_tokens": read, "output_tokens": out}
    if w is not None:
        u["cache_creation_input_tokens"] = w
    if w5 is not None or w1 is not None:
        u["cache_creation"] = {"ephemeral_5m_input_tokens": w5 or 0,
                               "ephemeral_1h_input_tokens": w1 or 0}
        u.setdefault("cache_creation_input_tokens", (w5 or 0) + (w1 or 0))
    row = {"type": "assistant", "requestId": rid, "timestamp": ts,
           "message": {"id": "msg_" + rid, "model": model, "usage": u}}
    row.update(extra)
    return json.dumps(row)


def otel_body(events):
    recs = []
    for e in events:
        attrs = [{"key": "event.name", "value": {"stringValue": "api_request"}}]
        for k, v in e.items():
            val = {"stringValue": v} if isinstance(v, str) else {"intValue": str(v)}
            attrs.append({"key": k, "value": val})
        recs.append({"attributes": attrs, "body": {"stringValue": "claude_code.api_request"}})
    return json.dumps({"resourceLogs": [{"scopeLogs": [{"logRecords": recs}]}]})


class Base(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp(prefix="bench-usage-")
        self.proj = os.path.join(self.d, "projects", "-work")
        os.makedirs(os.path.join(self.proj, "sess1", "subagents"))

    def tearDown(self):
        shutil.rmtree(self.d, ignore_errors=True)

    def write(self, rel, lines):
        p = os.path.join(self.proj, rel)
        with open(p, "w", encoding="utf-8") as fh:
            fh.write("\n".join(lines) + "\n")
        return p

    def otel(self, events):
        p = os.path.join(self.d, "otel.jsonl")
        with open(p, "w", encoding="utf-8") as fh:
            fh.write(otel_body(events) + "\n")
        return p


class TestPricing(Base):
    def test_one_request_known_dollars(self):
        # 1000 in, 2M read, 100k 5m write, 50k 1h write, 10k out on Opus 5.5:
        # 0.004 + 0.5 + 0.4 + 0.4 + 0.2 = 1.504
        self.write("sess1.jsonl", [a_line("r1", inp=1000, read=2_000_000, w5=100_000,
                                          w1=50_000, out=10_000)])
        s = usage.session_usage(os.path.join(self.d, "projects"), None, "A")
        self.assertAlmostEqual(s["cost_usd"], 1.504, places=9)
        self.assertEqual(s["tokens"], {"in": 1000, "w5m": 100_000, "w1h": 50_000,
                                       "read": 2_000_000, "out": 10_000})
        self.assertAlmostEqual(s["cost_by_bucket"]["w5m"], 0.5)
        self.assertAlmostEqual(s["cost_by_bucket"]["w1h"], 0.4)
        # Fable 5.2 view of the same tokens: .008 + 1.0 + .8 + .4 + .4 = 2.608
        self.assertAlmostEqual(s["fable_view"], 2.608, places=9)

    def test_unsplit_writes_go_against_arm_b(self):
        self.write("sess1.jsonl", [a_line("r1", w=1000)])
        a = usage.session_usage(os.path.join(self.d, "projects"), None, "A")
        b = usage.session_usage(os.path.join(self.d, "projects"), None, "B")
        self.assertAlmostEqual(a["cost_usd"], 0.005)
        self.assertAlmostEqual(b["cost_usd"], 0.008)
        self.assertEqual(a["unsplit_write_tokens"], 1000)

    def test_haiku_helper_keeps_own_price_in_fable_view(self):
        self.write("sess1.jsonl", [a_line("h1", model="claude-haiku-5-5", inp=1000, out=100)])
        s = usage.session_usage(os.path.join(self.d, "projects"), None, "A")
        self.assertAlmostEqual(s["cost_usd"], 0.00015)
        self.assertAlmostEqual(s["fable_view"], 0.00015)
        self.assertEqual(s["offpin_transcript_requests"], 1)

    def test_haiku_long_prompt_tier(self):
        self.write("sess1.jsonl", [a_line("h1", model="claude-haiku-5-5", inp=200_000, out=0)])
        s = usage.session_usage(os.path.join(self.d, "projects"), None, "A")
        self.assertAlmostEqual(s["cost_usd"], 0.1)

    def test_unknown_model_is_flagged_not_costed(self):
        self.write("sess1.jsonl", [a_line("x1", model="claude-mystery-9", inp=1000)])
        s = usage.session_usage(os.path.join(self.d, "projects"), None, "A")
        self.assertEqual(s["cost_usd"], 0)
        self.assertEqual(len(s["unpriced_requests"]), 1)

    def test_model_suffixes_map(self):
        self.assertEqual(usage.price_key("claude-opus-5-5[1m]"), "claude-opus-5-5")
        self.assertEqual(usage.price_key("CLAUDE-FABLE-5-2"), "claude-fable-5-2")
        self.assertIsNone(usage.price_key("claude-opus-5"))


class TestTranscripts(Base):
    def test_dedupe_by_request_id_keeps_final_output(self):
        self.write("sess1.jsonl", [
            a_line("r1", inp=10, read=1000, w5=500, out=5, ts="2026-12-04T06:00:02Z"),
            a_line("r1", inp=10, read=1000, w5=500, out=50, ts="2026-12-04T06:00:03Z"),
            a_line("r1", inp=10, read=1000, w5=500, out=500, ts="2026-12-04T06:00:04Z"),
            json.dumps({"type": "user", "message": {"content": "hi"}}),
            "not json",
        ])
        tr, st = usage.read_transcripts(os.path.join(self.d, "projects"))
        self.assertEqual(len(tr), 1)
        self.assertEqual(tr[0].out, 500)
        self.assertEqual(tr[0].ts, "2026-12-04T06:00:02Z")
        self.assertEqual(st["bad_lines"], 1)

    def test_subagent_files_and_relay_sessions_counted(self):
        self.write("sess1.jsonl", [a_line("r1", inp=1, ts="2026-12-04T06:00:05Z")])
        self.write(os.path.join("sess1", "subagents", "agent-x.jsonl"), [a_line("r2", inp=2)])
        self.write("sess2.jsonl", [a_line("r3", inp=3, read=777, ts="2026-12-04T05:59:00Z")])
        s = usage.session_usage(os.path.join(self.d, "projects"), None, "B")
        self.assertEqual(s["requests_transcript"], 3)
        self.assertEqual(s["tokens"]["in"], 6)
        self.assertEqual(s["first_request_cache_read"], 777)

    def test_same_request_in_two_files_counted_once(self):
        self.write("sess1.jsonl", [a_line("r1", inp=5)])
        self.write("sess2.jsonl", [a_line("r1", inp=5)])
        tr, _ = usage.read_transcripts(os.path.join(self.d, "projects"))
        self.assertEqual(len(tr), 1)

    def test_synthetic_and_api_error_rows_skipped(self):
        self.write("sess1.jsonl", [a_line("s1", model="<synthetic>", inp=99),
                                   a_line("e1", inp=99, isApiErrorMessage=True),
                                   a_line("r1", inp=1)])
        tr, st = usage.read_transcripts(os.path.join(self.d, "projects"))
        self.assertEqual([r.rid for r in tr], ["r1"])
        self.assertEqual(st["synthetic_skipped"], 2)


class TestOtel(Base):
    def test_otel_only_compaction_priced_per_arm(self):
        self.write("sess1.jsonl", [a_line("r1", inp=10, read=1000, w5=500, out=50)])
        compaction = {"model": "claude-opus-5-5", "input_tokens": 100, "output_tokens": 3000,
                      "cache_read_tokens": 0, "cache_creation_tokens": 200_000}
        match = {"model": "claude-opus-5-5", "input_tokens": 10, "output_tokens": 50,
                 "cache_read_tokens": 1000, "cache_creation_tokens": 500}
        p = self.otel([match, compaction])
        base_a = (10 * 4 + 1000 * 0.2 + 500 * 5 + 50 * 20) / 1e6
        a = usage.session_usage(os.path.join(self.d, "projects"), p, "A")
        b = usage.session_usage(os.path.join(self.d, "projects"), p, "B")
        self.assertEqual(a["requests_otel_only"], 1)
        self.assertEqual(a["otel_match"], {"by_id": 0, "exact": 1, "no_output": 0, "unmatched": 1})
        self.assertAlmostEqual(a["otel_only_cost_usd"], 1.0604, places=9)
        self.assertAlmostEqual(b["otel_only_cost_usd"], 1.6604, places=9)
        self.assertAlmostEqual(a["cost_usd"], base_a + 1.0604, places=9)
        self.assertAlmostEqual(a["otel_only_share"], 1.0604 / (base_a + 1.0604), places=5)

    def test_output_mismatch_still_matches(self):
        self.write("sess1.jsonl", [a_line("r1", inp=10, read=7, w5=3, out=40)])
        p = self.otel([{"model": "claude-opus-5-5", "input_tokens": 10, "output_tokens": 41,
                        "cache_read_tokens": 7, "cache_creation_tokens": 3}])
        s = usage.session_usage(os.path.join(self.d, "projects"), p, "A")
        self.assertEqual(s["otel_match"]["no_output"], 1)
        self.assertEqual(s["requests_otel_only"], 0)

    def test_match_by_request_id(self):
        self.write("sess1.jsonl", [a_line("req_1", inp=10)])
        p = self.otel([{"model": "claude-opus-5-5", "request_id": "req_1", "input_tokens": 999},
                       {"model": "claude-opus-5-5", "request_id": "req_9", "input_tokens": 1000}])
        s = usage.session_usage(os.path.join(self.d, "projects"), p, "A")
        self.assertEqual(s["otel_match"]["by_id"], 1)
        self.assertEqual(s["requests_otel_only"], 1)
        self.assertAlmostEqual(s["otel_only_cost_usd"], 0.004)

    def test_one_transcript_request_absorbs_one_event_only(self):
        self.write("sess1.jsonl", [a_line("r1", inp=10, out=1)])
        ev = {"model": "claude-opus-5-5", "input_tokens": 10, "output_tokens": 1}
        p = self.otel([ev, ev])
        s = usage.session_usage(os.path.join(self.d, "projects"), p, "A")
        self.assertEqual(s["requests_otel_only"], 1)

    def test_exact_match_preferred_over_loose(self):
        # Two transcript requests differing only in output; events in an order
        # that a greedy loose match would pair wrongly.
        self.write("sess1.jsonl", [a_line("r1", inp=10, out=1), a_line("r2", inp=10, out=2)])
        p = self.otel([{"model": "claude-opus-5-5", "input_tokens": 10, "output_tokens": 3},
                       {"model": "claude-opus-5-5", "input_tokens": 10, "output_tokens": 1}])
        s = usage.session_usage(os.path.join(self.d, "projects"), p, "A")
        self.assertEqual(s["otel_match"], {"by_id": 0, "exact": 1, "no_output": 1, "unmatched": 0})

    def test_missing_otel_file_is_empty(self):
        self.assertEqual(usage.read_otel(os.path.join(self.d, "nope.jsonl")), [])


if __name__ == "__main__":
    unittest.main()
