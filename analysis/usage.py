"""Billed usage of one benchmark session: transcripts + OTEL, priced at list.

Pre-registered rules (prereg/PREREG.md section 4):
  * Base = every Claude Code transcript JSONL under the session's
    ~/.claude/projects tree (subagent files included), one row per API request,
    deduplicated by requestId (fallback: message.id). A request written on
    several lines keeps the per-field maximum (output grows line by line).
  * Each request is priced with its own cache_creation split
    (ephemeral_5m_input_tokens at the 5-min write rate, ephemeral_1h at the
    1-hour rate). Write tokens the split does not account for are priced to
    arm B's disadvantage: 5-min rate in arm A, 1-hour rate in arm B.
  * OTEL api_request events that match no transcript request are OTEL-only
    (compaction, helper calls). They are added at OTEL's counts; their cache
    writes are priced at the 5-min rate in arm A and the 1-hour rate in arm B.
  * Matching: by request id when OTEL carries one; else by the exact tuple
    (model, input, cache_read, cache_creation, output); else the same tuple
    without output. Each transcript request matches at most one OTEL event.

Only the standard library is used, so the hash of this file pins the method.
"""
from __future__ import annotations

import json
import os
import sys
from collections import defaultdict
from dataclasses import dataclass, field, asdict

# List prices, USD per million tokens: input, 5-min write, 1-hour write,
# cache read, output. Sources: Anthropic pricing as cached in the claude-api
# skill (2026-11-03); writes = 1.25x / 2x input. Haiku 5.5 read assumed 0.1x.
PRICES = {
    "claude-opus-5-5":   {"in": 4.00, "w5m": 5.00, "w1h": 8.00, "read": 0.20, "out": 20.00},
    "claude-fable-5-2":  {"in": 8.00, "w5m": 10.00, "w1h": 16.00, "read": 0.20, "out": 40.00},
    "claude-sonnet-5-5": {"in": 2.00, "w5m": 2.50, "w1h": 4.00, "read": 0.10, "out": 10.00},
    # Haiku 5.5: up to 100K prompt tokens; the long-prompt tier follows.
    "claude-haiku-5-5":  {"in": 0.10, "w5m": 0.125, "w1h": 0.20, "read": 0.01, "out": 0.50},
    "claude-haiku-5-5@long": {"in": 0.50, "w5m": 0.625, "w1h": 1.00, "read": 0.05, "out": 2.50},
}
HAIKU_LONG_PROMPT = 100_000
TOKEN_FIELDS = ("in", "w5m", "w1h", "read", "out")


def price_key(model: str, prompt_tokens: int = 0) -> str | None:
    """Map a model string ('claude-opus-5-5[1m]', 'claude-opus-5-5-2026...')
    to a PRICES key, or None when the model is not priced."""
    m = (model or "").lower()
    for key in ("claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5", "claude-haiku-5-5"):
        if m.startswith(key):
            if key == "claude-haiku-5-5" and prompt_tokens > HAIKU_LONG_PROMPT:
                return "claude-haiku-5-5@long"
            return key
    return None


@dataclass
class Req:
    """One billed request, in tokens. w_unsplit = writes with no TTL split."""
    rid: str
    model: str
    ts: str = ""
    source: str = "transcript"       # transcript | otel
    file: str = ""
    inp: int = 0
    read: int = 0
    w5m: int = 0
    w1h: int = 0
    w_unsplit: int = 0
    out: int = 0
    otel_id: str = ""

    @property
    def writes(self) -> int:
        return self.w5m + self.w1h + self.w_unsplit

    def tuple_full(self):
        return (base_model(self.model), self.inp, self.read, self.writes, self.out)

    def tuple_noout(self):
        return (base_model(self.model), self.inp, self.read, self.writes)


def base_model(model: str) -> str:
    return price_key(model) or (model or "").lower()


def _i(v) -> int:
    try:
        return int(v or 0)
    except (TypeError, ValueError):
        try:
            return int(float(v))
        except (TypeError, ValueError):
            return 0


# --------------------------------------------------------------------------
# Transcripts
# --------------------------------------------------------------------------

def iter_jsonl_files(root: str):
    for d, _dirs, files in os.walk(root):
        for f in sorted(files):
            if f.endswith(".jsonl"):
                yield os.path.join(d, f)


def read_transcripts(root: str) -> tuple[list[Req], dict]:
    """All requests in every transcript under root, deduplicated."""
    reqs: dict[str, Req] = {}
    stats = {"lines": 0, "bad_lines": 0, "assistant_usage_lines": 0,
             "synthetic_skipped": 0, "server_tool_use": 0, "fast_speed": 0}
    for path in iter_jsonl_files(root):
        rel = os.path.relpath(path, root)
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                stats["lines"] += 1
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    stats["bad_lines"] += 1
                    continue
                if not isinstance(row, dict) or row.get("type") != "assistant":
                    continue
                msg = row.get("message") or {}
                usage = msg.get("usage")
                if not isinstance(usage, dict):
                    continue
                model = msg.get("model") or ""
                if model == "<synthetic>" or row.get("isApiErrorMessage"):
                    stats["synthetic_skipped"] += 1
                    continue
                stats["assistant_usage_lines"] += 1
                rid = row.get("requestId") or msg.get("id") or f"{rel}:{stats['lines']}"
                split = usage.get("cache_creation") or {}
                total_w = _i(usage.get("cache_creation_input_tokens"))
                w5 = _i(split.get("ephemeral_5m_input_tokens"))
                w1 = _i(split.get("ephemeral_1h_input_tokens"))
                if w5 + w1 > total_w:          # trust the split, widen the total
                    total_w = w5 + w1
                stu = usage.get("server_tool_use") or {}
                if any(_i(v) for v in stu.values()) if isinstance(stu, dict) else False:
                    stats["server_tool_use"] += 1
                if str(usage.get("speed") or "").lower() == "fast":
                    stats["fast_speed"] += 1
                cand = Req(rid=rid, model=model, ts=row.get("timestamp") or "", file=rel,
                           inp=_i(usage.get("input_tokens")),
                           read=_i(usage.get("cache_read_input_tokens")),
                           w5m=w5, w1h=w1, w_unsplit=total_w - w5 - w1,
                           out=_i(usage.get("output_tokens")))
                prev = reqs.get(rid)
                if prev is None:
                    reqs[rid] = cand
                else:
                    for f in ("inp", "read", "w5m", "w1h", "w_unsplit", "out"):
                        setattr(prev, f, max(getattr(prev, f), getattr(cand, f)))
                    if cand.ts and (not prev.ts or cand.ts < prev.ts):
                        prev.ts = cand.ts
    return list(reqs.values()), stats


# --------------------------------------------------------------------------
# OTEL (OTLP/HTTP JSON log exports, one export body per line)
# --------------------------------------------------------------------------

def _anyvalue(v):
    if not isinstance(v, dict):
        return v
    for k in ("stringValue", "intValue", "doubleValue", "boolValue"):
        if k in v:
            return v[k]
    return None


def _attrs(lst) -> dict:
    out = {}
    for a in lst or []:
        if isinstance(a, dict) and "key" in a:
            out[a["key"]] = _anyvalue(a.get("value"))
    return out


def read_otel(path: str) -> list[Req]:
    """api_request events from the sink's JSONL file."""
    events: list[Req] = []
    if not path or not os.path.exists(path):
        return events
    n = 0
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                body = json.loads(line)
            except json.JSONDecodeError:
                continue
            for rl in body.get("resourceLogs", []) or []:
                for sl in rl.get("scopeLogs", []) or []:
                    for rec in sl.get("logRecords", []) or []:
                        at = _attrs(rec.get("attributes"))
                        name = at.get("event.name") or _anyvalue(rec.get("body")) or ""
                        if not str(name).endswith("api_request"):
                            continue
                        n += 1
                        rid = str(at.get("request_id") or at.get("request.id") or "")
                        w = _i(at.get("cache_creation_tokens"))
                        w5 = _i(at.get("cache_creation_5m_tokens"))
                        w1 = _i(at.get("cache_creation_1h_tokens"))
                        if w5 + w1 > w:
                            w = w5 + w1
                        events.append(Req(
                            rid=rid or f"otel:{n}", otel_id=rid, model=str(at.get("model") or ""),
                            ts=str(at.get("event.timestamp") or rec.get("timeUnixNano") or ""),
                            source="otel", inp=_i(at.get("input_tokens")),
                            read=_i(at.get("cache_read_tokens")), w5m=w5, w1h=w1,
                            w_unsplit=w - w5 - w1, out=_i(at.get("output_tokens"))))
    return events


def otel_only(transcript: list[Req], otel: list[Req]) -> tuple[list[Req], dict]:
    """OTEL events that match no transcript request (see module docstring)."""
    by_id = {r.rid: r for r in transcript}
    free_full = defaultdict(list)
    free_noout = defaultdict(list)
    used: set[str] = set()
    for r in transcript:
        free_full[r.tuple_full()].append(r.rid)
        free_noout[r.tuple_noout()].append(r.rid)

    def take(bucket, key):
        lst = bucket.get(key) or []
        while lst:
            rid = lst.pop()
            if rid not in used:
                used.add(rid)
                return rid
        return None

    unmatched_by_id, rest = [], []
    m = {"by_id": 0, "exact": 0, "no_output": 0, "unmatched": 0}
    for e in otel:
        if e.otel_id:
            if e.otel_id in by_id and e.otel_id not in used:
                used.add(e.otel_id)
                m["by_id"] += 1
            else:
                unmatched_by_id.append(e)
        else:
            rest.append(e)
    leftover = list(unmatched_by_id)
    second = []
    for e in rest:                       # exact tuples first, for every event
        if take(free_full, e.tuple_full()):
            m["exact"] += 1
        else:
            second.append(e)
    for e in second:
        if take(free_noout, e.tuple_noout()):
            m["no_output"] += 1
        else:
            leftover.append(e)
    m["unmatched"] = len(leftover)
    return leftover, m


# --------------------------------------------------------------------------
# Pricing
# --------------------------------------------------------------------------

def tokens_of(r: Req, arm: str) -> dict:
    """Token buckets of one request, with unsplit writes assigned per arm."""
    unsplit_to = "w1h" if arm.upper() == "B" else "w5m"
    t = {"in": r.inp, "w5m": r.w5m, "w1h": r.w1h, "read": r.read, "out": r.out}
    t[unsplit_to] += r.w_unsplit
    return t


def cost_of(tokens: dict, key: str) -> float:
    p = PRICES[key]
    return sum(tokens[f] * p[f] for f in TOKEN_FIELDS) / 1_000_000


def summarize(transcript: list[Req], extra: list[Req], arm: str,
              pinned_model: str = "claude-opus-5-5", reprice_as: str | None = None) -> dict:
    """Totals for one session. reprice_as prices the pinned model's requests
    at another model's list price (e.g. 'claude-fable-5-2' for the Fable
    view); helper requests on other models keep their own price. A request
    on an unpriced model is listed in 'unpriced_requests' and not costed."""
    by_bucket = {f: 0 for f in TOKEN_FIELDS}
    cost_bucket = {f: 0.0 for f in TOKEN_FIELDS}
    per_model = defaultdict(lambda: {"requests": 0, "cost": 0.0})
    unpriced = []
    offpin = 0
    total = 0.0
    otel_cost = 0.0
    for r in list(transcript) + list(extra):
        t = tokens_of(r, arm)
        prompt = t["in"] + t["w5m"] + t["w1h"] + t["read"]
        on_pin = base_model(r.model) == base_model(pinned_model)
        key = reprice_as if (reprice_as and on_pin) else price_key(r.model, prompt)
        if base_model(r.model) != base_model(pinned_model) and r.source == "transcript":
            offpin += 1
        if key is None:
            unpriced.append({"rid": r.rid, "model": r.model})
            continue
        c = cost_of(t, key)
        total += c
        if r.source == "otel":
            otel_cost += c
        pm = per_model[base_model(r.model)]
        pm["requests"] += 1
        pm["cost"] += c
        for f in TOKEN_FIELDS:
            by_bucket[f] += t[f]
            cost_bucket[f] += t[f] * PRICES[key][f] / 1_000_000
    first = sorted([r for r in transcript if r.ts], key=lambda r: r.ts)
    return {
        "arm": arm.upper(),
        "priced_as": reprice_as or "own-model",
        "cost_usd": round(total, 6),
        "tokens": by_bucket,
        "cost_by_bucket": {k: round(v, 6) for k, v in cost_bucket.items()},
        "requests_transcript": len(transcript),
        "requests_otel_only": len(extra),
        "otel_only_cost_usd": round(otel_cost, 6),
        "otel_only_share": round(otel_cost / total, 6) if total else 0.0,
        "per_model": {k: {"requests": v["requests"], "cost": round(v["cost"], 6)}
                      for k, v in sorted(per_model.items())},
        "offpin_transcript_requests": offpin,
        "unpriced_requests": unpriced,
        "unsplit_write_tokens": sum(r.w_unsplit for r in transcript),
        "first_request_cache_read": first[0].read if first else None,
        "first_request_cache_write": first[0].writes if first else None,
    }


def session_usage(projects_root: str, otel_path: str | None, arm: str,
                  pinned_model: str = "claude-opus-5-5") -> dict:
    tr, stats = read_transcripts(projects_root)
    ot = read_otel(otel_path) if otel_path else []
    extra, match = otel_only(tr, ot)
    s = summarize(tr, extra, arm, pinned_model)
    s["fable_view"] = summarize(tr, extra, arm, pinned_model, reprice_as="claude-fable-5-2")["cost_usd"]
    s["otel_events"] = len(ot)
    s["otel_match"] = match
    s["transcript_stats"] = stats
    s["otel_only_detail"] = [asdict(r) for r in extra]
    return s


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("projects_root", help="harvested ~/.claude/projects copy")
    ap.add_argument("--otel", help="otel sink JSONL")
    ap.add_argument("--arm", required=True, choices=["A", "B", "a", "b"])
    ap.add_argument("--pinned-model", default="claude-opus-5-5")
    a = ap.parse_args(argv)
    json.dump(session_usage(a.projects_root, a.otel, a.arm, a.pinned_model), sys.stdout, indent=1)
    print()


if __name__ == "__main__":
    main()
