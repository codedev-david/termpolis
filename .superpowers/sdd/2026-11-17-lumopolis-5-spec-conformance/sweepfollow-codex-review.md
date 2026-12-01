# sweepfollow 3bfb9ef2 — Codex review on david-linux (job d07a14d72cfc13ab-faf3258416f6), 2026-11-26
Verdict: land after fixes.
1 MAJOR codeGraph.ts:461 rebuild awaiting an old read overwrites a newer watcher edit / resurrects a deleted file (reproduced). Tests only edit paths outside the rebuild's list or already processed.
2 MAJOR codeGraph.ts:426 overlapping rebuilds publish in completion order; an older snapshot can replace a newer one (reproduced; existing overlap test finishes in start order).
3 minor codeGraph.ts:408/503 two first builds both pick the empty live graph -> union of file lists; incremental pass removes a file's symbols before awaiting replacement, edges rebuilt only at batch end (partial state visible).
4 minor codeGraph.ts:567 overlapping persistence share one temp filename (pre-existing); rename failure swallowed.
5 minor codeGraphSweepGate.test.ts:90 (void pause() mutant stays green), codeGraphAside.test.ts:137 (removing set?.delete(target) stays green); exception-triggered full sweep unguarded.
6 nit index.ts:2935, sweepPause.ts:17, typingQuiet.ts:3 comments overstate (first 15 files before first pause; cap; SHED during typing wait; world snapshot comment stale).
N1 done; N3 done; N2 incomplete; N4 incomplete.
Tests on Linux: 703 pass, 1 fail (codeGraphSweepGate.test.ts:121 git init EPERM in Codex sandbox — environment, not code). Text-reading tests all pass.
