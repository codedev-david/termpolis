# Caveat 4 report: one labelling limit in main, plus the flaky-test root causes

Base 2649c094. All commits are on main, pushed in one push (2649c094..81393a4b).

| Item | Commit |
|---|---|
| B4 private-repos e2e flake | faba48d2 |
| B5 outputThrottle rAF leak | 8f5bc882 |
| B3 worldTechStack linear-time | 84d963f5 |
| B2 headroom reminders speed guard | 83c43af6 |
| B1 keyMaterial short EC key | 2cd9cdf0 |
| Part A shared labelling gate | 8955b664 |
| B6 (extra) mainIpcMemory startup-settings race | 81393a4b |

CI: Tests run 44946531950 on 81393a4b concluded **success** on the first attempt, with no re-runs. All 17 jobs
passed:
- static, relay, mobile, package-verify, installer-update;
- unit on ubuntu, windows and macos;
- e2e-full 1 to 4, e2e-windows 1 to 4, e2e-smoke-macos.

---

## Part A: one semaphore for every world's labelling (8955b664)

**Root cause.** Each world's labelling run had its own LABEL_CONCURRENCY pool (label.ts). With two or three
projects compiling at once (the home page, recent worlds, several terminals), 8 to 12 agent CLIs could start
together. Nothing in main limited them.

**Change.**
- `src/main/world/llmGate.ts` (new, pure, injected timers):
  - `createLlmGate({ limit = WORLD_LLM_HOST_LIMIT (4), timers, graceMs })`. Calls run while slots are free;
    the rest wait first in, first out.
  - A waiting call whose signal aborts leaves the line, is answered null, and never starts.
  - The call's own limit (`timeoutMs`) starts only when it gets a slot. `onStart` reports that moment.
  - When a running call is answered null by its limit or its signal, its CLI is aborted, and the slot is held
    until the CLI settles (at most `graceMs` more). A rejected or thrown call frees its slot.
- `worldClient.ts`: one gate for the single host process, which serves every project.
  - Each `llm` request runs through `gate.run` with `timeoutMs: LABEL_CALL_TIMEOUT_MS`.
  - `onStart` posts `llm-started {id}` to the host.
  - `graceMs` is `LABEL_CALL_TIMEOUT_MS + GATE_SETTLE_GRACE_MS`, because `claude -p` on the proc host is only
    ended by its own timeout. A stopped CLI therefore keeps counting until it really exits.
  - Calls are cancelled, whether waiting or running, by:
    - host `llm-cancel`;
    - a host reset or exit;
    - `applySettings` with labelling off;
    - the new `cancelLabelling(projectKey)`.
  - If labelling went off before the call's slot came up, it is answered null without starting a CLI.
- `ipc.ts`: `world:remove-source` calls `client.cancelLabelling(key)` after the registry removal succeeds.
- `worldHost.ts`:
  - `askMain` waits for `llm-started` before starting `llmTimeoutMs`.
  - Before the start, a backstop `LLM_QUEUE_TIMEOUT_MS` (30 min) gives up, posts `llm-cancel` and answers null.
  - The label run's `started` callback fires on `llm-started`, or when a request is answered without a start,
    so a call refused in main has a duration of 0.
- `label.ts`: `labelBatch` measures LABEL_SLOW_FAIL_MS and LABEL_NO_MODEL_MS from `started`, never through the
  queue wait. The clock is `performance.now()` (monotonic) by default.
- `index.ts`: the `llm` option takes the signal.
  - An aborted signal means no model call is built.
  - `worldClaudeExec` will not start `claude -p` once the signal is aborted.
  - `runHeadless` (Codex and Gemini) receives the signal, so it stops the CLI.
- Pane progress is untouched: a queued batch still shows "labelling".

**Tests, red then green.**
- `tests/electron/worldLlmGate.test.ts` (13 tests). It was red while the module was missing (import failure),
  then 13/13 green. It covers every required case:
  - 2 projects × 4 never exceed 4 in flight;
  - FIFO order, including onStart;
  - cancel while queued: the CLI never starts;
  - an already-aborted signal;
  - the timeout counts only the call: 200 s of waiting, then exactly 120 s of call time;
  - the slot is held through the grace and freed if the call settles inside it;
  - cancel while running;
  - a rejected call frees its slot;
  - a thrown call frees its slot;
  - a non-text reply and a throwing onStart;
  - real timers and a limit below 1.
- `worldClient.test.ts`:
  - two projects × 4 run at most 4 at once, in order, and only started calls get `llm-started`;
  - a call is never started after `llm-cancel`, `cancelLabelling(key)` (only that project) or labelling off
    (running CLIs aborted);
  - labelling off at slot time: null, no CLI;
  - a host exit drops queued calls;
  - a stopped CLI keeps its slot until it exits, and for at most `LABEL_CALL_TIMEOUT_MS + GATE_SETTLE_GRACE_MS`.
    Red with the default gate: `expected [p1..p5] to deeply equal [p1..p4]`.
  - The existing llm test now expects the signal argument and `llm-started` for each call.
- `worldHost.test.ts`:
  - no timeout while queued, and the limit starts on `llm-started` (an unknown id is ignored; a second
    `llm-started` is idempotent);
  - after the limit, null plus `llm-cancel`;
  - the queue backstop gives null plus `llm-cancel`, and `started` fires at resolve;
  - an answer without a start counts as starting at resolve.
  - The existing harness calls gained `llmQueueTimeoutMs`.
- `worldLabel.test.ts`: a call that waited LABEL_SLOW_FAIL_MS before starting and came back empty costs 0
  tokens. Red without the `started` reset (`expected 1063 to be +0`); green with it.
- `worldIpcSources.test.ts`: remove-source calls `cancelLabelling` with the key; a failed remove does not.
- `mainIpcMemory.test.ts`: an aborted signal builds no model call; aborted during env build means no
  `claude -p`; runHeadless receives the signal.

**Commands and output.**
- `npx vitest run tests/electron/world{CardText,Client,Compile,Host,HostTransport,Ipc,IpcSources,Label,LlmGate}.test.ts tests/electron/preload.test.ts --coverage.enabled=true --coverage.include='src/main/world/{llmGate,worldClient,worldHost,label,ipc}.ts'`
  - 10 files, 706 tests passed.
  - Statements 100% (1834/1834), branches 100% (1177/1177), functions 100% (371/371), lines 100% (1493/1493).
- `npm run -s typecheck:node`, `typecheck:web`, `typecheck:test`: no output (0 errors).
- `npx eslint` on every touched file: 0 errors (142 warnings, all existing `no-explicit-any` in tests).
- Every `tests/electron/main*.test.ts` suite was run alone: all 20 passed (for example mainIpcMemory 369,
  mainIpcTerminal 150, mainProcess 245).
- Full `npx vitest run --coverage`:
  - 29150 passed, 1 failed (see concerns), 50 skipped.
  - Statements 99.26, branches 98.53, functions 98.96, lines 99.64. Gates (97/96/95/96) hold.

---

## B1: keyMaterial short EC key (2cd9cdf0)

**Root cause.** About 1 fresh P-256 PKCS#8 key in 600 really leaked (macOS CI run 44425096031).
- Re-wrapped at 64/50, the block stops at the uneven line and holds 114 characters. 48 of them are the fixed
  header every such key has.
- When the other 66 held few distinct characters, the 114 fell under looksRandom's 40-distinct threshold. The
  block was judged an example, and the key went out whole, only flagged.

**Change.**
- `bodyLooksRandom` also judges a verified structure's body from its private value on, without the header.
- The test builds keys from seeds at run time (`ecKeyOf` in `fixtures/freshKeys.ts`). Nothing key-like is
  committed.

**Tests.**
- Four rare seeds (9, 377, 558, 1743) that have the failing shape. The test asserts they still do: fewer than
  40 distinct characters in the first 114, and a body length of 184.
- A property loop over 150 more seeds, in SEC1 and PKCS#8, with four layouts. Every case must leak 0 windows.
- Red before the detector change, green after.

## B2: headroom reminders speed guard (83c43af6)

**Root cause.** "No slower than the rebuilding splitter" failed on Windows run 44412797458 at 1.01, 1.03 and
1.05. Coverage counters slow the visitor's hand-written loop but not the native regex it was timed against.

**Change.** The guard now counts the stretches native `indexOf` searches.
- They must tile the text exactly (covered == text.length), with 2 × 3000 + 1 searches.

**Planted bugs (not committed), both caught:**
- re-searching from the start: covered 467,268,274 vs 264,784;
- re-reading a closing tag: covered 315,784 vs 264,784.

## B3: worldTechStack linear-time guard (84d963f5)

**Root cause.** The guard asserted under 200 ms wall time, which a busy Windows runner breaks
(run 44412093478).

**Change.** It compares two ratios measured in the same run, best of 7 interleaved samples:
- 4N lines vs N must be under 8;
- 4N vs plain code of the same length must be under 4.

**Red (not committed):**
- the old unbounded `[^}]*` gave 19.8 against the limit of 8;
- a cap that no longer stopped at the next brace gave 130.7 against the limit of 4.

The unchanged code passed 12 of 12 runs with 4 copies running at once.

## B4: lumopolis-private-repos e2e flake (faba48d2)

**Root cause.**
- Opening a recent world sends `world:touch-source` while the pane re-reads `sources.json`.
- On Windows, a rename onto a file open for reading fails with EPERM. Touch threw, the handler answered
  SOURCES_FAILED, and the renderer, which updates only after a successful touch, never asked for the
  background update. "Sign in needed" never appeared.
- Locally, a rename racing two reads failed 531 of 2000 times. With retries it failed 0 times.

**Change.** The registry writes through `renameWithRetry` (EPERM/EACCES/EBUSY, 5 tries, 100 ms × try), the
same retry the clone uses. Unit tests cover the EPERM retry.

## B5: outputThrottle rAF leak (8f5bc882)

**Root cause.**
- Two describe blocks ran on real timers.
- A test that left a burst armed left a real 100 ms watchdog behind.
- When the file finished first, jsdom was gone, and the watchdog threw "cancelAnimationFrame is not defined"
  (macOS run 44919875247).

**Change.** Both blocks run on fake timers.

**Red/green.** A temporary afterAll that removed cancelAnimationFrame and waited 300 ms gave 2 errors before
the fix and 0 after.

## B6 (found during this work): mainIpcMemory startup-settings race (81393a4b)

**Root cause.**
- beforeAll counted the world host's `applySettings` calls 50 ms after importing index.ts.
- The settings file is read off the main thread. On a loaded machine the read took longer, so
  "once the world settings have loaded at startup, a running world host is told them" saw 0.
- It failed once locally, then passed 2 of 2.

**Change.** beforeAll waits for the read itself (up to 5 s) before counting. A host that is never told still
fails with 0.

**Red/green.** With the sleep forced to 0 ms, the old code fails (`expected +0 to be 1`) and the new code
passes.

---

## Concerns

- In the full local `vitest run --coverage`, `agentIntegrationManager.robustness.test.ts` > "waits for a runner
  that is a Windows app" timed out at 60 s.
  - It spawns real Git Bash, and fork/exec is slow on this machine.
  - It passed alone (71 passed, 7 skipped). It is unrelated to this change and was not modified.
- The B4 e2e spec was not re-run locally. It passed in CI's e2e shards (run 44946531950).
- A running `claude -p` is not stopped by the abort signal; it ends only at its own timeout. Its gate slot is
  therefore held for up to `LABEL_CALL_TIMEOUT_MS + GATE_SETTLE_GRACE_MS` after the call is answered null.
  (Corrected in round 1: that is 120 + 10 = 130 s after the null answer, not 10 s. Measured from the gate's start it was up
  to 120 + 130 = 250 s; since round 1's Minor 1 the gate's own limit is 150 s, so the bound is 150 + 130 = 280 s. In
  practice the CLI ends at its own 120 s, which starts at most about 30 s after the gate's start.)
  This is deliberate: it keeps the limit honest. It does mean a cancelled world can keep a slot busy for that long.

---

## Round 1 (fixes from caveat-4-review.md)

### Important 1: removing a world stops its labelling (1fbf8d57)
- Main (`worldClient.ts`): `cancelLabelling(key)` adds the key to a `removed` set and drops its waiting and running calls,
  as before. Any later `llm` request for a removed key is answered null at once: no gate slot, no `llm-started`, no CLI.
  The key leaves the set when that world is compiled, read or fetched again (`keyOf`), so re-adding it labels again.
- The host is told: main posts `{ kind: 'labelling-stopped', keys }` (the whole set) whenever it changes. The host
  (`worldHost.ts`) keeps that set, ignoring entries that are not strings and a list of another shape. For a removed key:
  - the running label pass's `stopped()` turns true;
  - the labelled world is not saved;
  - a run marked to go again does not start;
  - a later compile labels from the cache only.
- The label pass (`label.ts`, new `LabelDeps.stopped`): once stopped, it asks no next batch, no retry and no second chance.
  A call cut short then counts as `'later'`, not as a quick failure, so it cannot add to the no-model strikes. The log line
  says `; the world was removed, the rest was not asked`.
- Tests, each shown red against the code before the change:
  - worldClient: after a removal, six requests (next batches and retries) start 0 CLIs and post no `llm-started`; after a
    compile they label again.
  - worldLabel: removed mid-pass, at most the calls already on their way (no more than `LABEL_CONCURRENCY`). Before the
    change it was 25.
  - worldHost: no save and no second run once removed, and labelling resumes when main takes the key back.

### Important 2: a failed touch still asks for the background update (5aead2b4)
- `useOpenWorld.open()`: when `worldTouchSource` fails or rejects, the update is still asked for, from the entry the pane
  shows (a ref to the last list rendered). A token repo, or a key the pane does not show, is still not updated.
- `world:touch-source` now logs a failure with `console.warn('[world] marking a world opened failed:', code)`. It logs the
  error code only (`EPERM`, or `unknown`), never the message (it names the user's folder) or the key. Main's console is
  the app log.
- Tests:
  - renderer: a failed or rejected touch still calls `worldUpdateSource` and sets the "Sign in needed" state. 2 of the 4
    new tests were red before the fix.
  - ipc: only the code reaches the log.

### Ruling: an in-process read/write lock for the sources registry: adopted (c380d8fc)
- `list()` and `get()` now take their turn on the registry's existing `serial` chain, so no write renames onto
  `sources.json` while a read in this process holds it open.
- An exclusive chain rather than a shared-read lock: the file is a few KB, and reads are rare (opening the home, opening a
  world). Concurrent reads would save nothing measurable.
- `renameWithRetry` (B4) stays as well, for readers outside this chain (another process, an antivirus scan).
- Test: a write waits while a read is held, so `readFile` is called once and `rename` is not called. It was red before the
  change ("called 2 times").

### Is the B4 root cause confirmed by run 44930445183? No, it is inferred.
- I downloaded the run's `playwright-traces-windows-2` artifact (trace and error context of the failing test and its
  retry) and read its `--log-failed`.
- The failure is the one fixed: `lumopolis-private-repos.spec.ts:247`, where `updateReplies` stayed at 0 for 60 s on both
  attempts.
- The artifacts cannot name the cause:
  - the trace holds only Playwright's own steps; there is no main-process log and no IPC record;
  - the recorder pushes a reply only when `world:update-source` finishes, so 0 replies cannot tell "never asked"
    (touch failed) from "asked and never answered".
- So the EPERM cause is inferred from the local repro: a rename racing two reads failed 531 of 2000 times, and 0 with the
  retry.
- Since round 1 the cause cannot recur in this way, on three counts: reads are serialised, the rename retries, and the
  renderer updates even when the touch fails. A touch failure now also leaves its code in the app log for next time.

### Minor items
1. **Gate limit lined up with the CLI (245daf5f).**
   - The gate gave a started call `LABEL_CALL_TIMEOUT_MS` (120 s) from admission. Main then spends time before the CLI
     starts (settings, launch env, proxy), and the CLI's own 120 s starts after that, so a reply near the CLI's limit was
     dropped.
   - New constants in `label.ts`: `LABEL_PREP_ALLOWANCE_MS = 30_000` and `LABEL_ANSWER_LIMIT_MS = 120 s + 30 s`. The gate
     uses `LABEL_ANSWER_LIMIT_MS`, and the host's `LLM_TIMEOUT_MS` (already 150 s, counted from `llm-started`, the same
     moment) is now defined as it. One figure, one start.
   - Test (red before): a CLI answering at 29 s + 119.999 s is delivered; a call that never answers is answered null at
     exactly 150 s and its CLI aborted. The test also pins host = gate.
2. **B1 ordering pinned (49b42156).**
   - A made-up EC private value 0x01..0x20 over a fixed key's real public point is removed in SEC1 and PKCS#8, wrapped at
     64 and re-wrapped (64/50, 50/64, 76/64), with nothing flagged and no line left.
   - Measured without B1's line: the PKCS#8 64/50 layout was only flagged for 65 of 200 seeded public keys; the test uses
     seed 1, one of them. Red with B1's line taken out, green with it.
   - Rationale: removal is the fail-safe choice for a real structure with a real public key. The constant fakes (zero, 1,
     FF, fill) are still only reported.
3. **B2 stays tied to `indexOf` (a03494f2, comment only).**
   - A string primitive can be watched only through the methods it is read with. Any measure that does not know them is a
     clock again, the thing that flaked.
   - A visitor rewritten to read some other way fails the test at once (0 covered in 0 calls) instead of passing
     unwatched, so the coupling cannot hide a regression.
4. **B3 ratios recorded (a03494f2).**
   - Measured on this code (Windows laptop, three plain runs and one under coverage): 4N/N 2.80–5.22 against the limit 8,
     and against plain code 0.78–1.48 against the limit 4. That is at least 1.5x and 2.7x inside the limits.
   - The two planted bugs measured 19.8 and 130.7. The figures are now in the test's comment.
5. **Slot-hold figure corrected** in Concerns above. It is 130 s after the null answer (120 + 10), not 10 s: up to 250 s
   from the gate's start before round 1, and up to 280 s now that the gate's limit is 150 s.
6. **One gate per process (c7d23e43).**
   - `createWorldClient` uses a module-level gate unless `opts.llmGate` is given, so a second client cannot double the
     limit of 4.
   - Test (red before: 5 CLIs ran): two clients without a gate run 4 between them, and the fifth starts when one ends.
     Other tests pass their own gate so no slot carries between tests.

Not in this round: M7 (cancel killing `claude -p`), parked.

### Round 1 verification
- Commits: 1fbf8d57, 5aead2b4, c380d8fc, 245daf5f, c7d23e43, 49b42156, a03494f2. Pushed to main.
- CI: Tests run 44954477988 succeeded on all 17 jobs at the first attempt, with no re-runs.
- Local:
  - typecheck (node, web, test) is clean; eslint shows no new warnings.
  - The world files (`src/main/world/**` and `lumopolisOpen.ts`) are at 100% lines, functions, branches and statements.
  - The renderer World tests pass (768), and `mainIpcMemory` passes run alone (369).
  - Full `vitest run --coverage`: 29164 passed, 50 skipped. Lines 99.64, functions 98.96, branches 98.54,
    statements 99.27.

## Round 2

Commits: 6c9d0595 (N1, N2, N3) and 2e4448f9 (N4, N5).

- **N2: a read no longer takes a removed world back.**
  - `keyOf(root, opened)` clears the removed key only when `opened` is true. That is compile, relayout, and `get` with a refresh, which is the pane's get when a person opens the world.
  - `read` (an agent's world tool, Ask) leaves the world removed, and so does Ask's own `get(root, { refresh: false })`.
  - Ask goes through `get` before it reads, so leaving out `get` alone would not have closed the hole.
  - Test (worldClient): the world is removed, then read and loaded the way Ask does. The host is told nothing new, and a labelling request for the world starts no CLI. The pane's get then takes it back, and it labels again.
- **N1: a host that starts while worlds are removed is told at once.**
  - `start()` posts `labelling-stopped` right after `init` when the removed set is not empty, before any call can reach the host.
  - Test: a world is removed, the host exits, and the next host (started by a compile of another world) receives `init`, `labelling-stopped [K]`, then `call`. A host started while nothing is removed is told nothing.
- **N3: the no-host test now sends a real request.**
  - The world is removed while no host runs. An agent's read starts the host, and a labelling request for the world starts no CLI.
  - After a re-open, the world is removed again while posting `labelling-stopped` throws. Its next request still starts no CLI and is answered null.
  - Red with main's `!removed.has` check taken out (llm called once).
- **N4: the host test waits for a signal, not a timer.**
  - New optional host dep `onLabelRunEnd(key)`, called in the label run's `finally`. The test waits for the run's end, then checks there is no second ask and no save.
  - For the compile while removed, the compile's own answer is the signal. labelLater would start a run, and that run would ask, inside the compile's turn in the queue, before the answer is posted.
  - I took each of the three host guards out alone. The loop guard leaves the run unended (red). The labelLater guard gives two asks right after the compile answers (red). The labelOnce save guard saves the world (red).
- **N5: a stopped pass reads no excerpts.**
  - `labelBatch` checks `pass.stopped()` first, before collecting excerpts and before the cache lookup.
  - This alone would have stripped cached labels from a world compiled while removed, because the host's cache-only passes also carried `stopped`. So `depsFor` now gives `stopped` only to the label run's own pass (`stoppable`).
  - The host test pins which compiles carry it: `[false, true, false, false, false, true]`.
  - worldLabel: a world removed before the pass reads no excerpt (red before: 5 reads). The comment's claim is asserted: a reply that lands after the removal is kept, both its labels and its cache entry.
- **M2 release-note line (for the coordinator to carry):**
  - "Secret scrubbing: a short EC private key in PKCS#8 that is re-wrapped at uneven line lengths is now always removed. Before, about 1 such key in 600 could go out whole, only named in a note, when its random part held few distinct characters (keyMaterial: a verified key's body is also judged from its private value on, without its fixed header)."

### Round 2 verification

- Each new or changed test failed before its fix. The N3 and N4 tests were also shown red with the old guards taken out, one at a time.
- World suites: 40 files, 1123 passed and 4 skipped.
- label.ts, worldClient.ts and worldHost.ts are at 100% lines, functions, branches and statements.
- mainIpcMemory run alone: 369 passed. The main-thread tests: 45 passed.
- typecheck:node, typecheck:test and eslint on the changed files are clean.
- CI: Tests run 44958329809 succeeded, 17 of 17 jobs, no re-runs.

## Round 3

Commit: 25951f00.

- **A: a stopped pass that is taken back before its save is no longer saved as it is.**
  - `labelOnce` latches the stop for its pass. `wasStopped` is set the first time the pass's `stopped()` sees the world removed, and it stays set. `depsFor` now takes the `stopped` function itself, instead of round 2's `stoppable` flag.
  - In the serial block, a pass that was ever stopped skips `saveCompiled` of its own output, even when the generation is unchanged. It takes the from-cache recompile path instead: the stored world is compiled again with the label cache only, so every cached label (including replies that landed before the stop) comes back.
  - A pass that was never stopped saves as before.
  - I chose not to set `run.again`. A batch that was not cached when the pass stopped is asked on the next compile or watcher change, as before round 2. Setting `run.again` would start a new run of model calls on its own.
  - Test (worldHost): a label run is in flight and the world is removed. Its call comes back null, and its next batch sees the stop. A pane open then takes the world back before the pass reaches its save. The saves are `['cached', 'cached']` with no `'blank'`, and there is one ask in all.
  - Red before the fix: `expected [ 'cached', 'blank' ] to not include 'blank'`.
- **B: `WorldGetOptions.refresh` now documents its second meaning.**
  - `false` is a read, and the default (the pane's `world:get`) is a person opening the world. Only a person opening takes a removed world back, so a pane path that opens a world must keep it on.
  - I documented it and did not split it into an `opened` option. Ask is the only caller that turns refresh off, and a split would change the IPC handler and its tests for the same behaviour.

### Round 3 verification

- World suites: 40 files, 1124 passed and 4 skipped.
- label.ts, worldClient.ts and worldHost.ts are at 100% lines, functions, branches and statements.
- mainIpcMemory run alone: 369 passed.
- typecheck:node, typecheck:test and eslint are clean.
- CI: Tests run 44961630155 succeeded, 17 of 17 jobs, no re-runs.
