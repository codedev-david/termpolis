# Review: f294a458 (batch/sweeppause), "a code-graph sweep stands aside while someone types"

Reviewed 2026-11-26 against parent 3d2c6cd1, in a throwaway worktree at f294a458. The worktree has been removed, with its junction removed first. Main's node_modules is intact.

## Verdict: APPROVE

There are no blockers. The change is small and correct, and it fails open. Every wait is capped and its timers are unref'd. The tests are deterministic and pin the behaviour: five mutants, all red. The commit message's CPU claim is backed by typeflake-report.md.

The non-blockers below are worth a follow-up. N1 is the important one: two other code-graph paths on main's thread still have no gate at all.

## Equivalence (item 5): confirmed

- `git diff 307485ac f294a458 -- src/`: only the comment block in `src/main/sweepPause.ts` lines 9-14 changed. The text about the "two thirds of a core / 60-70 ms" was replaced with the measured CPU cut and "did not make the p95 steady". No code changed.
- `git diff 307485ac f294a458 -- tests/`: only the header comment of `tests/electron/sweepPause.test.ts` and its single wait changed (lines 99-102, from a 200-turn setImmediate loop to `vi.waitFor`).
- `e2e/world-view.spec.ts`: the soaked branch also had comment-only edits at lines 46-50 and 63-66. f294a458 drops them, so it does not touch e2e. That makes no difference to the soaks.
- 3d2c6cd1 is the merge-base of both branches. The soaked app code is therefore byte-identical to what lands.

## Checks run (worktree at f294a458)

| check | result |
|---|---|
| vitest `sweepPause.test.ts` and `codeGraphSweepGate.test.ts`, with coverage on sweepPause.ts | 14/14 passed; sweepPause.ts **100%** statements 2/2, branches 5/5, functions 1/1, lines 2/2 |
| vitest `mainIpcMemory.test.ts`, run alone | 374/374 passed |
| `sweepPause.test.ts` run 5 times while `npm run typecheck` and `npm run lint` ran in parallel (the load that broke the old 200-turn wait) | 5 of 5 green |
| `npm run typecheck` (node, web, test) | exit 0 |
| `npm run lint` | exit 0, 0 errors; index.ts has 145 warnings both before and after, so none are new |

## Mutants (run against all three touched test files, 388 tests)

| # | mutant | result |
|---|---|---|
| M1 (author's) | sweepPause no longer waits for the typing gate | **RED**, 4 failed: two real-gate tests, the order test, and the buildCodeGraph integration test (fails at its 15 s waitFor) |
| M2 (author's) | both index.ts call sites wired back to `pause: () => whenNotShed()` | **RED**, 4 failed: two static tests in codeGraphSweepGate, and two handler tests in mainIpcMemory (`pause()` resolves `false`, not `undefined`) |
| M3 (mine) | typing wait called but not awaited (`void whenTypingQuiet()`) | **RED**, 3 failed: two real-gate tests, plus the integration test after 89 ms |
| M4 (mine) | order swapped (typing gate first, then governor) | **RED**, 1 failed: "asks the governor first..." |
| M5 (mine) | only `buildGraphFor` (the world's background index) reverted to the governor alone | **RED**, 2 failed: "every buildCodeGraph call..." and "an unindexed root compiles from the host snapshot..." |

## 1. Correctness of the gate

**Starvation: bounded, so no ceiling is needed.**
- `whenTypingQuiet` caps each wait at 2 s (`typingQuiet.ts:61-71`). After the cap, one slice of 16 files goes ahead, and then the gate is asked again (`codeGraph.ts:398-403`).
- Under typing that never stops, the sweep therefore slows to about 16 files every 2 s. It never stops. A 2,040-file project would take about 4 minutes instead of about 3 s. Real typing has gaps of more than 500 ms, so in practice it is much less.
- The governor's cap is separate, up to 120 s for each boundary (`loopGovernor.ts:181`). That was already the case before this commit.
- An agent streaming output into a terminal does not count as typing. `noteTyping` runs only on terminal **writes** (`index.ts:1305`, `handleTerminalWrite`), not on PTY output.
- Programmatic writes do count as typing: MCP `write_to_terminal`, swarm and switch writes, and xterm query answers. They are bursty, not continuous, and the cap bounds them anyway.
- I find this acceptable, and it is the same trade-off the ingest and the indexer already make.

**Shutdown and cancellation: no leak.**
- Both waits use unref'd timers: `typingQuiet.ts:42-43` and `loopGovernor.ts:199-200`. `whenNotShed` unsubscribes its listener when it finishes (`loopGovernor.ts:194-198`). A sweep held at quit therefore keeps nothing alive.
- `persistCodeGraph` runs only after a sweep completes (`codeGraph.ts:415`). A sweep cut off mid-way by quit leaves the previous on-disk graph untouched.
- No sweep can be cancelled when its project closes, but that was already the case. The hold only makes a stale sweep live longer.

**Agreement with the ingest and the indexer: same gate, but a different order.**
- The ingest runtime waits for typing first, then the governor (`ingestRuntime.ts:129-132`). The indexer uses typing only (`index.ts:5467`).
- sweepPause waits for the governor first, then typing (`sweepPause.ts:28-29`). See N3.

**Code on main's thread still unguarded:** see N1.

## Blockers

None.

## Non-blockers

**N1. Two other code-graph paths on main's thread still have no gate.** This was already the case before this commit and is outside the commit's stated scope, but the subject line ("a code-graph sweep stands aside") reads wider than the change.
- `codeGraph.ts:344-349` `reindexRepoGraph` calls `buildCodeGraph` with **no `pause`**: neither the governor nor the typing gate.
  - It is the full re-sweep fallback in `reindexWatchedChange` (`codeGraph.ts:477-495`), which the repo watcher calls (`index.ts:2965`). It fires on a watch event with no file names, or when the incremental pass throws.
  - That is the same whole-repo tree-sitter sweep this commit gates, and it can arrive while the user types.
- `codeGraph.ts:443-470` `reindexPaths` (the incremental pass) yields but never pauses. A branch switch or a big agent edit can hand it hundreds of files.
- The static guard (`codeGraphSweepGate.test.ts:101-106`) only scans index.ts, so it cannot see the call in codeGraph.ts.
- **Suggested follow-up:** thread a `pause` through `reindexWatchedChange` / `reindexRepoGraph`, from index.ts:2965 `() => sweepPause()`, and extend the static test to codeGraph.ts. Alternatively, qualify the subject as "main's background index sweep".

**N2. Holding the sweep keeps the graph incomplete for longer.**
- `buildCodeGraphImpl` wipes the project's graph before it refills it (`codeGraph.ts:391`). While a held sweep runs, `code_explore` / `code_callers` and similar tools answer from a partial graph.
- That window used to be about 3 s. Under steady typing it can now be minutes.
- The world's first map is protected by `graphSweeping`. The MCP code tools are not.
- This is not new behaviour, only a longer window, but the commit and comments don't mention it.
- Two cheap fixes:
  - build into a fresh state and swap it in at the end;
  - or note it in sweepPause.ts.

**N3. The gate order differs from the ingest, with no reason given.**
- `sweepPause.ts:28-29`: governor, then typing. `ingestRuntime.ts:130-131`: typing, then governor.
- sweepPause's order is arguably the better one, because typing is checked last, closest to the work, after a governor wait that can last up to 120 s.
- But the comment at `sweepPause.ts:7` says this is "the rule the conversation ingest and the indexer's passes already keep". That is true of the 500 ms / 2 s rule, not of the order.
- `sweepPause.test.ts:79` pins the order without saying why.
- Fix: add one line of rationale, or make the two match.

**N4. Comments made stale by this change and left untouched:**
- `codeGraph.ts:297-298`: the `CodeGraphDeps.pause` doc still says it is "the loop governor's whenNotShed".
- `index.ts:2756`: the `buildGraphFor` doc says "(async reads, paused while the app sheds load)" and does not mention typing.
- `index.ts:1305` and `typingQuiet.ts:3`: both still list only "conversation ingest, the indexer" as the work that stands aside for typing.
- `codeGraphSweepGate.test.ts:6-8`: the header still says the static check is about "the governor" alone.

**N5. Test brittleness. Minor, and none of it can flake.**
- The static regexes (`codeGraphSweepGate.test.ts:99,104`) reject an equivalent `pause: sweepPause`.
- The `mainIpcMemory.test.ts:1155` and `:4275` assertions (`resolves.toBeUndefined()`) tell sweepPause apart from whenNotShed only because whenNotShed returns `false`. `async () => {}` would also pass them. Together with the static test that is enough.
- If the integration test fails, it leaves its sweep pending forever (`sweepPause.test.ts:97`, `quiet` never called). That is harmless in a failing run.

**N6. `SweepPauseDeps` (`sweepPause.ts:21-24`) is a test-only seam with no doc line saying so.** Add `/** Test seam */`, like `resetTypingQuiet`.

**N7. Landing risk, not a code issue.**
- typeflake-report.md (final-soak section) says the world-responsive divider-drag failures at 307485ac (ubuntu 45900285688, both attempts, and windows 45900270802) were not shown to be independent of this change: "the sweep now runs later when keys arrive".
- Consider one baseline soak of that spec at 3d2c6cd1 before or right after landing, so that a later red is not blamed on, or hidden by, this commit.

## 2. The tests

- **Deterministic.** The real-gate tests use fake timers and step to exact boundaries: QUIET_MS - 1 and then +1, and the 2 s cap in 100 ms steps (`sweepPause.test.ts:38-63`).
  - The "nothing is pending" test also asserts `vi.getTimerCount() === 0`.
  - The only fixed count is the "parsed stays the same over 20 setImmediate turns" check (`:104-105`). It can only pass falsely, never fail falsely, and M3 shows it does catch a gate that does not hold.
- **The waitFor change is principled.**
  - The old 200-turn loop counted event-loop turns while the asynchronous WASM parser loaded on the threadpool. A turn count is no bound on time, so the loop ran out under load.
  - `vi.waitFor(..., { timeout: 15_000, interval: 5 })` (`:102`) waits on a pure condition (`asked === 1`), stays well under the 30 s `testTimeout` in vitest.config, and has precedent in `claudeSessionWatcher.test.ts:96`.
  - The only cost is that a broken gate fails after 15 s instead of at once (M1).

## 3. Code quality

- Names are clear, and sweepPause.ts is 30 lines with no dead code.
- The comments in sweepPause.ts are true and plain:
  - "every 16 files" matches YIELD_EVERY;
  - "a terminal opened in a repository starts one too" matches useAutoCodeIndex calling memory:ingest-code;
  - "a throw from either is ignored" matches `codeGraph.ts:402`.
- One wording point: "the governor never sees a starved loop" (`sweepPause.ts:12`) is measured in test 5, where main's timer p95 was 2-8 ms. "Did not see" would be safer than "never sees".

## 4. Claims against the data

- The commit message says "about 17-27% to 6-13% of the machine". typeflake-report.md supports this:
  - 16 pre-fix attempts at 17-27%;
  - the fix soak at 2d74062c at 8-13%;
  - the final soaks at 307485ac at 6-9%.
- The control mutant (d58d9db6) sat at 20-27%.
- The message does not claim a fix for test 5. The sweepPause.ts comment says outright that the change did not make the p95 steady.
- The only overreach is that the subject's general wording, "a code-graph sweep", is wider than the two call sites it changes. See N1.
