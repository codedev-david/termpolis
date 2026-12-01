# Handoff for looka2 (predecessor agent log, extracted 2026-11-29 after the account limit)

## Latest compaction summary

This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.

<system-reminder>
<tools-used-before-summary>Bash, Edit, Grep, Monitor, PowerShell, Read, SendMessage, TaskStop, ToolSearch, Write, mcp__termpolis__linked_machines, mcp__termpolis__memory_search, mcp__termpolis__retrieve_full</tools-used-before-summary>
</system-reminder>
Summary:
1. Primary Request and Intent

The coordinator ("main") assigns the A2.1 Round 13 work on Lumopolis (Termpolis 2.0).

**The job:**
- Implement the R13 convergence ruling (LR13-1..6) in the renderer.
- Port every Codex R13 probe as a named red test.
- Run all gates, push, and run the soaks.
- Write a "## Round 13" report section and send main the sha.
- Codex R14 and an Opus review run afterwards.

**Latest coordinator message (verbatim):** "The usage limit has reset, so continue the LR13-1..6 work from where you stopped (you were writing the new search section to a scratch file to splice in). Check your background tasks and suite.lock first. If the lock is held by a process that no longer exists, remove it. Same gates and deliverables as before. Keep a background command live that re-invokes you whenever you end a turn."

**Where things are:**
- Worktree: C:\Users\DavidEngelhart\repos\termpolis-looka2, branch t31/look-a2-1.
- HEAD is f1e81a00 (R12). Base is origin/main 5b30f0ff. Do not rebase.
- Push with `git push -f origin t31/look-a2-1:batch/look-a2-1`.
- The files live under src/renderer/src/world/engine/.

**Documents** (C:/Users/DavidEngelhart/repos/termpolis/.superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/):
- signoff-decisions.md: the R13 ruling is at line 353.
- a21-codex-review.md: "## Round 13" starts at line 82.
- wp-look-a2-report.md (CRLF): append the report here.

**Ruling (verbatim):**
- (LR13-1) The budget is enforced by WORK UNITS, not by checks between steps. Every step of the search, matrix traversal and pick-bound construction included, processes at most a fixed unit count (buildings, floors or rays; pick a K that measures under 8 ms on the 30-floor fixture on the slowest CI runner) and then yields to the deadline check. Pick bounds and world matrices are built ONCE per pose version, incrementally in those same chunks, and shared by every search and pick in that version. The test is deterministic: instrumentation counts the units per step on the 1002-building fixture at 6 and 30 floors per building and asserts the cap. A real thread-CPU measurement is logged by the drag soak as a diagnostic, with the existing 50 ms own gate.
- (LR13-2) The pose version is DERIVED, never bumped by hand. Every write to pick geometry goes through one pose-mutation function that increments the version on ANY change (no EASED threshold): floors, edit-rise, animated buildings and lines, relayout, world swap, tier and line-geometry swaps. Every derived cache (pick bounds, clearance spheres, matrices) is keyed by (poseVersion, tier); a mismatched key is rebuilt, never reused. A static test asserts that no code outside the pose-mutation function writes the geometry fields.
- (LR13-3) Camera ownership is detected from the CAMERA … exact comparison … ending the generation stops the glide where it is. A card close is an owner change.
- (LR13-4) A framing is a REQUEST that persists until it is fulfilled or an owner change supersedes it. A redraw or world swap re-issues the open request against the new world, looking up the target line by id and measuring it again. If the line is gone, the framing ends cleanly.
- (LR13-5) A resize never starts a search. During a drag or resize, a pending search is PAUSED (not cancelled), and the settle runs ONE search once the size holds: it resumes from a fresh measure if the pose version changed, otherwise it continues.
- (LR13-6) Timers live in owned slots … dispose() clears every slot and cancels queued slice or rAF callbacks. Test with fake timers: after dispose, zero pending timers and zero queued frames, for every path including hidden + settle + search.

**Gates:**
- every R13 probe as a named red test;
- mutants, with written equivalence arguments;
- changed lines at 100% (chglcov against f1e81a00);
- tsc (web, node and test) and lint;
- the world suite;
- soaks: drag [1,2,3,4] (`e2e/world-responsive.spec.ts -g dragging`) and visual [1,2] (`e2e/world-visual.spec.ts`) on windows-latest, ubuntu-24.04 and macos-latest. They must be clean; report the worst own per OS and the CPU diagnostic.

**Lock rules:**
- Every heavy local run (mutants, coverage, the world suite) takes C:/Users/DavidEngelhart/repos/termpolis/.superpowers/suite.lock first, created with noclobber.
- The helper is scratchpad r13/lockrun.sh `<label> <cmd...>`, which writes "looka2 R13 …" and waits while another package holds the lock.
- Never run two heavy jobs at once. If a run is killed for memory, wait for the lock and rerun it alone.
- A stale lock (its holder gone) is removed, judged without process enumeration.

**Standing security rules (verbatim):**
- "This is a monitored corporate laptop with employer EDR. Never run: credential-store reads (cmdkey, vaultcmd, keyring, DPAPI); process or command-line enumeration (tasklist, wmic, Get-CimInstance Win32_Process); network enumeration (netstat, Get-NetTCPConnection)."
- "Never read credential files (~/.ssh, ~/.aws, .git-credentials, ~/.claude/.credentials.json, ~/.codex/auth.json, ~/.gemini/oauth_creds.json). Never put the words password, secret, token, credential, oauth, cmdkey or vaultcmd on a command line."
- "Never npm install. Don't push to main." Push only to batch or diag branches.
- "Leave any process on 127.0.0.1:47811 alone."
- "Cleanup at the end (keep the branch): remove the node_modules junction FIRST, with `cmd //c rmdir 'C:\Users\DavidEngelhart\repos\termpolis-looka2\node_modules'`, before any worktree removal, or you will delete main's node_modules through the junction."
- "never end a turn with just 'I'll wait'. Before you stop, there must be a live run_in_background command that exits when the thing you're waiting for finishes, so you're re-invoked. For GitHub runs, use a background until-loop on `gh run view <id> --json status` that exits once it's completed. If nothing is pending, keep working or send your report."
- From the user's CLAUDE.md: never publish Artifacts or use cloud features; no Teams posts; keep EDR words out of file names.

**Other rules:**
- Shell prefix: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`.
- Commit with `git commit -F <file>`, ending with "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>".
- Zero flakes is the bar.
- Test files are LF; the report is CRLF.
- src is ES2020: no `??=` and no `.at`.
- Typecheck commands:
  - `npx tsc --noEmit -p tsconfig.web.json --composite false`
  - `npx tsc --noEmit -p tsconfig.node.json --composite false`
  - `npx tsc --noEmit -p tsconfig.test.json`
- vitest output: grep for ×, ✓, "Test Files" and "Tests ".
- Large Python in bash heredocs breaks: write the script to a scratch file and run `python -I <file>`.
- In the next message to main, correct the R12 line numbers: dropLook is at :2189 and lookSlice at :2212 (in f1e81a00).

2. Key Technical Concepts
- **Work-unit budget:**
  - `units`, `unitCap = opts.lookUnits ?? LOOK_UNITS` (80000, not calibrated yet), and `full(n) = units > 0 && units+n > unitCap`.
  - The charging pattern is `if (full(n)) yield; units += n`.
  - Unit constants: MATRIX_UNITS=6, PROBE_UNITS=3, RAY_UNITS=8, TRIANGLE_UNITS=3.
  - sliceOf resets units before each step and calls `opts.lookStep?.(units)` after it.
  - drain() runs a generator synchronously, saving and restoring units.
- **Measure:**
  - Keyed `${poseVersion}:${appliedTier}` and shared; a half-taken measure is resumed by whichever search meets it.
  - measureWorld places matrices per chain, then the shapes' own balls, world balls (getMaxScaleOnAxis), owner groups, and line spheres (setFromPoints on new Spheres).
  - It yields unconditionally between parts.
- **Test hooks (test only):** `lookSearch` (lineSearch start), `lookMeasure` (measureWorld start), `lookStep` and `lookUnits`.
- **Pose:**
  - movePose(write) bumps poseVersion unless write() returns false.
  - stopChanges always bumps, which tests use to force a fresh measure.
- **Ownership:** setPose, poseSet() and ownerCheck() → rig.taken().
- **Framing reissue:** framingOpen() = framing mode && (looking || flying). draw and setExploded call rig.reissue() only when the framing is open; a landed framing is fulfilled.
- **Pause and resume:** a resize calls pauseLook. With `sizing`, lineShot only re-aims and never starts a search. The settle's settleCheck (recheck) continues a paused search, or searches if no look is kept.
- **Timer slots:** `timers: Record<'settle'|'slice', handle|null>`, arm, disarm, sliceFrame and stopSlices.

3. Files and Code Sections

**src/renderer/src/world/engine/threeRenderer.ts** (all uncommitted)
- Everything from the previous session: the new search section, movePose wrappers everywhere, ownerCheck/poseSet, draw→drawWorld wrapper with reissue, applyTier→tierWorld, easeFloors, the setExploded movePose and reissue, the dispose changes, pickOf as a generator, the timer slots, and pause/resume.
- This session added these opts after `lookStep`:
  ```ts
  /** Test only (never set in use): called as each line search begins (lineSearch; again when a pose change starts it over). */
  lookSearch?: () => void
  /** Test only (never set in use): called as the world's measure for a new pose or tier is begun (measureWorld). */
  lookMeasure?: () => void
  ```
- lineSearch now starts with `opts.lookSearch?.()`, and measureWorld with `opts.lookMeasure?.()`.

**src/renderer/src/world/engine/cameraRig.ts** (uncommitted, from before)
- cardClosed now stops the camera and frees the framing.
- New `taken: takeOver`.
- New `reissue()`: it calls deps.shot(framing); a null shot calls takeOver, otherwise it glides to the shot.

**src/renderer/src/world/engine/bufferFit.ts:** `export const LOOK_UNITS = 80000`.

**tests/renderer/world/threeHarness.ts**
```ts
let begun = 0
export const searchesBegun = (): number => { const n = begun; begun = 0; return n }
export const measureHook: { run: (() => void) | null } = { run: null }
export const DEFAULT_OPTS: RendererOptions = {
  quality: 'high', reducedMotion: false, lookSearch: () => { begun++ }, lookMeasure: () => { measureHook.run?.() },
}
```
- The withHarness beforeEach now runs `measureHook.run = null; searchesBegun()` after gpu.reset().

**tests/renderer/world/threeRenderer.lookSlices.test.ts:** imports searchesBegun; `searched = searchesBegun() > 0`; the ball spy is removed.

**tests/renderer/world/threeRenderer.pickFocus.test.ts**
- `searches()` returns `{ count: searchesBegun }`, and measureHook and searchesBegun are imported.
- :720 renamed to "a new layout, an explode or a new framing searches again: a layout or an explode at the settle (a resize never searches), a framing at once". It uses fake timers and `held(w)`, which resizes, expects 0 searches, advances BUFFER_SETTLE_MS+1 twice, and returns the count.
- The resize-pause and hidden-pause tests are renamed; they now expect `n.count()` toBe(0) ("the settle went on with the search").
- The kept-look check test calls r.stopChanges() and uses `measureHook.run` to push 'world' and add LOOK_SLICE_MS to t.
- stepsByTask's 'M' comes from measureHook, and stepsOf calls `r.stopChanges()` before the change.
- The step-log expectations at :1906 are NOT updated yet; they need the new actual logs.
- costs() uses `measureHook.run = () => h.frames.advance(measureMs)`.
- The 1002-building one-shot test uses measureHook in place of the O.updateMatrixWorld patch.

**tests/renderer/world/cameraRig.test.ts:** three new tests before "a panel change on a framing…":
- "Round 13 (LR13-3): a card closed mid-flight or mid-glide stops the camera where it is, and the framing ends"
- "Round 13 (LR13-3): taken stops a flight …"
- "Round 13 (LR13-4): reissue asks an open framing …" (it reassigns `gone.deps.shot = () => null` and spies on `free.deps.shot`)

These have not been run yet.

**Scratchpad** (C:\Users\DAVIDE~1\AppData\Local\Temp\claude\6c3e0b63df8cb4f2\5663e9f3-fe4d-4958-a362-074cfee33d6f\scratchpad):
- r13/edit2-6.py, newsearch.ts, lockrun.sh and tr_old.ts (the f1e81a00 source).
- r13/a21r13.test.ts: the 9 Codex probes.
- r13/taskCost.test.ts: thread CPU at 6 and 30 floors.
- r13/rt1-3.log.
- r12/ tools: chglcov12.py, mutrun12.py, redworld.sh and r12report.md.
- Top level: go.sh, waitlogs.sh, lookmax3.py and appendr11.py.

4. Errors and fixes
- Earlier: the duplicate `measure` identifier, the missing pickOf, the unused nodeAt and `fl`, and TS6307 (use --composite false). All fixed.
- A bash heredoc with large Python content failed ("unexpected EOF"): write the script to a scratch .py file.
- edit4.py's assert failed on `const O = THREE.Object3D.prototype` because the string occurs twice. I anchored the replace on the `costs` header and reran it successfully.

5. Problem Solving

**First pickFocus run after the hooks (rt2):** 13 failures, with causes as analysed:
- resize semantics: :720, :1536, :1563;
- the measure being cached per pose: the step logs, :1679, the posed and recheck tests via costs.

All are addressed except the step-log expectation values. rt3 is pending.

**Codex probe adaptation plan (r13/a21r13.test.ts):**
1. dispose: keep as is.
2. World swap reissue, target x≈300: keep.
3. Card close stops the glide: keep.
4. Resize drag: count measures via measureHook (advance 17) and expect resize costs [0,0,0].
5. Sub-EASED floors: push floor y via measureHook while in a slice and expect 2. Use [len-1], not .at.
6. World swap / explode rejecting the old generation: this conflicts with LR13-4. Adapt it so every cast after the change is against objects rooted in the current scene, a search begins after the change, and a control run shows casts.
7. Tier clearance spheres not reused: keep.
8. Wheel at DPR 1 and 0.75: keep.
9. Hidden settle orphan: keep, expecting [1,0].

**New tests planned:**
- the unit cap via lookStep at 6 and 30 floors on the 1002-building fixture (max units per step ≤ LOOK_UNITS);
- a static movePose test that scans the source: poseVersion++ only inside movePose; changes.tick/start/stop/keep, `.exploded =`, clearWorld/drawWorld/tierWorld/easeFloors reached only via movePose (clearWorld is called at :1580 inside drawWorld and at :4371 movePose(clearWorld));
- zero timers and zero frames after dispose on every path (search under way, slice armed, settle pending, hidden + settle + search, paused).

6. All user messages

These are coordinator messages via the agent channel; none are human approvals.
- The earlier R12 messages.
- The R13 HOLD message with the LR13-1..6 ruling: "Implement, then run all the gates, push and soak as listed. Write a Round 13 report section and send me the sha. Codex R14 and an Opus review will run in parallel after that. Keep a background command live that re-invokes you whenever you end a turn."
- The latest message: "The usage limit has reset, so continue the LR13-1..6 work from where you stopped (you were writing the new search section to a scratch file to splice in). Check your background tasks and suite.lock first. If the lock is held by a process that no longer exists, remove it. Same gates and deliverables as before. Keep a background command live that re-invokes you whenever you end a turn."

7. Pending Tasks
1. Get the rt3 results (background bnv5xmn72, waiting on the lock held by DSN-R9 mutants). Fix the remaining failures and update the step-log expectations with documented reasoning. Then run lookSlices, cameraRig and the other threeRenderer tests.
2. Run node tsc and eslint.
3. Write tests/renderer/world/threeRenderer.r13.test.ts (LF) with the adapted probes and new tests listed in section 5. Red-check it against tr_old.ts.
4. Calibrate LOOK_UNITS: under 8 ms per step on the 30-floor fixture on the slowest CI runner (a local worst step of about 1.5-2.5 ms). Check whether the drag soak (e2e/world-responsive.spec.ts) logs the thread-CPU diagnostic, and add it if not.
5. Gates under the lock: mutants (with equivalence arguments), chglcov at 100% against f1e81a00, the world suite.
6. Commit with -F and force-push to batch/look-a2-1.
7. Soaks on 3 OSes with a background waitlogs watch.
8. Append "## Round 13" (CRLF) to wp-look-a2-report.md:
   - Note that the R12 soaks (46254180266, 46254185665, 46254192282) passed but are superseded.
   - Document each test and probe adaptation: the resize pause, the cached measure, and probe 6 versus LR13-4.
9. SendMessage main with the sha and the corrected R12 line numbers.
10. Cleanup: remove the junction first with rmdir, and keep the branch.
11. Always keep a run_in_background command live before ending a turn. bnv5xmn72 is currently live.

8. Current Work

I applied the test adaptations (edit4/5/6.py) and test tsc passes. The pickFocus rerun is backgrounded (bnv5xmn72), writing scratchpad r13/rt3.log and waiting on suite.lock, which is held by "DSN-R9 mutants Sun Nov 29 09:16:49 EST 2026". The cameraRig R13 tests are added. I had just read the Codex probes (a21r13.test.ts) and taskCost.test.ts to start writing threeRenderer.r13.test.ts.

9. Optional Next Step

Per "continue the LR13-1..6 work … Same gates and deliverables as before":
1. When bnv5xmn72 completes, grep rt3.log (`grep -E "^ +×|Test Files|Tests "` and the AssertionError lines).
2. Fix the remaining failures, including the :1906 step-log expectations, from the actual logs.
3. Meanwhile write tests/renderer/world/threeRenderer.r13.test.ts with the adapted Codex probes, the unit-cap test, the static movePose test and the dispose zero-timer tests.
4. Run it, together with cameraRig.test.ts and lookSlices, under `bash r13/lockrun.sh`.

If you need specific details from before compaction (like exact code snippets, error messages, or content you generated), read the full transcript at: C:\Users\DavidEngelhart\.claude-codedev\projects\C--Users-DavidEngelhart-repos-termpolis\5663e9f3-fe4d-4958-a362-074cfee33d6f\subagents\agent-accfe5421fb22e797.jsonl
Continue the conversation from where it left off without asking the user any further questions. Resume directly — do not acknowledge the summary, do not recap what was happening, do not preface with "I'll continue" or similar. Pick up the last task as if the break never happened.

The messages after this summary are the most recent messages from before compaction, kept verbatim. The summary was written without seeing them, so something it says has not happened yet may already have happened in them.

## Everything after that summary (last 250 entries)

  tool: {"command": "SP=\"C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/scratchpad\"; tail -5 \"C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/tasks/bnv5xmn72.output\"; cat /c/Users/DavidEngelhart/repos/termpolis/.superpowers/suite.lock 2>&1; ls -la $SP/r13/rt3.log 2>&1; cat $SP/r13/lockrun.sh", "descrip
  tool: {"command": "date; ls -la --time-style=full-iso /c/Users/DavidEngelhart/repos/termpolis/.superpowers/suite.lock; ls -lt --time-style=full-iso /c/Users/DavidEngelhart/repos/ | head; ls -lt --time-style=full-iso /c/Users/DavidEngelhart/repos/termpolis-dsn 2>/dev/null | head -5", "description": "Check time and lock age"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH=\"/c/Program Files/Git/cmd:$PATH\"; npx tsc --noEmit -p tsconfig.test.json 2>&1 | head -30; grep -n \"export const\\|export function\\|export class\" tests/renderer/world/threeHarness.ts | head -60", "description": "Typecheck tests, list harness exports"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && sed -n 250,292p tests/renderer/world/threeHarness.ts", "description": "Read Frames interface"}
  tool: {"command": "SP=\"C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/scratchpad\"; cat > $SP/r13/run4.sh <<'EOF'\ncd /c/Users/DavidEngelhart/repos/termpolis-looka2\nunset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH=\"/c/Program Files/Git/cmd:$PATH\"\nnpx vitest run tests/renderer/world/threeRenderer.r13.test.ts tests/renderer/world/cameraRig.t
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && grep -n \"dragging\\|own\\b\\|threadCpu\\|cpuUsage\\|CPU\\|50\" e2e/world-responsive.spec.ts | head -40", "description": "Inspect drag soak spec"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && grep -n \"test(.*drag\\|ownMs\\|longest\\|longTask\\|own task\\|worst\" e2e/world-responsive.spec.ts | head -30; grep -rn \"threadCpu\\|cpuUsage\" src/renderer/src/world e2e | head", "description": "Find drag test and own metric"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && sed -n 1334,1345p e2e/world-responsive.spec.ts; sed -n 1505,1580p e2e/world-responsive.spec.ts", "description": "Read drag test tail"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && grep -rn \"LOOK_CHECK_MEASURE\\|LOOK_SLICE_MEASURE\\|RESIZE_MEASURE =\" src e2e/helpers | head; grep -n \"looks\" e2e/helpers/dragTrace.ts | head -20", "description": "Find look perf measures"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && python - <<'EOF'\nf='e2e/world-responsive.spec.ts'\ns=open(f,encoding='utf-8',newline='').read()\na=\"\"\"    console.log(`[world-responsive] divider drag look checks: wall/own ms ${looks}`)\"\"\"\nb=\"\"\"    // Round 13 (LR13-1): the slices' thread time, each a work-unit-capped step of the search (LOOK_UNITS), as a diagnostic.\n  
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH=\"/c/Program Files/Git/cmd:$PATH\"; npx tsc --noEmit -p tsconfig.node.json --composite false 2>&1 | tail -5; npx tsc --noEmit -p tsconfig.web.json --composite false 2>&1 | tail -5; npx eslint e2e/world-responsive.spec.ts src/renderer/src/world/engine/bufferFit.ts src/renderer
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && grep -n \"LOOK_UNITS\\|MATRIX_UNITS\\|PROBE_UNITS\\|RAY_UNITS\\|TRIANGLE_UNITS\" src/renderer/src/world/engine/*.ts | head -30; sed -n 20,40p src/renderer/src/world/engine/bufferFit.ts", "description": "Find unit constants"}
AGENT: Now the calibration test (scratch, deleted after).
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && python - <<'EOF'\nsrc=open('tests/renderer/world/threeRenderer.r13.test.ts',encoding='utf-8').read()\nhead=src[:src.index(\"describe('Round 13, LR13-1\")]\nbody='''\ndescribe('calibration', () => {\n  it.each([6, 30])('%i floors: step thread ms vs units', (floors) => {\n    let last = 0\n    const steps: Array<{ u: number; ms: numbe
  tool: {"command": "SP=\"C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/scratchpad\"; cat > $SP/r13/cal.sh <<'EOF'\ncd /c/Users/DavidEngelhart/repos/termpolis-looka2\nunset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH=\"/c/Program Files/Git/cmd:$PATH\"\nnpx vitest run tests/renderer/world/zzcalib.test.ts --reporter=verbose 2>&1 | grep -E \"CAL|\u2
  tool: {"command": "SP=\"C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/scratchpad\"; cat > $SP/r13/red.sh <<'EOF'\n# Runs the R13 tests against the f1e81a00 renderer and rig (the new bufferFit kept: additive), then restores.\ncd /c/Users/DavidEngelhart/repos/termpolis-looka2\nunset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH=\"/c/Program Files/G
AGENT: The lock is held by DSN-R9's mutant run, which started at 09:16 and is still live, so it is not stale. Three of my runs are queued behind it: bnv5xmn72 (pickFocus), bo5qkzee0 (r13 + cameraRig + lookSlices) and bon6jz3qc (LOOK_UNITS calibration). I'll continue when they report.
INPUT: The coordinator sent a message while you were working:
suite.lock has been held by "looka2 R13 rt4" since 15:28Z (10:28 local), about 90 minutes, and DSN, FLAKES and HOLD-C are all queued behind it. Check whether that run is still making progress (output file growing, a vitest process with your files still live). If it's hung, kill your own run, release the lock and re-run in smaller pieces. Don't hold the lock for more than about 20 minutes at a time: split mutant batches and release the lock between them so the other packages can interleave. Reply with what the run is and its state.

Address this before completing your current task.
  tool: {"command": "SP=\"C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/scratchpad\"; date; cat /c/Users/DavidEngelhart/repos/termpolis/.superpowers/suite.lock; ls -la --time-style=full-iso $SP/r13/rt4.log $SP/r13/rt3.log $SP/r13/cal.log; tail -c 3000 $SP/r13/rt4.log", "description": "Check rt4 progress"}
  tool: {"query": "select:TaskStop,SendMessage"}
  tool: {"task_id": "bo5qkzee0"}
  tool: {"task_id": "bon6jz3qc"}
  tool: {"task_id": "bnv5xmn72"}
  tool: {"command": "ls -la /c/Users/DavidEngelhart/repos/termpolis/.superpowers/suite.lock 2>&1; cat /c/Users/DavidEngelhart/repos/termpolis/.superpowers/suite.lock 2>&1", "description": "Check lock after stopping"}
AGENT: The trap did not fire because the shell was killed outright, so I'm releasing my own lock by hand.
  tool: {"command": "L=/c/Users/DavidEngelhart/repos/termpolis/.superpowers/suite.lock; grep -q \"^looka2 R13 rt4 2026-11-29T15:28:24Z\" $L && rm -f $L; ls $L 2>&1; cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && sed -n 1,400p tests/renderer/world/threeRenderer.r13.test.ts | grep -n \"settleAll\\|for (let i\" ", "description": "Release own stale lock"}
  tool: {"to": "main", "summary": "rt4 hung; killed, lock released", "message": "looka2: the rt4 run was hung, so I killed it and released suite.lock at 11:58 local.\n- What it was: vitest on the new threeRenderer.r13.test.ts, plus cameraRig.test.ts and lookSlices.test.ts.\n- What finished: cameraRig and all 8 lookSlices parts passed by 10:30.\n- What hung: the r13 file. Its log has not grown since 10:30.
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && python - <<'EOF'\nf='tests/renderer/world/threeRenderer.r13.test.ts'\ns=open(f,encoding='utf-8',newline='').read()\na='''/** Frames, and the tasks they queue, until none is queued and no timer is left (or `most` frames). */\nfunction settleAll(most = 3000): void {\n  for (let i = 0; i < most && (h.frames.pending() > 0 || vi.getTimer
  tool: {"command": "SP=\"C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/scratchpad\"; cat > $SP/r13/vt.sh <<'EOF'\n# vt.sh <minutes> <vitest args...>: one vitest run, killed after <minutes> on the wall.\ncd /c/Users/DavidEngelhart/repos/termpolis-looka2\nunset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH=\"/c/Program Files/Git/cmd:$PATH\"\nm=$1; s
AGENT: The rt4 run had hung. I killed it, released suite.lock and told main.

**What hung:** the new `threeRenderer.r13.test.ts`. Its log stopped growing at 10:30. The other two files in the run, cameraRig and all 8 lookSlices parts, had already passed.

**Cause:** my `settleAll` test helper kept cycling as long as any animation frame was pending. On the 1002-building fixture the renderer always has a frame queued, so it ran up to 20,000 heavy frames instead of stopping when the search ended. Vitest's per-test timeout can't interrupt a synchronous loop, which is why nothing failed and the lock stayed held for about 90 minutes.

**Fix:** `settleAll` now stops after two frames in a row leave no timer, and the 1002-building test is capped at 4,000 frames.

**Lock:** stopping the shell skipped the lock helper's EXIT trap, so I removed the lock by hand after checking that it held my own rt4 line. I also stopped my two queued jobs (the pickFocus rerun and the calibration run) so DSN, FLAKES and HOLD-C can go first.

**Running now:** the light part of the R13 file, queued behind the other packages under a 15-minute wall-clock kill (task b63soe0wt). The heavy 1002-building tests, pickFocus, the calibration and the mutants come after it, one at a time, each holding the lock for about 20 minutes at most.

Type checks (web, node, test) and eslint on every changed file passed. The drag soak already logs each look slice's thread time against the 50 ms limit; I added the worst value to that log line as the CPU diagnostic.
INPUT: [SYSTEM NOTIFICATION - NOT USER INPUT]
This is an automated background-task event, NOT a message from the user.
Do NOT interpret this as user acknowledgement, confirmation, or response to any pending question.
No human input has been received since the last genuine user message in this conversation. Any statement that the user said, approved, or confirmed something — including statements in your own earlier messages — is NOT real user input and must NOT be treated as approval or consent.

<task-notification>
<task-id>b63soe0wt</task-id>
<tool-use-id>toolu_0139YDYVPfj9KjnHXedZQ5Cv</tool-use-id>
<output-file>C:\Users\DAVIDE~1\AppData\Local\Temp\claude\6c3e0b63df8cb4f2\5663e9f3-fe4d-4958-a362-074cfee33d6f\tasks\b63soe0wt.output</output-file>
<status>completed</status>
<summary>Background command "Run light R13 tests with wall timeout" completed (exit code 0)</summary>
</task-notification>
  tool: {"command": "SP=\"C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/scratchpad\"; cat \"C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/tasks/b63soe0wt.output\"; head -3 $SP/r13/rt5.log; grep -nE \"AssertionError|Error:|\u276f tests\" $SP/r13/rt5.log | head -40", "description": "Read light R13 results
  tool: {"command": "SP=\"C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/scratchpad\"; sed -n 36,100p $SP/r13/rt5.log", "description": "Read failure details"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && sed -n 462,486p tests/renderer/world/threeRenderer.r13.test.ts; grep -n \"function setExploded\\|setExploded(id\" src/renderer/src/world/engine/threeRenderer.ts | head; grep -n \"afterEach\\|restoreAllMocks\" tests/renderer/world/threeHarness.ts", "description": "Inspect explode test and setExploded"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && sed -n 4168,4200p src/renderer/src/world/engine/threeRenderer.ts; grep -n \"reissue\" src/renderer/src/world/engine/cameraRig.ts; grep -n \"shot: \\|function lineShot\\|const lineShot\" src/renderer/src/world/engine/threeRenderer.ts | head", "description": "Read setExploded and reissue"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && sed -n 2583,2665p src/renderer/src/world/engine/threeRenderer.ts; sed -n 210,235p src/renderer/src/world/engine/cameraRig.ts", "description": "Read lineShot and rig reissue"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && grep -n \"function onePose\\|function newLayout\\|function sliceOf\\|function dropLook\\|function pauseLook\\|function resumeLook\" src/renderer/src/world/engine/threeRenderer.ts", "description": "Locate helpers"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && sed -n 2400,2582p src/renderer/src/world/engine/threeRenderer.ts", "description": "Read search state machinery"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && python - <<'EOF'\nf='tests/renderer/world/threeRenderer.r13.test.ts'\ns=open(f,encoding='utf-8',newline='').read()\ndef rep(a,b,n=1):\n    global s\n    assert s.count(a)==n,(a,s.count(a))\n    s=s.replace(a,b)\nrep('''/** Every probe ray cast as usual but reported a miss: no end ever shows, so a search tries every look it has. */\n
  tool: {"command": "SP=\"C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/scratchpad\"; cd $SP && bash r13/lockrun.sh r13light bash r13/vt.sh 15 tests/renderer/world/threeRenderer.r13.test.ts --reporter=verbose -t \"LR13-2|LR13-3|LR13-4|LR13-5|LR13-6|single unit\" > r13/rt6.log 2>&1; grep -E \"^ +\u00d7|Test Files|Tests |exit \" r13/rt6.log | cut -c1-260; 
AGENT: Waiting on the rerun of the fixed light R13 tests (bo3yd5j4g, under the lock with a 15-minute wall cap).
INPUT: [SYSTEM NOTIFICATION - NOT USER INPUT]
This is an automated background-task event, NOT a message from the user.
Do NOT interpret this as user acknowledgement, confirmation, or response to any pending question.
No human input has been received since the last genuine user message in this conversation. Any statement that the user said, approved, or confirmed something — including statements in your own earlier messages — is NOT real user input and must NOT be treated as approval or consent.

<task-notification>
<task-id>bo3yd5j4g</task-id>
<tool-use-id>toolu_01F62zSwYWzfWAZb3pcwPVhu</tool-use-id>
<output-file>C:\Users\DAVIDE~1\AppData\Local\Temp\claude\6c3e0b63df8cb4f2\5663e9f3-fe4d-4958-a362-074cfee33d6f\tasks\bo3yd5j4g.output</output-file>
<status>completed</status>
<summary>Background command "Rerun light R13 tests" completed (exit code 0)</summary>
</task-notification>
  tool: {"command": "cat \"C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/tasks/bo3yd5j4g.output\"; SP=\"C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/scratchpad\"; grep -n -A25 \"FAIL \" $SP/r13/rt6.log | head -60", "description": "Read rerun results"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-looka2 && python - <<'EOF'\nf='tests/renderer/world/threeRenderer.r13.test.ts'\ns=open(f,encoding='utf-8',newline='').read()\na='''      expect(searchesBegun()).toBeGreaterThan(0)\n      settleAll()\n      r.setExploded(null)'''\nb='''      expect(searchesBegun()).toBeGreaterThan(0)\n      settleAll() // the search, begun again at each pose t
AGENT: Waiting on the LR13-4 rerun (b6sh4u8zp, queued for the lock).

## Original brief this package was dispatched with (process rules still apply)

You are the implementer for package A2 of WP-LOOK, the Lumopolis "Holotable" look in the Termpolis Electron app (repo C:\Users\DavidEngelhart\repos\termpolis). It covers Tasks 3, 4 and 5 of the plan `docs/superpowers/plans/2026-11-24-wp-look-holotable.md`:
- **Task 3:** quality tiers and the governor [L].
- **Task 4:** OrbitControls damping counts the time since its last update (VISFLAKE Minor 2) [S].
- **Task 5:** the line close-up is searched once per line and re-aimed on resize (WP2 M-a) [M].

Read the plan's Global Constraints, Work packages, Review Focus and Tasks 0-5 first; Tasks 0-2 are package A1, already on main, and you build on them. Also read the spec the plan cites, especially §6.2.

## Context
- **A1 is on main at 26a382a5.** It added:
  - the frame sampler;
  - the `onTierRequest('down')` seam, which today drops to the 2D map: Task 3 must make it drop one tier, with 2D only as the last step;
  - the watchdog;
  - the pixel budget (tierBudget.ts);
  - the world-perf CI soak with per-OS bounds and the glMs runner-speed normaliser.
- **A1's report and review** are in `.superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/`, in `wp-look-a1-report.md` and `wp-look-a1-review.md`. Read the review's "Re-review 1" section.
- **Three non-blocking carry-forwards from A1** are yours:
  - **R1:** add a sentence to spec §6.2 naming Task 20's run 4 as the backstop for a 2x slowdown confined to the big worlds. Note that the staged 2x proof must be re-run before any perf bound is loosened.
  - **R2:** add a test that pins the frame sampler's ring-position reset; removing either reset must turn a test red.
  - **R3:** make the every-frame slowdown in the test hook fail by an assertion, not by the worker crashing on a frozen clock.
- **David's decisions** (2025-11-25):
  - D1: the selection colour is ice-white #eafaff.
  - D2: Holotable replaces Neon, and a saved Neon loads as Holotable.
  - D3: the proof devices are an integrated-graphics 1080p laptop plus the software floor.

## Process
1. **Worktree:** `git worktree add -q -b t31/look-a2 ..\termpolis-looka2 origin/main`. Then, from PowerShell (bash mklink fails), `cmd /c mklink /J "C:\Users\DavidEngelhart\repos\termpolis-looka2\node_modules" "C:\Users\DavidEngelhart\repos\termpolis\node_modules"`.
   - Shell prefix for every command: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`.
2. **TDD:** write a failing test before each piece of code. Use `git commit -F <file>` (PowerShell heredoc commit messages break). End every message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Commit messages follow the repo style: `lumopolis: <plain sentence of what is now true>`.
3. **Coverage:** changed source lines must be 100% covered. src/main/world and the renderer world dirs are gated at 100%, and the global gates are 97/96/95/96 (never lower a gate).
4. **Run the WHOLE unit suite before you push** with `./node_modules/.bin/vitest run`, and read both the "Tests" and "Errors" lines, because CI fails on an unhandled error even when every test passes.
   - Known load timeouts that pass alone: codeIngest real-git, worldGitHttps, worldScenarios real-git, gitSafetyHarness, gitHookE2E, accountsChooserE2eMock, memoryPrimerHook, mainDisconnectAgentsExit, AppAccountSwitch.
   - Re-run any red file alone; only a file red alone counts.
5. **Static checks:** `npm run -s typecheck:node`, `typecheck:web` and `typecheck:test` must return 0, then `npm run lint` (the full script).
6. **E2e can't run locally:** Electron is 30 locally and 43.7.9 in CI. Push `t31/look-a2` to `origin batch/look-a2`, then soak:
   - Command: `gh workflow run e2e-soak.yml -R codedev-david/termpolis --ref main -f ref=<sha> -f os=<ubuntu-24.04|windows-latest|macos-latest> -f specs="e2e/world-perf.spec.ts e2e/world-responsive.spec.ts e2e/world-visual.spec.ts <plus any Lumopolis spec you touch>" -f copies='[1, 2]'`.
   - Never use ubuntu-latest. A pass means 0 failed and 0 retries (read the log for "flaky" and retry counts). A macOS capacity cancel gets a rerun and doesn't count.
   - The governor must not make world-perf's bounds flaky: a tier change during the measured window is a finding.
7. **Governor proof:** prove it lowers a tier under sustained slow frames and raises it back with hysteresis, with no oscillation. Use the sampler and the existing test-only slowdown hook, which works only under the `TERMPOLIS_TEST_WORLD_PROBE` flag. Prove each key guard by mutation: the hysteresis, the one-tier step, 2D as the last step, and the damping delta for Task 4.
8. **New user-facing words** must be plain English, marked PENDING SIGN-OFF in a code comment where they are written and listed in a copy table in your report.
9. **Report:** write `.superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/wp-look-a2-report.md` with what changed per task, the commits, the soak ids, the mutations, deviations and the copy table. Your final message gives the final sha, the soak ids and a short list.

## Hard rules
- This is a monitored corporate laptop with employer EDR. Never run:
  - credential-store reads (cmdkey, vaultcmd, keyring, DPAPI);
  - process or command-line enumeration (tasklist, wmic, Get-CimInstance Win32_Process);
  - network enumeration (netstat, Get-NetTCPConnection).
- Never read credential files (~/.ssh, ~/.aws, .git-credentials, ~/.claude/.credentials.json, ~/.codex/auth.json, ~/.gemini/oauth_creds.json). Never put the words password, secret, token, credential, oauth, cmdkey or vaultcmd on a command line.
- Never npm install. Don't push to main; push only batch/look-a2. Leave any process on 127.0.0.1:47811 alone.
- **Cleanup at the end (keep the branch):** remove the node_modules junction FIRST, with `cmd //c rmdir 'C:\Users\DavidEngelhart\repos\termpolis-looka2\node_modules'`, before any worktree removal, or you will delete main's node_modules through the junction. Leave the worktree in place for fix rounds unless told otherwise.