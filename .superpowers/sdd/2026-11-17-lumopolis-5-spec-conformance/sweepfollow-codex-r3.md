# Codex re-review of b8ecec16 (job d07a14d72cfc13ab-94480d201703)
Original 1-5: all FIXED (5: 10/10 standalone).
New:
- MEDIUM codeGraph.ts:465/:597 — batch starting during a rebuild's DISCOVERY: hold listing, batch reads a.ts, stalls on b.ts, listing returns without deleted a.ts; batch writes buffered a.ts into aside graph; rebuild publishes with a.ts.
- MEDIUM codeGraph.ts:509/:603 — stale edit mark: at a yield before f19.ts a successful batch marks it edited; a second batch gets EBUSY and removes it from both graphs, mark remains; sweep skips f19 and publishes without it.
- MEDIUM codeGraph.ts:444 / index.ts:2782 — REGRESSION: queued older A build sets activeKey back to A when it starts, after a B build completed; B's symbols vanish from unkeyed search. Previous round set activeKey at invocation.
- LOW codeGraph.ts:445 / index.ts:2775 — backlog uncapped, no coalescing: 50 same-project requests -> 50 listings.
Tests: 726 pass, 2 env EPERM. Probes passed: lock released after exceptions, progress through overlapping pauses, batch gets through ahead of 50 queued builds.
Verdict: blocks approval (deletion race + activeKey regression).
