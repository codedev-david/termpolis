# Open flakes on main (lead list, started 2026-11-30)

Each one is fixed before 2.0, or pinned as a known limit with its cause. A package that touches the code an entry times reports it on its own head.

| # | Test | OS | Seen | Failure | Owner / status |
|---|---|---|---|---|---|
| OF-1 | claudeNotesStore, mnemeReflexStore, primerSameNameStore (:35), claudeNotesShare (:251) and primerOrderStore (:61) tests, teardown | macOS, Ubuntu | earlier rounds; FLAKES 3-OS run 46469279591 at 9a93065d (primerSameNameStore on Ubuntu, claudeNotesShare on macOS); FLAKES item 4 suite run 46600268786 at 9594d214 (primerOrderStore on Ubuntu; item 4 touches none of these files) | ENOTEMPTY when the temp dir is removed. Writers (FLAKES, 2026-12-01): correctMemory's offMainFiles.append of memory-corrections.jsonl and memoryWrite's auditMemory append of memory-audit.jsonl, both on the thread pool; resetMemoryCorrections() and swarmMemory _resetForTests() returned before they landed | FLAKES R12, branch t10/flakes-r12-of1: red 2b31a90b, fix fe293feb (offMainFiles.idleUnder; both resets await it; the 7 teardowns await the resets). Gates pending |
| OF-2 | e2e/world-responsive.spec.ts:1332 "dragging the pane divider with a line card open stays smooth", :1471 `resizeWorstMs < 16` | macOS, Ubuntu, Windows | run 46371593575 copy 3 attempt 1 (macOS, main a7c5d3eb + diag); CI-1 46554326979 (ubuntu, 265 ms frame); Windows soaks | Cause (DRAG, accepted by the lead): at 2350c23d the drag outgrows a batch, dropBatch disposes its material and the same-key program is rebuilt mid-drag (the long tasks). On the A2.1 head (cb441b5b, keepers + retiredMats) the drag builds 0 programs: ubuntu 10/10 copies, Windows 6/6, macOS 5/5 (run 46597158064, 2026-12-01) | Closes when A2.1 and DRAG 5c land (5c = createProgram count 0 across the drag in this e2e, red at 2350c23d, green on A2.1). Remaining drag stalls are DRAG's, not this entry: settle-fit setSize during the drag (macOS 31-756 ms, Windows 70-273 ms), setTier's ratio change, the step to Flat (8 programs, 695 builds) |

OF-2 data (A2.1 perf split, 2026-11-30): worst resize per copy, main 3.2, 6.9, 64.2, 4.3, 3.2, 12.6, 1.6, 1.8, 3.7 ms; A2.1 head 17.5, 0.3, 1.6, 0.7, 2.9, 1.2, 0.9, 0.5 ms. Head copy 1's 17.5 ms was 5.3 ms of its own thread time, the rest waiting. So the gate times wall clock, preemption included. Fix direction (not yet assigned): gate on the resize's own work (thread time, or a count or p90 over the 41 moves), not a single wall-clock max.

OF-3 (release-blocking until explained, 2026-11-30): e2e/world-platform.spec.ts:254 test 1 "the palette opens a project under a path with spaces", e2e-lumopolis-macos in PR #55 Tests 46389693860 (FLAKES eb08a2fc, job 141750110166). The pane stayed on `world-view-opening` (WorldPaneBoundary's Suspense fallback while the lazy Lumopolis chunk loads) for 60 s, on the first try and on the retry. The same src and e2e passed at e688d102 (run 46380922381), so FLAKES didn't cause it. Asked of FLAKES: the trace evidence (console, the chunk request's state, any path-with-spaces link) and whether the boundary has an error-and-retry state for a rejected or hung import. If it shows only the spinner, that is a product gap and gets its own package.

OF-3 data (OPENHANG, 2026-11-30): world-platform test 1 click-to-pane across 8 recent Tests runs (32 samples): ubuntu worst 1448 ms, Windows worst 394 ms, macOS 1077-3353 ms in 7 runs, but 34842 ms in 46380922381 (the e688d102 run that PASSED). So the macOS stall recurs and sometimes finishes inside the 60 s wait. Owner: OPENHANG (openhang-brief.md): a slow state at 10 s with a real fresh Try again, evidence logging, and a 60-copy macOS soak counting any first open over 10 s as a reproduction.

## OF-4: worldAcceptance moves with one import edge in src/ (lead, 2026-11-30)
- Found by PRC2: worldAcceptance passes at 95c93213 (run 46408398656) and fails at d9fad22d (46408410231). The only src change between them is winJob.ts gaining `import ./appLog`, and two tests fail: the "ipc" building has codeGraph.ts at 7/24 own, and the code-graph building is no longer named after a code file.
- PRC2 avoided it by logging through console.warn (captureConsole mirrors it to the main log). Accepted for PRC2 alone; it does not close this item.
- Why it matters: every package that lands changes src imports, and worldAcceptance must be green on final main. One edge flipping a building's name means either the clustering/naming is unstable (a product issue: Lumopolis should not rename a district because one file gained a logger import), or the test pins a brittle exact outcome on a moving fixture (the real repo).
- To do: (1) find which step flips: cluster membership, the own-ratio threshold, or the naming rule, using the two shas above; (2) rule product vs test; (3) if product, make naming stable under a single low-weight edge (with a test that adds one hub import and asserts the names hold); if test, assert the property the spec asks for, not this repo's exact split. Never loosen a spec property to pass.
- Owner: to be assigned (next free package agent).

## BACKFILL input (FLAKES R12 item 4, lead ruling b, 2026-12-01)

- Source: run 46600264659 (Windows, full suite, at 9594d214), coverage-final.json. These are the root src files that item 4's include brings into the gate for the first time. mobile/src and relay/src are left out (ruling a: those apps have their own 100% gates).
- There are 33 root files. 18 are fully covered. The 15 below have gaps: 238 uncovered lines and 213 uncovered branches in total. These gaps are accepted as measured, and thresholds never go down. The BACKFILL package takes them from here, not item 4.
- Counts are covered/total, with lines counted the same way changedcov counts them (statement start lines).

| File | Lines | Branches |
|---|---|---|
| `src/renderer/src/App.tsx` | 389/590 | 290/452 |
| `src/renderer/src/hooks/useSessionRecording.ts` | 0/21 | 0/8 |
| `src/renderer/src/main.tsx` | 0/9 | 0/2 |
| `src/renderer/src/hooks/useRedundancyFindings.ts` | 37/39 | 21/29 |
| `src/renderer/src/hooks/useLiveContextPressure.ts` | 36/37 | 21/27 |
| `src/renderer/src/hooks/useActivityFeed.ts` | 19/20 | 9/12 |
| `src/renderer/src/hooks/useAutoCodeIndex.ts` | 50/51 | 37/40 |
| `src/renderer/src/components/TitleBar/constants.ts` | 0/1 | 0/0 |
| `src/renderer/src/installMediaGuard.ts` | 0/1 | 0/0 |
| `src/renderer/src/hooks/useVoiceInput.ts` | 242/242 | 105/116 |
| `src/renderer/src/hooks/useEfficiencyReport.ts` | 29/29 | 16/21 |
| `src/renderer/src/hooks/useAutoPrimer.ts` | 223/223 | 221/223 |
| `src/renderer/src/corrections/correctionEngine.ts` | 10/10 | 9/10 |
| `src/renderer/src/corrections/rules/commandNotFound.ts` | 26/26 | 15/16 |
| `src/renderer/src/corrections/rules/extractSuggestion.ts` | 32/32 | 19/20 |
