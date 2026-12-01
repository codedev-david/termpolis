# Hotfix 1.63.1 fix round 2 re-review (fefba4c0..40261b51)

Read-only review. No tests were run (reasoned from the diff and the code at 40261b51).

Verdicts: spec PASS, quality PASS. Critical 0, Important 0, Minor 3.

## 1. e2e changes (e2e/compaction-reprime.spec.ts)
- The removed lines are only the env line (replaced by one that adds TERMPOLIS_TEST_AGENT_HOME) and the afterAll cleanup (now also removes the scratch home). No assertion was weakened, no timeout raised, no retry added. The first test (hook off) keeps its paste assertion and the Reprime2 bare-shell control keeps its zero-paste assertion.
- TERMPOLIS_TEST_AGENT_HOME is honoured by agentIntegrationManager.ts:112 (and the other agent-folder readers), so the hook switch stays inside the spec's own home.
- Precondition test waits for the tour's answer (consent != null, 5 s poll) before switching the hook off, then asserts `{connected:true, primerHook:false}`. Sound.
- Hook-on case (spec lines ~186-206): it is the same flow as test 1 (real node process, same injected "claude code v1.0 starting" text, 1.2 s detection wait, same compaction marker) and waits max(12 s, rePrimeMs*2+3 s), which is longer than test 1 needed. The guard (useAutoPrimer.ts:415, `loadsMemoryItself`) is the first check in reprimeAfterCompaction and reads status live on every call (no cache), so flipping the hook on just before the terminal is created is seen. Test 1 in the same serial describe is the positive control, so the zero-paste result is not trivial.

## 2. Product rule (src/renderer/src/hooks/useAutoPrimer.ts)
- `claudeHookLoadsMemory` now returns false for no bridge, `!success`, missing data and throw; true only for `connected===true && primerHook===true`. One function serves both the launch prime (line 533, 504) and the compaction re-prime (line 695), so they are consistent. Comment matches main's "ledger unreadable means not connected".
- Unit tests (tests/components/useAutoPrimer.test.tsx ~2260-2320): missing bridge, `{success:false}`, `{success:true}` without data, null, throw all assert false; plus a launch with a failing read types the pointer, and a compaction with a failing read re-primes. Each failed-read shape is covered.
- Healthy install: main IPC (index.ts:3287) returns `ok(getAgentIntegrationStatus())`, which never throws (catch returns a well-formed `connected:false` object). The preload exposes the call (preload/index.ts:294). So a hook-connected user always gets success+data with connected/primerHook true and nothing is typed. The pointer returns only on a real failure (IPC gone, ledger unreadable), where a duplicate is the accepted cost.

## 3. Cherry-pick 40261b51 (e2e/git-dot.spec.ts)
- Test-only: one file, +19/-4, adds an `everyDot` selector and a serial describe configure. `data-testid^="git-dot-"` and the existing `anyDot` helper are already in the file at fefba4c0, so the paths and helpers exist on the v1.63.0 base. Serial mode is not a retry increase.

## 4. Constraints
- Renderer diff contains no .at, findLast, replaceAll or Intl.Segmenter. No user-facing string changed (comment-only plus the boolean flips). No main-process change, so no new *Sync calls.

## Findings
- Minor, e2e/compaction-reprime.spec.ts:~186-206: the hook-on case asserts only the absence of a paste; nothing positive shows the guard (rather than a missed marker) was the reason. Test 1 as control covers this in practice.
- Minor, e2e/compaction-reprime.spec.ts:~150-160: if the tour's answer never arrives within 5 s the poll falls through (it only logs), and a late tour answer could switch the hook back on. Soaks show consent granted every time.
- Minor, tests/components/useAutoPrimer.test.tsx ~2270: the missing-bridge case relies on `mockApi()` omitting the status function; an explicit `delete` would make the intent obvious.
