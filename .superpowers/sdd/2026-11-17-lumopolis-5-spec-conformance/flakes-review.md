# FLAKES review

## Round 1 (Opus, 98cb0a4c)

**Verdict: LAND AFTER FIXES.** F1 is required: it is small and breaks an invariant that WorldView states. F2 is strongly recommended: it is cheap, and without it the give-way does not do what its commit says. L1 is a test gap. The rest are notes.

How this was checked:
- Read `git diff 5b30f0ff 98cb0a4c` and the renderer and host code around it.
- Ran the package's 12 test files from a scratch extract: 891 of 891 pass.
- Ran 11 hand mutants: 10 caught, 1 survived (L1).
- Measured the give-way with a scratch harness that mirrors worldHost's readSource wrapper over `eachLimit(READ_CONCURRENCY=32)`.
- Repo rules: no `*Sync` call or `.at(` was added, and no user-facing string changed (comments only).

### F1 (MEDIUM): a paced progress event arrives after the run has ended, so a failed or stopped run shows as still going
`src/main/world/progressPace.ts:33-41`, `src/main/world/ipc.ts:412-419`. Renderer: `WorldView.tsx:532`, `:557-561`, `:580`, `:1251`.

**What WorldView relies on.** It clears `progress` when a compile settles. Its own comments state the rule twice: "The compile is over, whatever it ended with: its last progress is not a run still going" (:532), and "A recompile that fails pushes no world: its last progress must not read as a run still going" (:557).

**Why that held before.** Before pacing, every progress event was sent on the same main→renderer channel ahead of the invoke reply or the `world:updated` push, so the clear always came last.

**What changes.** With pacing, an event inside an interval is held for up to 100 ms on a timer, and nothing drops it when the run ends. Only a 100 sends at once, and only a successful compile reaches `layout 100`. A failed, stopped or crashed run never does.

**Scenario.**
1. A compile or recompile fails or is stopped (stopMapping, a HOST_STOPPED crash, a throw) during the read phase. Events are posted about 1,400 a second there, so one is almost always held.
2. The reply arrives and `setProgress(null)` runs.
3. Up to 100 ms later the held `boundaries 37` arrives, and `mine(e)` sets progress again.
4. `mapRun` reads `'updating'` (or `'describing'`), and ExportDialog says a run is going.
5. On the empty state, `WorldEmptyState` gets a progress next to the error. The `[error]` effect at :251 does not run again, because `error` did not change.

It stays like that until the next run.

**Fix.** Give `paceProgress` a `drop(projectKey)` that clears the lane's pending event and timer. Call it in ipc before sending `world:updated`, and when a compile, relayout or snapshot call for that project settles (in the handler's `finally`). Add a test: a held event, then the call settles, and no send after it.

### F2 (MEDIUM, efficacy): the hand-over gate releases every text held during a rest at once, so the burst that 2c933b4e says it ends is still there (up to 32 scans in one task)
`src/main/world/worldHost.ts:644-651`, `src/main/world/typingGiveWay.ts:56-68`.

**How it happens.**
1. During a rest, every read that comes back calls `handOver`, gets the shared `resting` promise and chains `.then(() => text)`.
2. When the rest ends, all those continuations run in the same microtask checkpoint, before any consumer's scan has advanced the clock.
3. Each continuation resolves its read, and the compile's `scanFile` (or fileSnapshot's `extractFile`) then runs back to back in one task.

`eachLimit` runs 32 reads at once, so up to 32 texts are held. The give-way's slice never bounds that burst.

**Measured** (scratch harness: 600 files, 3 ms reads, 1 ms scans, typing throughout):

| Version | Longest burst | Scans in it | CPU share |
|---|---|---|---|
| As shipped | 33.2 ms | 32 | 41% |
| Each waiter, once woken, yields a macrotask (`setImmediate`) and calls `turn()` again before handing its text over | 10.5 ms | 10 | 21% |

The doc comment's design target is "about a quarter".

**Scenario.** On the 3-vCPU macOS runner, each 30 ms rest is followed by a burst of about 30 ms or more in the utility process. This is the "88 ms utility RunTask, nearly all microtasks" pattern that diag 6 traced. It is a plausible part of the residual 1 in 40.

**Fix.** Apply the re-check above in `handOver`, and in the start gate too. Starvation is still impossible, because a new slice always starts after a rest. Add a host test with several reads held across one rest: only those that fit in the slice may hand over before the next rest.

### L1 (LOW, test gap): the "end (100) goes at once" rule is not tested
`progressPace.ts:33`. The mutant that removes `|| e.pct >= 100` passes all 85 tests in worldProgressPace and worldIpc.

The test "sends a new stage, and the end (100), at once" advances the timers before it asserts, so a 100 held for an interval and flushed later gives the same calls.

This rule is what stops a successful run from hitting F1: without it, `layout 100` would land after `world:updated`. Assert `send` right after `push(ev(100,'layout'))`, before any timer advance.

### L2 (LOW): the hardware path of the worker probe is never run in a real app
`webglProbe.worker.ts`, `webglSupport.ts:91-127`.

Every CI runner renders in software, so the soaks only prove the `false` answer. If the worker's OffscreenCanvas `webgl2` (or `WEBGL_debug_renderer_info` in a worker) gave nothing on some GPU or driver, every terminal would silently fall back to the DOM renderer. Nothing would be logged, and the result would be choppy typing.

Chromium supports both, so the risk is low, but the impact is wide. Before landing, check once on a GPU machine that a terminal gets the xterm WebGL canvas.

A related point: an answer with no context is not kept, so on a machine without WebGL2 every pane mount starts a new worker. That is harmless (off the main thread) and only noted.

### L3 (LOW): any terminal write counts as typing, so the compile slows for traffic nobody typed
`index.ts:1307`, `:2974`.

`handleTerminalWrite` covers more than keystrokes: xterm's answers to cursor and device queries, pastes and the model picker's writes. Each now also makes the world host give way. An agent TUI that keeps querying holds every compile at about 21 to 41% speed for as long as it runs. It is never stopped, and typingQuiet already behaved this way.

Consider forwarding only when `key` is absent and the data is not a terminal reply, or accept it and note it.

### Notes (no change needed)
- **WebGL lease lifecycle is correct.**
  - A late answer: the pane leases, then `setWebglPaneVisible(isVisibleRef.current)` reports its visibility.
  - A pane closed before the answer: `disposed` stops it, and cleanup reads the `let releaseWebglPane` at teardown, so a late lease is released.
  - A forget while asking: the caller gets the answer, it is not kept, and the next ask starts again.
  - A worker error or a constructor throw gives `false`, not kept.
  - The worker is terminated on every answer. A worker that hangs leaves panes on the DOM renderer, which is the safe direction, until a context loss forgets the answer.
  - Mutants on `disposed`, on the late visibility report, on the null-not-kept rule and on the generation check are all caught.
- **Progress pacing otherwise.**
  - A new stage sends at once.
  - Timers are cleared on `stop()` and on a lane reset, and ipc calls `pace.stop()` (a mutant on that is caught).
  - Lanes are never pruned: one small object per projectKey, including `clone:<hash>`, which is negligible.
  - The client's call timeout still sees every progress event, because pacing sits after it.
- **Give-way semantics.**
  - No starvation: `over()` resets the slice, and a mutant on that is caught.
  - Read order and snapshot content are unchanged: results are stored by index (`got[i]`, `found[i]`).
  - Errors: the real `readCapped` is async, so a rest only changes the throw-versus-reject behaviour for injected readers.
  - `stoppable`'s `cutBy` still answers a stop during a rest.
  - Host restart: the new host's give-way starts quiet, and the next note comes within 200 ms because `typingToldAt` is not reset. That is fine.
  - The keystroke path costs one extra closure call and a `Date.now()`, plus a `postMessage` every 200 ms at most.
- **e2e wait (98cb0a4c) is sound and not vacuous.** It needs exactly one outlined part whose id differs from the one read before the write, and it fails loudly at 60 s if the rename never comes. The fade check later confirms the id end to end. Optional: assert the exact id (`b-src-payments`) instead of "not the old one".
- **Nit.** `worldClient.ts:704-713`: `noteTyping` was inserted between `applySettings`'s JSDoc and `applySettings`, so that block now sits above noteTyping's own block. Move it back down.

## Round 2 (Opus, 3d270295)

**Verdict: LAND AFTER FIXES.** The code meets FR-1 to FR-5 and TF-1, TF-2, TF-3 and TF-5 in substance. Nothing here is HIGH. Two things are required before landing:
- the FT-1 to FT-3 typing-guard work, already ruled. The TF Windows soak and the R1 macOS soak are not clean (report sections 12 and 13), so the soak gates are not met at this tip.
- R2-1 below, a small fix.

How this was checked:
- Read `git diff bea969f8 3d270295` and the code each change depends on: worldClient's progress roots, host stoppable/stopFor/cancelCompile, compile safeRead, confinedTo, WorldView's progress and updated handlers, webglBudget, and the preload write path.
- Ran the package's 10 changed test files from a scratch extract: 577 of 577 pass.
- Wrote 2 probes. One confirmed R2-1 (red as described). The other confirmed that a gate whose sleep throws does not wedge and keeps FIFO order.

### Answers to the six questions
1. **Stale progress after settle, a new run, removal or dispose.**
   - Closed for a single run. `end` runs in the handler's `finally`, before Electron sends the reply. `updated` drops the lanes before it sends. `remove` drops them before it answers. Dispose stops the pacer after unsubscribing.
   - Progress a host posts after a stop is suppressed at the source (`stoppable`'s onProgress).
   - Clone keys match the host's `cloneKey(u, refOf(r))`: `''` and undefined hash the same.
   - One hole: overlapping runs of the same project (R2-1).
2. **FIFO gate.**
   - Deadlock: none. `pump` clears `pausing` on entry. A sleep that throws or returns no promise calls `over()` at once. A yield always re-enters `pump`.
   - Starvation: none. After every rest `sliceAt = null`, so the head item always goes.
   - Work after cancel: none. Both the fast path and `pump` check `owner.stopped()` before calling the work. `drain()` removes only stopped owners' items, so another project's reads are untouched.
   - The "11/12, drain equivalent at host level" mutant result is genuine. Without `drain`, stopped items still never start; they only settle later.
3. **Sync throw.**
   - Same error both ways, the `readerFailure`-marked object:
     - With no rest, it is thrown in the caller's turn, so M9 still holds.
     - After a rest, it rejects and `snapshotFromFiles` rethrows it (fileSnapshot.ts:300).
   - The compile path maps every failure to null both ways (`safeRead`). Clone roots map every failure to null both ways (`confinedTo`). Both are consistent.
   - NIT: after a queued throw, the snapshot's other queued reads still start (wasted reads, results unused).
4. **What counts as typing.**
   - xterm answers are excluded, and keyed writes are excluded.
   - MCP writes are excluded, because they go main-side through `handlers.writeToTerminal` and never reach `handleTerminalWrite`.
   - Agent writes made from the renderer are not excluded (R2-3).
5. **DOM forever, WebGL on a lost context.**
   - Waiting panes are all offered every answer (`watchHardwareWebgl`), and unmount removes the watcher.
   - A pane can stay on the DOM for the session only by the ruled design: a 3 s deadline or a "none" answer holds until a page context loss. The FR-5 log line makes that visible.
   - The probe side never reports a lost context as hardware.
   - The pane side can still create WebGL on a GPU that restarted in software (R2-2, pre-existing).
6. **Dropping the generation counter: sound.**
   - The `Asking` object's identity is the generation token.
   - `forgetHardwareWebgl` always calls `stopAsking`, which clears `asking`, terminates the worker and clears the deadline.
   - `answer()` ignores any ask that is not the current one. That covers older generations, a second reply, and a deadline that has already fired.
   - A numeric counter would add nothing.

### R2-1 (LOW-MEDIUM): one run's held progress can be sent after it settles, when a later run of the same project is open
`src/main/world/progressPace.ts:72` and `:97-100`.

**Cause.** Progress carries no run id, so `push` gives each event to the newest open run of its project. If run C begins while run B is open, B's events go into C's lane. `end(B)` closes only `r<B>`, which is empty.

**Realistic trigger.**
1. A first map is drawn mid-compile.
2. The host posts `updated`.
3. WorldView's updated handler calls `worldGet`. That is a paced run, and it awaits `asker.prepare`.
4. If that get is still open when the compile settles, the compile's held `boundaries N` reaches the page up to 100 ms after the compile's answer. The page shows "updating" again, the F1 symptom, until the next run.
5. A Re-layout queued behind a running compile does the same.

**Probe.** begin B, push 10, begin C, push 20 then 21, end B, advance 200 ms: one more send. The probe was confirmed and then deleted with the scratch extract; it is not in the repo.

**Fix.** Since events cannot be attributed to a run, `end(run)` should drop every lane of that run's owner (`dropOwned(owner)`), not only `r<id>`. The next event of a run still going is sent at once, so nothing is lost. Add the probe as a test.

### R2-2 (LOW, pre-existing, FR-3 intent): a lease from an older generation survives a newer generation's "none"
`TerminalPane.tsx:1262` (`acquire`) and `webglBudget.ts:86`.

`acquire` never consults the current answer.

**Scenario.**
1. A pane holds a lease.
2. The GPU process restarts in software, so a context is lost and the page forgets the answer.
3. The worker answers none.
4. The budget later releases that pane and re-acquires it (it was hidden, then shown).
5. A new `WebglAddon` is created on software GL. That is the async crash the gate exists for.

**Fix.** `acquire` returns early unless `hardwareWebglNow() === true`. Alternatively, a "none" answer releases all leases and the panes watch again. This is rare; it can go to a follow-up if ruled.

### R2-3 (LOW): agent writes from the renderer still count as typing
`index.ts:1309`. Callers include `conductorManager.ts:137` and `:165`, `useAutoPrimer.ts:353`, intervention auto-answers and App's `dismissChar`.

All of these reach `terminal:write` with no key. FR-2 says agent writes must not count, and commit 5a46e889's "nor a keyed or programmatic write" overclaims.

Each such write slows the compile for 500 ms. They are single writes, not a stream like xterm replies, so the impact is small.

**Fix.** Pass a flag through `writeToTerminal` for programmatic writes. Alternatively, accept this and correct the commit and report wording.

### Notes
- **TF-4b is not shown.** The macOS trace found only 3 of 7 keys over 40 ms under a canary gap (report section 12), so the canary did not cover the slow windows. FT-1's residual rule is the right response. The report should not say that TF-4b passed.
- **The memory watch runs on every run.** It spawns `execFile('vm_stat')` each second on macOS inside the measured window (`world-view.spec.ts:524`), while TF-5 asked only for the diag soak. The load is small, but on a 3-core VM it adds what the test is trying to subtract. Consider gating it behind the diag soak's env.
- **TF-3a no-retry marker is sound.** It is per test id and repeat index, it sits in `project.outputDir`, which survives retries, and a retried serial group throws before measuring.
- **FR-4 is met.** The poll requires `members(id)` to include `src/payments/index.test.ts` and an id different from `builtId`.
- **FR-5 is met.** The JSDoc is back on `applySettings`, and there is one `[webgl] terminals render on ...` line per answer.

## Round 3 (Opus, c927465c) — LAND AFTER FIXES

Read-only review of 3d270295..c927465c. The R2 items are closed. Nothing ranks High or Medium. The verdict is LAND AFTER FIXES only because of L1 below (a two-line exclusion) and the wording corrections. Everything else can be a follow-up.

### R2 status
- **R2-1 / Codex High progressPace.ts:71: FIXED.** begin() hands out a run id. get, compile and relayout each go through their own `r<id>` lane, from ipc.ts through worldClient and worldHost and back. push() drops an event whose run has ended or is unknown. end() splices the run and closes its lane. A late event from run A can no longer hold or overwrite run B's bar.
- **Codex High worldHost.ts snapshot gate: FIXED (FX-2).** `ended` is set in the single finally, before `giveWay.drain()`, so the gated owner reads as stopped and its queued reads are dropped on every exit path (throw, cancel, normal).
- **Codex Medium index.ts:1309 / R2-3: FIXED** for every programmatic writer. Click and wheel sequences (TerminalPane.tsx:907, 1217), drop paths (2337), agent submits and MCP writes are untagged. Only typeToTerminal sets `user`. The tag survives the direct line, the ptyHost queue and the via-main fallback. I checked each hop (preload/directLine.ts, shared/ptyDirect.ts, ptyHost.ts, ptyHostClient.ts, directTyping.ts handleWrite, index.ts:1297/1481).
- **Codex Medium TerminalPane.tsx:1265 / R2-2: FIXED.** acquire re-checks `hardwareWebglNow()` (1295). A refusal hands back once, through a microtask, and leaves `held` false (webglBudget rebalance catch). The pane never takes a budget place it cannot use.

### Lease transitions (verified)
watching→leased only through the watcher, and only while it is still `watching`. leased→watching→re-offered only through toDom, which is guarded on `leased`. Unmount sets `closed`, unregisters and stops watching, so a late answer or loss cannot register the pane again. A late onContextLoss from a disposed addon is ignored (`addon !== a`). The microtask hand-back cannot run twice in one turn because webglSupport's answers arrive as macrotasks. I found no lease leak, double registration or budget over-count.

### Findings

**L1 (Low, fix before land) — xterm's own focus and mouse reports count as typing.** TerminalPane.tsx:1688 term.onData → echoTrace.ts:217 typeToTerminal tags *everything* xterm emits as `user`. That includes the focus reports `\x1b[I` and `\x1b[O` (final byte I/O is outside isTerminalAnswer's `[Rcnty]`) and xterm-native mouse reports (`\x1b[<0;x;yM/m`, final M/m). index.ts:1312 then calls `noteTyping(..., true)`.
- Scenario: run htop, vim with `mouse=a`, or Claude Code with mouse tracking (?1000/?1003, ?1004) in a pane, and move the mouse over it or switch focus while a world compiles. Every motion report reads as a keystroke and the compile yields to give-way the whole time.
- The commit message says a pane's mouse reports never count. That holds only for the click and wheel sequences TerminalPane builds itself.
- Not a regression: before FX-3 all writes counted. Fix: in index.ts:1312, also exclude `/^\x1b\[(?:[IO]|<\d+;\d+;\d+[Mm]|M[\s\S]{3})$/`, or don't tag those sequences in onData. Add one test for each form.

**L2 (Low, follow-up) — a context restored after a "none" answer keeps WebGL.** The hardware check is acquire-only (TerminalPane.tsx:1295). Leased panes don't watch webglSupport, and a "none" answer releases no held lease.
- Scenario: the GPU process restarts, webglcontextrestored fires inside xterm's 3 s window, and the re-probe says software. The pane keeps a restored (possibly SwiftShader) context.
- Electron 43 needs a flag for SwiftShader WebGL, so this is probably unreachable. Note it in the report, or have a "none" answer call toDom on leased panes.

**L3 (Low, wording plus edge) — a clone join keeps the first caller's run id.** worldHost.ts:1463 `if (progress && !running.progress)`: when both calls carry progress, the joiner's id is never used. The commit text says the clone carries the joiner's id.
- Scenario: call A starts a clone with progress, and call B joins it with progress. If A's main side settles early (RPC timeout or cancel), A's run is ended in the pacer. All further progress is tagged A, so push() drops it, and B's bar freezes until 'updated'.
- Fix: track a set of runs, or re-point `running.progress` to the joiner when A ends. At minimum, correct the commit and report text.

**L4 (Low, follow-up) — untagged progress during a run goes to a `k` lane that end() doesn't close.** progressPace.ts:100-104 end() closes only `r${run}`. A label or watcher event for the same project held in `k<key>` can still flush up to 100 ms after the run's answer reached the page. The page recovers on 'updated', so the result is only a brief stale bar. Fix: end() also closes the run owner's k lanes (`dropOwned(run, true)`).

### Mutants
- I could not find the mutant list (#0/#4/#13/#16, #24) in flakes-report.md or progress.md, so I can't confirm the claimed equivalences one by one. **Write each surviving mutant and its equivalence argument into flakes-report.md.** An equivalence claim with no written argument is not a gate.
- By reasoning over the FX-4 candidates:
  - **Truly equivalent:** dropping the watcher's `webglState === 'watching'` guard, because a watcher exists only while the state is `watching` (stopWatching runs on every exit).
  - **Near-equivalent, acceptable:** always reporting on lease (only re-stamps seq); toDom run synchronously instead of in a microtask (re-entrant rebalance, same end state).
  - **NOT equivalent, and already killed by the named tests:** never reporting on re-lease; dropping toDom's `leased` guard (a closed pane registers again: "closed in the refusal turn"); dropping `addon !== a` ("a late loss leaves the current context alone").
  - If #13/#16 are either of the two "near-equivalent" ones, accept them. If either is one of the three "not equivalent" ones, it is a test gap.
- FX-3 #24: probably `=== true` versus a truthy tag check, or the `key === undefined` term (keyed writes take the via-main path where `user` is already false). Both are plausibly equivalent. Write it down.

### Git Bash "too many consoles (max 128)"
The diff gives this no new cause:
- No production code spawns anything new. The ptyHost and directTyping changes are tag plumbing only.
- The tests spawn nothing new beyond the e2e canary's one node child (windowsHide, killed in stop()) and vm_stat, which runs only under TERMPOLIS_E2E_TYPING_DIAG.
- The same MSYS limit is recorded independently in holdb-report.md:205/399 and dsn-report.md:554 against unrelated files (accountsChooserE2eMock, realPtyLoad).

So environment is credible. For a zero-flakes claim, though, one clean full-suite pass is still owed: run under the suite lock with no other Termpolis or agent PTYs open, or on CI Windows. That pass separates the laptop's console count from a test PTY leak.

**Verdict: LAND AFTER FIXES** — L1 (exclude focus and mouse reports from typing, with tests), plus the corrected FX-1/FX-3 wording and the mutant equivalences written into the report. L2–L4 are acceptable as documented follow-ups.

## Round 4 (Opus, 9494de1a) — LAND AFTER FIXES

Scope: `git diff c927465c 9494de1a`. I traced the production code path by path. I read the new tests for timing hazards. I did not run any suites.

**R3 and Codex R3 status: all fixed.**
- L1 (focus and mouse reports counted as typing): fixed by origin tagging. Focus and mouse events are not in PERSON_EVENTS (inputOrigin.ts).
- L2 (a restore after a "none" answer): fixed by `restoreCheck`.
- L3 and Codex M (clone joiner): fixed by the `watchers` fan-out. Each joiner gets 0 under its own id and 100 on success.
- L4: fixed. Untagged progress is dropped while any run of the project is open, and `begin` drops the k lanes.
- Codex High (the page ignores ids): fixed with `ask`.
- Codex High (one shared high-water mark): fixed with per-lane `runPct`.
- Codex M (WebGL addon left registered): fixed. dispose goes through the AddonManager wrapper. A throwing dispose leaves an entry marked disposed, which is harmless.
- Codex L (byte filter): fixed. Shift+F3 is tagged by its key.
- Codex L (global macro): fixed.

**FR3-1..4 checked on every path:**
- Lanes: each run's lane is closed in the `finally` of `ipc.ts` handler and clone, so a throw or stop leaks no lane.
- The page shows only an ask it waits on that is no older than the one shown.
- Clone fan-out reaches every attached id.
- WebGL is all-or-nothing, and the lease is released exactly once on each of these paths:
  - no hardware;
  - activation throws (including a second acquire in the same pass);
  - unmount before the microtask;
  - restore then drop;
  - a loss after restore (the `addon !== made` guard);
  - a late `askHardwareWebgl` answer after a re-lease.
- Typing is decided by origin in the same turn. No `term.write` runs inside the keydown turn, so xterm 5.5's sync-parse-after-input cannot tag a CPR or DA reply.
- The static entry-point table matches the current sources.

### Medium
- **M1. FR3-5 is not done.** flakes-report.md ends at "## 13. R1 (FR-1..5)". The report and the 9494de1a commit message record:
  - no FX-4 or FR3 mutant list;
  - no per-mutant equivalence argument (FX-4 #0/#4/#13/#16, FX-3 #24, or any mutant that survives the new FR3 tests);
  - no clean full-suite proof, run under the suite lock or on Windows CI, that separates the "max consoles 128" laptop limit from a PTY leak.

  Failing scenario: the ruling is not met, so a reader cannot tell an equivalent survivor from a missing test. Fix: add a "## 14. R3/R4 (FR3-1..5)" section with each surviving mutant, its argument, and the soak run ids (46259868684, 46259870903, 46259873453) once they are green.

### Low
- **L1. The composing window is two timer turns, not one: inputOrigin.ts:60-62.**
  - compositionend, and every keydown with keyCode 229, keep `active()` true until two nested `setTimeout(0)` have run.
  - Under an IME (CJK) every key is a 229. xterm's async write parse runs in its own timer, so a CPR or DA reply parsed in that window is sent tagged as typing.
  - Scenario: a person types pinyin while a TUI polls the cursor position. The reply bumps `noteTyping`.
  - Impact is small because the person is typing at that moment. Either narrow the window to xterm's commit timer, or record it in the report as an accepted deviation from "same turn".
- **L2. The ask counter restarts on a renderer reload: WorldView.tsx:176 (`let lastAsk = 0`).**
  - Scenario: the page reloads (dev reload or a crash recovery) while main still runs a compile tagged with ask 1 from the old page. The new pane's first ask is also 1, so the bar shows the old run's percent until its own run's events arrive, then jumps.
  - Fix: seed the counter with a per-load epoch, for example `Date.now() * 1000` or a random base inside safe-integer range. `askOf` accepts any positive safe integer.
- **L3. A pane that waits on no compile shows no bar: WorldView.tsx:615-626.**
  - Scenario: a second pane on the same project, or a remounted pane whose `get` returned a first map, sees no progress for the compile already running, because every event of that compile carries the other pane's ask.
  - Before R4 that pane showed the bar. This conforms to the ruling ("only the run it waits on"), but it is a visible change and should be written down as intended.
- **L4. Holes in the static entry-point test: terminalWriteEntryPoints.test.ts:44.**
  - The regex sees only `.x` and `?.x`. It misses destructuring (`const { writeToTerminal } = window.termpolis`) and bracket access.
  - The counts are per file, so a swap inside one file passes. Example: App.tsx's macro moved to `writeToTerminal` and a swarm dismissal moved to `typeToTerminal` keep both counts at 2 and 2.
  - `term.paste(` calls outside `during` are not enumerated.
  - Fix: match destructuring and bracket access as well, list a per-site anchor (the enclosing function name or a marker comment) rather than a count, and assert that every `.paste(` in TerminalPane.tsx sits inside `origin.during`.
- **L5. Flake risk: tests/electron/worldFirstMap.test.ts:227 and :254 (new tests).**
  - In "compile starts from its first map" and `compileHeld`, the test sleeps a fixed real `setTimeout(r, 20)` and then asserts `expect(holding).toBe(false)`.
  - Scenario: a loaded Windows runner takes more than 20 ms to reach `store.load` (the host does real fs work under the mkdtemp userData). The test then fails on a timing assertion and no bug is behind it.
  - The file already has `until()`. Use `await until(() => !holding)`. Older tests in the file use the same pattern (:357, :388, :629 and others), so fix those in the same pass.
- **L6 (info). Per-run entries outlive their run: worldHost.ts.**
  - The `runPct` and `snapAt` entries of a snapshot whose compile never came are removed only when the next snapshot calls `sweepRuns()` (:1357), not when the run ends. The growth is bounded, but it is not tidy.
  - The compile catch's `dropFirst(key, why)` (:1259) carries no lane. It is safe today only because `running` is per key.

**Verdict: LAND AFTER FIXES.** Required: M1, the FR3-5 record and the clean full-suite proof, plus L5, the fixed-sleep assertions, under the zero-flaky bar. L1-L4 and L6 may land as documented decisions or follow-ups.

## Round 6 (Opus, 61a0d9c4) — LAND AFTER FIXES

Scope: `git diff 728c2946..61a0d9c4` (WorldView.tsx, inputOrigin.ts and their tests). I traced the code against worldHost.ts (firstBusy, dropFirst, closeRun, get) and xterm 5.5.0's CompositionHelper.ts in node_modules. I ran no tests. CI checked: soaks 46329618592, 46329621634 and 46329626289 were checked out at 61a0d9c4 and passed. Suite 46329841394 passed with `--retry=0` (1152/1152/1155 files on ubuntu, macOS and Windows). Static 46329833341 passed.

**FR5-1: FIXED.** `adopt` (WorldView.tsx:676) fetches another run's push only while the pane waits and shows no map, or shows a first map it took from another run. reopenFirstMap is red without the fix: the push carries `ask: old` and the old filter returned on it.
- No cross-run progress. onWorldProgress is unchanged, and the adopt path never calls setProgress.
- A failure clears the adopted map only when `mapRunRef === r<run>`. A failure from a run the pane does not show, or one no run claims, is still dropped.
- When dropFirst hands the map on silently, the map stays until the pane's own run ends. The second new test documents this, and it is bounded.

**FR5-2: FIXED.** The cleanup clears `waitsRef` (:606). Both staleAskSwitch variants are red without the fix. `refresh` is a stable useCallback, so the effect does not rerun spuriously.

**FR5-3: FIXED.** lateData mirrors `_handleAnyTextareaChanges` exactly:
- `replace`, DEL, and the new value at equal length;
- multi-char additions, Backspace, and selection replacement (same, longer or shorter).

imeTimerKey drives the real helper and is red without the fix. CPR/DA, focus and mouse reports start with ESC, so they never equal a textarea diff. The blur that clears the textarea and sends `\x1b[O` gives DEL or null, never a match.

**R4 items.** All are done:
- M1: §14 and §15 hold the mutants and their equivalence arguments, and 46329841394 is the clean full pass.
- L5: worldFirstMap now uses until() and settle().
- L1: text match, no window.
- L2: askNumber.ts random base.
- L3: world:attach.
- L4: writeSites AST.
- L6: closeRun.

### IMPORTANT
- **I1. flakes-report.md has no R6 section.** The record is missing:
  - the red evidence for the FR5 tests;
  - the mutants (46337324517) and changed-line coverage (46337330920);
  - the soak ids;
  - the FR3-5 full pass (46329841394) and the follow-up for worldCompileCancel.test.ts:118.

  Add §16 once both of those runs are green.

### NIT
- **N1. WorldView.tsx:682/709.** A run's first-map push that lands between worldGet's null reply in main and the page's `askFor` is shown with `waiting` false, so `mapRunRef` is never set. That run's later world or failure is then dropped, and the pane stays on the first map until its own compile ends. Fix: set `mapRunRef` whenever a non-own push with `run` loads a first map.
- **N2. WorldView.tsx:606.** The cleanup leaves `shownRef` stale. It is harmless today, because the next progress overwrites it. Reset it beside `waitsRef`.
- **N3. inputOrigin.ts:96-101.** xterm treats a non-229 key during a composition as the end of that composition (`_finalizeComposition`), but `composing` waits for compositionend. If compositionend never fires, IME keys after it are not kept. Clear `composing` on a non-KEEPS_COMPOSING key.
- **N4. Two timer races go untagged:**
  - A non-IME key such as Enter that arrives before xterm's 0 ms timer drops the pending key. Chrome runs input events ahead of timers, so a busy renderer makes this more likely.
  - A 229 digit typed inside the commit timer makes xterm send `committed + digit` as one string. That string matches neither `committed` nor the late diff.

  Each race costs one keystroke's signal. Document both.

## Opus R7 review (a07a73f2)

**Verdict: LAND AFTER FIXES.** Static read of `git diff 61a0d9c4 a07a73f2`. No tests were run locally.

### BLOCKING

- **B1. A race leaves the pane on "Opening Lumopolis…" for good (WorldView.tsx:701, 713-716).** The pane maps with ask a1 and shows run 2's first map (`mapRunRef = r2`). Run 2 then fails, and its push arrives while a1 is still pending. `adopt` is true, since `mapRunRef === from`, and `worldGet` goes out. Before the answer comes back, a1's compile fails as well, which is likely when both runs fail for the same reason. Line 590 returns with no error. When the `worldGet` answer arrives, line 701 no longer returns, because the new `&& mapRunRef.current !== from` lets it through. `got` is null, so line 711 passes. The adopt branch then sets `mapRunRef = null` and `setDoc(null)` and returns, still assuming that "the pane's own run goes on". The result is no doc, no error and `mapping` false. `empty` becomes `'loading'` (line 1290), with no Try again. This was correct at 61a0d9c4, where line 701 returned and a1's failure was shown. Fix: in the adopt branch, fall through to `setDoc(null); setMapping(false); setError(failed)` when `waitsRef.current.length === 0`. Add the red test (run 2's failure fetched, then a1 answers a failure, then the fetch resolves). No current test covers this. takenMapWorld only covers the success variant.

### IMPORTANT

- **I1. After the pane's own failure, nothing on screen moves and there is no way out (589-594, 606, 667).** The pane does not wait on r2, so line 667 drops r2's progress. The user sees a still "Still reading the files" map, with no bar and no Try again, until r2 ends. If r2 hangs, reopening the pane lands in the same state. a07a73f2 hides this: the edited test (WorldView.test.tsx:3752) injects r2's failure without checking the screen in between. Suggest pushing `mapRunRef.current` onto `waitsRef` when the own run fails, so r2's bar and its `done` reach the pane. At minimum, write this down as an accepted limit in WorldView.tsx. It is currently recorded only in the report.
- **I2. Tests that pass with the fix reverted.** takenMapGone and ownAnswer were green at base, which the report admits. They are pins, not proofs. The 16 killed mutants cover the guards, but none of them targets the B1 interleaving.

### NIT

- **N1.** The comment at 712 ("the pane's own run goes on") is wrong once the waits are empty.
- **N2.** `whenComplete`/`askLink.setDoc` (455-475) show a full world but leave `mapRunRef` stale. This is harmless today, because `adopt` requires a first map to be shown. Clear it there as well.

### Checked, fine

- **The 22532326 clause.** It is truly equivalent: when `from` is null, both forms assign null.
- **FR6-2 (734).** It is placed after the failure block and before the ask hold, which is correct.
- **FR6-3 (618).** The cleanup reset is sound. Late answers from older runs are settled against an empty list.
- **Unmount and root switch.** Covered by `live`, `runGenRef` and the reset at 536.
- **The inputOrigin.ts header.** The limits are honest and match the review findings.

## Opus R8 review (3f21bd05)

**Verdict: LAND AFTER FIXES (all small).** I read `git diff a07a73f2 3f21bd05` statically and ran no tests.

### Closed
- **R7 B1 / F8-1.** Line 614 now says the pane's own failure, and line 740 rechecks the waits when the fetch resolves. All four stuckOpening variants fail at a07a73f2.
- **R7 I1 / F8-2.** The banner (1541) shows at once and attach() follows the run. Covered by ownFailShown (hang), followTaken and the restored :3752.
- **R7 I2 / F8-6.** The new tests fail at base, and ownAnswer is labelled a pin. By inspection, the mutants on 594, 580, 735, 769, 771 and the reject→onGot(null) path are each killed.
- **F8-3** (735), **F8-5** (580, 681), **N1** (736-737), **N2** (469, 487) and the **header** (27-31) are all done.

### IMPORTANT
- **I1. F8-4 guards only the non-null answer (589, 597).** The ordering:
  1. The opening worldGet is in flight.
  2. A watcher's push is fetched and shows a full world.
  3. The opening fetch answers `null`, which it read before the save.
  4. The pane starts its own compile (a1).
  5. a1 fails, so 615 keeps the world and 616 sets the error. The error page (empty='error', 1320) covers the full world.

  The same happens when the opening fetch answers `!res.success` at 589. Fix: when docRef holds a full world, a null or failed opening answer does nothing.

### NIT
- **N1. 594 keeps a stale mapRunRef.** A push during the opening sets `mapRunRef=r2` (769, own false). The opening answer then installs a full world without clearing it. This is harmless today, because adopt needs a first map. Clear it there, as N2 did.
- **N2. The 740 recheck counts any other wait as "will settle the pane".** That includes an attach `r` wait and a recompile ask that never sets mapping. It holds today only because the own failure's error stays set. Write that down at 740.
- **N3. neverBlank only checks `world-loading`.** It does not catch a first map left with no bar and no Try again, which was R7's I1 state. It is also missing from shownReset (FR6-3) and from the FR5-1 test "another run's first map … goes with that run's failure, the pane mapping on", which exercises the 741 branch.
- **N4.** openingLate's third case ("a world over a first map") passes at base, and its name does not say it is a pin.

### Checked, fine
- Own-vs-taken races: attach in flight while r2's world or failure lands (waits empty, handled as not waiting); attach answered r2 versus r3; done arriving before the reply (main sends done only to attached runs, and endedRef catches it); the reset of `live`/waits on Try again.

## Opus delta review R10 (4ce12a1e..9a93065d)

Scope: `git diff 4ce12a1e 9a93065d`, with the R10 delta eb08a2fc..9a93065d read closely: replyGate.ts (in full), WorldView.tsx apply/opening/progress/onWorldUpdated, worldHost firstShown/dropFirst, progressPace push/end, types.ts, neverBlank.ts, and the test diff (replyGate.test.ts, WorldViewOrdering.test.tsx, WorldView.test.tsx, worldFirstMap/worldProgressPace tests). Report §19 read. Nothing was run.

### BLOCKING
None.

### IMPORTANT
- **I-1. A failure whose fetch is answered after a later-sent reply is lost without a word.** `judge` drops any stale reply before `failure()` (replyGate.ts:115, then :116). Case: the pane follows r7 over full world W40; r7 fails (fetch N), a watcher pushes (fetch N+1). If N+1 answers first, W41 shows, `applied` = N+1, and N's answer is dropped: no banner, no Try again, and nothing else ever says that r7 failed. Out-of-order answers are reachable, because world:get awaits `asker.prepare` before `client.get` (ipc.ts:338). A held reply makes this worse: a hold advances the watermark with no put (WorldView.tsx:496 with replyGate.ts:180), so a failure fetch sent before the held world and answered while it is held is dropped the same way. This is not an R10 regression (R9 dropped it as `asked < appliedSeqRef`). But neither harness can see it: both send the failure fetch last (WorldViewOrdering.test.tsx:115-121; replyGate.test.ts `play()`), and I1-I5 have no liveness check ("a failure heard is said or superseded by a reply sent after its push"). Fix: let a failure's error stand on its push order rather than its fetch's (for example, record the push's seq at hear-time and judge the error against that, while the world it brought obeys the watermark). Alternatively, rule it acceptable in the report and add a pin test.

### NIT
- **N-1. "Only main's id" is true only loosely.** Quiet runs get negative ids (worldClient.ts:572), so `s.run !== undefined` (worldHost.ts:738-741, :759) holds for them too. types.ts:115 still says "0 for a call with no id", which contradicts firstShown. Reword both.
- **N-2. openingWorldClears (WorldView.test.tsx, HIGH1) leaves an error page while a full world (46) exists.** This is correct under send-order. It is a UX cost of the ruling, and Try again recovers. Worth one line in §19.
- **N-3. The ordering harness has a fixed send order and samples 40 of the 240 non-"between" orders.** This is argued (lead note 4). It is also why I-1 escapes.

### Checked, fine
- Hiding of races:
  - no new timeouts or retries in product code;
  - ownThrew's silent return over a full world (WorldView.tsx:693-697) is logged and argued (§19.4);
  - progressPace dropping a pushed `done` (progressPace.ts:88) hides nothing, because only `end()` sends done (:127) and it always names its run.
- EndedRuns pruning is correct.
- N-4 setDoc bypass cannot precede the opening.
- The runOf check in the load-skip (WorldView.tsx:1022) is right for the handedMap case.
- neverBlank now derives "going" from the bridge, not from test flags. Its new kill tests are real.
- The flipped tests (openingFailOverMap, openingWorldClears, openingNullNewest, takenMapWorld) follow N-3/HIGH1 rulings, not loosening.
- No vitest/coverage config change. The World/*.ts coverage gap is left to main CI, as ruled.

**Verdict: LAND AFTER FIXES.** Fix or explicitly rule on I-1 (with a pin test either way). The NITs are optional.
