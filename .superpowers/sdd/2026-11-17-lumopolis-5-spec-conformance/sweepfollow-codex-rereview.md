# sweepfollow 06419179 — Codex re-review (david-linux job d07a14d72cfc13ab-d91bfa8d0bd2), 2026-11-26
Verdict: land after fixes. Tests: 717 pass, 2 fail (sandbox git EPERM only).
Orig 1 PARTIAL — MAJOR residual codeGraph.ts:423: build record registered after discovery; a file the watcher indexes during listing is dropped (reproduced both rounds). [= Opus I1]
Orig 2 PARTIAL — MAJOR residual codeGraph.ts:437: generation assigned after listing; an older invocation whose listing returns after a newer one published gets the higher generation and replaces it (reproduced).
Orig 3 fixed; 4 fixed (rename failure injected, queue drained); 5 fixed; 6 fixed.
NEW MAJOR codeGraph.ts:557: watcher batch reads a.ts, waits on b.ts; independent full sweep publishes a graph without deleted a.ts; batch resumes and writes buffered a.ts into new live graph -> resurrected. (index.ts:2758 full-build caller is not serialized with watcher :2961.)
NEW MAJOR codeGraph.ts:427: empty-listing sweep captures first build's empty graph; second build publishes populated; guard checks old object -> empty graph published over populated (passed on 3bfb9ef2, fails on 06419179). [= Opus P3, regression]
NEW minor codeGraphSweepGate.test.ts:107: test assumes 10 setImmediate turns reach file 16; failed alone once (parser init) -> FLAKY, must wait on a condition.
