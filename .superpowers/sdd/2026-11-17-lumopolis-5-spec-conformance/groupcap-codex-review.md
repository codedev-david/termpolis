# GROUPCAP Codex Round 1 (david-linux job d07a14d72cfc13ab-5eaf6d7f2287, d4550376) — HOLD
- MAJOR group.ts:957/:987: a part-less target always "keeps its part" and that beats density. 59 nine-file parts + 59 seven-file modules (2 links to own part, 1 to a shared 12-file part-less building): main max 16 files; branch sends all 59 modules to the shared building -> 425 files, no dominant part. Order-independent. Probe /tmp/gc1/tests/probe/groupcap.test.ts.
- MAJOR stageCache.ts:29 requires a cache version bump on grouping rule change; still v9; compile.ts:1065 reuses cached grouping on same structure hash -> upgraded projects keep main's grouping. Probe /tmp/gc1/tests/probe/repo.test.ts.
- MINOR group.ts:993: unlinked source falls back to path order and can dilute a part (3/9 -> 3/10) while a part-less building is available (same as main) - describe the limit.
- MINOR group.ts:1028: redirecting changes the heap key so realized merge order can change (description says order unchanged).
- Repo: part-less buildings 40 -> 33; code graph 7/13 main, 7/20 branch. Largest: branch swarmdashboard 43 vs main worldask 34.
- Mutants #5, #17 confirmed equivalent. 101 tests pass.

## Round 2 (Codex, job d07a14d72cfc13ab-b9fbde417c35, c0e4b994) — HOLD
R1 magnet now 16 on both refs; v9 cache rejected; 297 pass. Part-less 40 -> 33 on repo.
- MAJOR group.ts:1010: 13 seven-file modules, 5 links to own 12-file domain (C), 4 to shared 16-file service (B), 1 to a 30-file adapter part (A) -> A excludes C, B wins on density -> service 107 part-less (main 16, max 30). Probe /tmp/gc2/tests/probe/groupcap.test.ts:62.
- MAJOR group.ts:979: modules with 2 links own 12-file domain, 1 to shared 42-file platform family -> 12 modules into platform, 126 files (main 42).
- MINOR group.ts:926: adding an unlinked file next to a 16-file cluster renames a building with unchanged members/id (detail0File -> codeFile0); an import edit in another district flips codeAlpha -> codeBeta. Probes :127, :93.
- MINOR group.ts:1148: case-only rename CodeBeta flips a name tie via path order. Probe :113.

## Round 3 (Codex, job d07a14d72cfc13ab-942e035e0342, 143567b9) — LAND AFTER FIXES
Both R2 snowballs fixed by the 3x floor; R2 naming repros (external import, case-only) fixed; order-independent; repo snapshot 34 vs 34.
- MAJOR group.ts:1046 — ten 7-file modules, 3 links to own 12-file domain, enough links to a shared 36-file platform to stay >= 1/3 density as it grows -> all join: largest 36 main vs 106 branch (42-file platform + 4 links: 42 vs 112; 37-file + 3 links: 37 both). Probe /tmp/gc3/tests/probe/round3.test.ts:37.
- MAJOR group.ts:1048 — thirteen 7-file modules, 5 links own 12-file domain, 4 to 28-file adapter, 5 to 16-file service: adapter clears floor and excludes domain, service wins, 2 links/earlier module sustain density -> 28 main vs 107 branch (service 16 -> 107). Probe :54.
- MINOR group.ts:1193 — unlinked 17th file flips apple -> zebraAa (main keeps apple); id and 16 members unchanged. Codex: acceptable as a known release limit.
- Vitest focused 318 pass / 5 files.

## Round 4 (Codex, job d07a14d72cfc13ab-bbc3671694f5, d3d1ea28) — HOLD
- MAJOR group.ts:1161: at cap 60, adding src/z/ballastFile14.ts (importing ./ballastFile0) raises the plain ceiling 14 -> 15 and turns the whole-map fallback off. An incremental compile then changes membership in 51/60 buildings, replaces 25 ids, renames 26 buildings whose ids survive, and moves 329 existing files to another building id. On main: 1 building's membership changes, 1 name changes, all ids survive. Removing the file flips it back. Probe /tmp/gc4/tests/probe/constructed.test.ts:50.
- MAJOR group.ts:1253: when the fallback picks the plain membership, partOf still reads sizes and part counts from the discarded run; restoring the plain run's state changes 25 names (code0File0 -> alpha0x0File). planCap:true has the same mismatch, so comparing against it hides the bug. Probe :57.
- No ceiling breach and no order dependence in 400 seeds; the ballast cases keep their assertions; .d.ts naming passes. worldGroup 119/119.

## Round 5 (Codex, job d07a14d72cfc13ab-371834d688bd, 7ae62999) — HOLD
- MAJOR group.ts:1083, gate (b): the map-wide ceiling admits pass-overs; adding src/z/ballastFile10.ts raises it 10 -> 11 and unlocks 29 pass-overs -> 59/60 buildings change on the branch vs 1 on main (bound 4); removal same. Worst constructed ratio 59x. Probe /tmp/gc5/tests/probe/ceiling.test.ts:46.
- MAJOR group.ts:1112, gate (a): a later ordinary merge grows a receiver 11 -> 15 after a legal pass-over; main max 11 -> +36.4%. Probe :68.
- R4 ballastFile14 edit now 1 building on both; ids kept; naming per run OK; order-independent (400 seeds + fixtures). 134/134.
