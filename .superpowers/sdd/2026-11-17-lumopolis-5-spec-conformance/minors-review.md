# Review: t36/minors (07463c0c), five deferred items

Scope: `git diff origin/main...HEAD` in `termpolis-minors` (13 files, +479/-45). Read against the code and the deferral text (deferral-audit rows 63, 67, 88, 89, 103; wp4a-review, wp4a-rereview-2/4, wp7-rereview-1), not against minors-report.md. Nothing in the repo was edited.

| Severity | Count |
|---|---|
| Critical | 0 |
| Important | 1 (I1) |
| Minor | 7 (m1 to m7) |

## Per item

| Item | Verdict | Note |
|---|---|---|
| #67 N3 (`{}` costs 8 calls per compile) | Fixed, one gap (I1) | A reply that describes nothing is stored under `sha('held\n' + key)` as `{heldAt, reply}` and served for 24 h (`label.ts:1094-1108`, `1143-1150`, `1163-1174`). The described cache is read first, so a real reply always wins. The key is `sha(LABEL_PROMPT_VERSION + prompt)`, and the prompt carries the excerpts and context, so an edited file, a new prompt version or a different grouping is a new key. A clock set back (age < 0), a wrong shape and an unreadable reply are all misses. A null or non-JSON reply (no agent, timeout, refusal text) is not held. The second-chance batches are held too, so the next compile makes 0 calls (`worldCompile.test.ts:741-749`). The key is not per agent or model (I1). |
| #63 (tracked files in skip folders reach the code graph) | Fixed; folder choice defensible | `inTrackedSkipPath` (`repoFileList.ts:75-77`) drops tracked files under every skip folder except `OWN_OUTPUT_DIRS` (build, out, dist, vendor, target, obj, coverage), plus `.min.js`/`.bundle.js`, plus any folder holding a committed `pyvenv.cfg`. It applies to the submodule listing too, since the filter runs after `mergeListings` (`:365`), and a submodule under a dropped folder is not followed (`:370`). See m3, m4, m5. |
| #88 (WP4a M1-M11) | Confirmed fixed (no code in this branch) | Checked in the code at HEAD: M1 `runPct.set(key, scans ? runPct.get(key) ?? 0 : 0)` and `runPct.set(early, runPct.get(early) ?? 0)` (`worldHost.ts:971`, `1090`); M4 `FIRST_MAP_WAIT_MS = 10_000` (`worldHost.ts:456`); M6 `forRun` (`worldHost.ts:554-560`, `1114`); M7 `readCount` counts reads that succeeded (`compile.ts:1045`); M9 `stopped` flag (`readCap.ts:25-32`); M11 `until` throws (`worldFirstMap.test.ts:99`). M3 and M10 per the report and wp4a-rereview-2 (m1-m7 table). The deferral row's "progress rules" are also covered by rereview-4's M1 (`readBeat`). Rereview-2's later N3-N7 are different items; they are not in row 88 and were not re-checked. |
| #89 N2 (Rust attribute with an inner `]`) | Fixed | `attrsAbove` now counts bracket depth back to the opening `[` (`langImports.ts:293-299`), still bounded by `RS_ATTR_SPAN` and stopping at `;{}`. Traced `#[cfg(any(a, b[0]))]`: the inner `[` takes depth 1 to 0, the outer one breaks. A `]` inside a string literal in an attribute would still miscount (rare, harmless: it only stops skipping). |
| #89 N3 (Kotlin `class Box<T : Any>`, `@Ser data class Z`) | Fixed, slower worst case (m6) | `KT_TOP` takes leading annotations and `<...>` parts anywhere in the head. Both deferral examples now name `Box`/`Z`. |
| #89 N5 (9+ annotations on a Kotlin/Swift function) | Fixed | I checked main's regex: 12 stacked annotations, one per line, were already matched (the `^` restarts on a later line), so the real gap was 9+ on the `fun`'s own line. The new `(?:@...[ \t]+)*` run cannot cross a newline and is linear (2-37 ms at 1.6 MB in my runs). See m7. |
| #103 (multi-source-root Java, `TYPE_CHECKING`) | Done | Two compile tests in `worldLangLines.test.ts:134-188` assert exact line pairs across main/test and java/kotlin roots in four modules, and both imports under `if TYPE_CHECKING:`. |

Old tests changed: each one pinned the behaviour the item changes. `worldLabel.test.ts` `store.size 0` asserts become held entries (and the test now also proves the 24 h expiry); `worldCompile.test.ts` 4 calls become 3 (the scoped naming pass now takes the held reply instead of re-sending the same prompt, and the test now pins which prompts were sent); `worldLangImports.test.ts` `#[path = x([1])]\nmod nested;` now expects `[]` (the old expectation was the N2 bug); `worldScenarios.test.ts` "vendored" now asserts the exact listing instead of `toContain('node_modules/x/index.js')` (the #63 bug). The cache-key test got stronger (it now checks the two passes share no key). None was loosened to hide a regression.

## Important

### I1. A held `{}` is not keyed by agent or model, so switching the Lumopolis agent does not re-ask for 24 h
- Where: `label.ts:1084` (`key = sha(LABEL_PROMPT_VERSION + prompt)`), `label.ts:1094-1095` (`heldKey = sha('held\n' + key)`), and the model choice at `index.ts:2808-2814` (`worldSettings.get().worldAgent` plus `cheapModelFor`).
- Failure scenario: the person's Lumopolis agent is Codex or Gemini and its cheap model answers `{}` for a project (or for its first batches). The map stays undescribed, so the person does the obvious thing and switches the Lumopolis agent to Claude in Settings and opens the world again. Every batch hits the held entry from the other model, `pass.llm` is never called, and the map stays undescribed until the hold runs out a day later. Nothing tells them; the only trace is the `[world label]` log line. There is no "ask again" control and no way to clear `world/label-cache/` from the app.
- Note: the described cache is not per model either, but a described reply is a good answer whichever model gave it. A held `{}` is a statement about one model's behaviour, so it must not outlive a model change.
- Fix: put the agent and model id in the held key only, for example `sha('held\n' + agent + '\n' + model + '\n' + key)`. `labelBatch` would need the id through `LabelDeps` (index.ts already has it when it builds `llm`). A test: hold under model A, then label with model B, and assert B is called. Alternatively drop the held entries when `worldAgent` changes, but the key is simpler and also covers a catalog change of the cheap model.

## Minor

### m1. The log counts held second-chance batches as "asked a second time"
- Where: `label.ts:1103-1116` and `label.ts:1293-1296`.
- Before, a second-chance batch that was not sent was counted in `pass.repeats`, so `again.length - pass.repeats` was the number sent. Held hits now return before that check, so they are not subtracted, while `pass.held` also counts first-pass hits. The new tests pin the misleading text: on a pass that made no call at all the log says "(3 batches asked a second time; 5 answered by a held reply that described nothing)".
- Failure scenario: someone reading a run's log to see why a map is bare (the job of this log line) is told batches were asked again when none were sent.
- Fix: count held hits in the second pass separately (`pass.heldAgain++` when `second`) and log `again.length - pass.repeats - pass.heldAgain`; update the two expected strings in `worldLabel.test.ts`.

### m2. A test name claims a timed-out case it does not have
- Where: the `ASK #67 N3` block in `worldLabel.test.ts`, "a null, non-JSON or timed-out reply is not held". Its cases are `null`, `'sorry, no'` and `'[1,2]'`.
- Failure scenario: a later change that holds a timed-out reply (raw `null` with `took >= LABEL_SLOW_FAIL_MS`, which returns `failed: 'later'`) would pass a test whose name says it is covered. The code is right today, since `!reply` returns before the hold.
- Fix: add a case with a fake clock past `LABEL_SLOW_FAIL_MS`, or rename the test.

### m3. `vendor` and `coverage` are kept, against the rule's own reasoning
- Where: `repoFileList.ts:28-34`.
- The comment says committed node_modules and virtual environments are dropped because they are "code no read needs". A committed Go `vendor/` (with `vendor/modules.txt`) or PHP `vendor/` (with `vendor/autoload.php`) is exactly that: third-party code, often thousands of files, and now the one kind kept. `coverage/` gets no reason at all in the comment; committed coverage reports are generated HTML and JS.
- Failure scenario: a Go repository with committed `vendor/` fills main's code graph with third-party symbols, so `code_search` and `code_callers` answer from dependencies ahead of the project's own code. That is not a regression (main kept them too), but #63 was meant to close it.
- Fix: drop `coverage` from `OWN_OUTPUT_DIRS`, and treat `vendor` as a dependency folder when it holds `modules.txt` or `autoload.php` (a marker check like `pyvenv.cfg`). Or state in the comment why each is kept.

### m4. The kept output folders are never re-indexed on an edit
- Where: `watchGuard.ts:48-58` ignores dist, out, build, target and coverage; `OWN_OUTPUT_DIRS` (`repoFileList.ts:34`) now keeps their tracked files on purpose.
- Failure scenario: a project whose hand-written code lives in a committed `build/` (electron-builder scripts) or `target/` edits a file there; the code graph keeps the old symbols until the next full relist. This was true before, but it is now a deliberate keep.
- Fix: note it in the `OWN_OUTPUT_DIRS` comment, or have the watcher take tracked paths under those folders.

### m5. A committed virtual environment inside a submodule is found only by its folder name
- Where: `repoFileList.ts:346` builds `venvs` from `listed.untracked` and `listed.tracked` only; the submodule's files come from `recursed`.
- Failure scenario: a submodule commits a virtual environment named `env` or `py311`; its files stay in the code graph (one named `.venv` or `venv` is dropped by name anyway). Rare.
- Fix: include `recursed` when collecting `pyvenv.cfg` paths.

### m6. The new `KT_TOP` is linear but has a large constant on a hostile line
- Where: `langImports.ts:339-340`.
- The `[ \t]+` after the keyword can give spaces to the head, whose first alternative also takes spaces, so up to about 200 start positions each rescan the head; the nested `<[^\n<>]*>` part in the head is unbounded, so each rescan can run to the end of the line. On `'class' + 199 spaces + '<<' + 'a' * 512 KiB + '>><'` (one file at the snapshot cap, `MAX_SNAPSHOT_FILE_CHARS`) it takes 115 ms against under 1 ms on main; I measured 306 ms at 1.6 MB. It grows linearly, so this is no ReDoS, but it is 100x main per such file, on the world process. The branch's timing tests (`class A<<<`, `class A<B>`, `@a ` runs) do not exercise it.
- Failure scenario: a generated Kotlin file with long lines of that shape (or a crafted one in a cloned repository) adds about 0.1 s per file to a compile.
- Fix: `[ \t]+(?![ \t])` after the keyword, which takes the same names on the deferral's examples and on `class   <T> Box` and brings the case above to 1 ms; add it as a timing row.

### m7. The code-graph Kotlin rule and `KT_TOP` disagree on use-site annotations
- Where: `codeGraphExtract.ts:437` uses `@[\w.]+`; `KT_TOP` uses `@[\w.:]+`.
- Failure scenario: `@get:JvmName("x") fun h() {}` is missed by the code index (on main too) while the world now reads such annotations.
- Fix: `@[\w.:]+` in both new and old annotation parts of the function rule, with a test.

## Coverage

Run at 07463c0c over the 9 test files that cover the changed code (774 tests, all passed), coverage limited to the five changed source files:

| File | Lines | Statements | Functions | Branches |
|---|---|---|---|---|
| `src/main/world/label.ts` | 100 (648/648) | 100 (852/852) | 100 (175/175) | 100 (513/513) |
| `src/main/world/langImports.ts` | 100 (373/373) | 100 (469/469) | 100 (52/52) | 100 (337/337) |
| `src/main/repoFileList.ts` | 100 | 100 | 100 | 100 (134/134) |
| `src/main/codeIngest.ts` | 100 | 100 | 100 | 100 (43/43) |
| `src/main/codeGraphExtract.ts` | 100 | 99.38 | 100 | 97.93 |

The changed Lumopolis files are at 100%, as required. The `codeGraphExtract.ts` gaps are lines 600, 640, 672 and 680 (`blockEnd` and later); the branch changed only lines 430-470, so the gaps are pre-existing and every changed line is covered. All five files clear the 97/96/95/96 gates. `tsc` on `tsconfig.node.json` and `tsconfig.test.json`: clean.

## Failures: accountsChooserE2eMock, codeIngest, worldGitHttps

Prefix for every run: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`.

**Alone, 3 times each, alternating branch and main** (`npx vitest run --project main` on the three files):

| Run | Branch 07463c0c | origin/main 2dc91edb |
|---|---|---|
| 1 | 68 passed, 3 skipped (284 s) | 67 passed, 3 skipped (300 s) |
| 2 | 68 passed, 3 skipped (294 s) | 67 passed, 3 skipped (303 s) |
| 3 | 68 passed, 3 skipped (300 s) | 67 passed, 3 skipped (295 s) |

The extra test on the branch is its new committed-node_modules codeIngest test. 0 failures in 6 runs.

**Under load, once each** (`npx vitest run --project main --pool=forks`, all 737 files, run one after the other so they did not load each other):

| | Branch | origin/main |
|---|---|---|
| Result | 7 failed, 21312 passed, 72 skipped (574 s) | 6 failed, 21305 passed, 59 skipped (550 s) |
| codeIngest | 3 timed out: "recurses into submodules…", "never maps or ingests a worktree…", "finds a submodule from the repository top…" | the same 3 |
| worldGitHttps | 2 timed out: "a background machine update never prompts", "a pushed commit makes the next update report changed" | the same 2 |
| accountsChooserE2eMock | 2 failed: "the switch exits and resumes…" and "its rate-limit menu is read as a limit…" | 1 failed: "the switch exits and resumes…" |

Error text, identical in kind on both sides:
- codeIngest: `Error: Test timed out in 30000ms.` at `tests/electron/codeIngest.test.ts:248:3` (and the next two tests).
- worldGitHttps: `Error: Test timed out in 60000ms.` at `tests/electron/worldGitHttps.test.ts:132:3` (and the next test).
- accountsChooserE2eMock, the resume test (both sides): `OS answers: [null]: expected { kind: 'agent-alive' } to match object { kind: 'switched', …(2) }` at `accountsChooserE2eMock.test.ts:286:80`; the PTY screen shows the mock typed only `❯ export CLAUDE_CO` before the wait ran out.
- accountsChooserE2eMock, the rate-limit test (branch only): `expected { kind: 'didnt-start', …(1) } to match object { kind: 'switched', resumed: true }` at `accountsChooserE2eMock.test.ts:314:35`, after 171 s.

Conclusion: the branch does not cause or worsen these failures. All three files pass every time alone on both sides; under load main fails the same codeIngest and worldGitHttps tests the same way. The one extra failure, the rate-limit test, is the same file's real-PTY timing on a test the branch does not touch (no accounts, PTY or switch code is in the diff). The codeIngest tests the #63 change sits under fail on main too, and the branch adds only a set lookup per tracked file to that path. These are load timeouts of real-git, local-server and real-PTY tests, as the implementer said.

## Verdict

**NEEDS FIXES** (0 Critical, 1 Important, 7 Minor).

All five items are done, the old tests changed only where they pinned the old bug or the old design, the new regexes are linear, the changed Lumopolis code is at 100%, and the three slow files fail on main too. One fix is needed before merge: I1, key the held `{}` by agent and model, so that changing the Lumopolis agent asks again instead of serving the other model's empty reply for a day. m1 (the log count) and m6 (`[ \t]+(?![ \t])`) are each a one-line fix and worth taking with it. The others can wait.

## Re-review: fix round 1 (64eebadd = ca17a70c, da50dfc4, 64eebadd on 07463c0c)

Read `git diff 07463c0c 64eebadd` (16 files, +215/-31) against the code, not the report. Nothing in the repo was changed. I briefly copied langImports.ts into `src/main/world/` under a scratch name for an esbuild bundle and deleted it right away; `git status` is clean.

| Finding | Status |
|---|---|
| I1 held `{}` not per agent/model | Fixed, with one narrow window (N1, Minor) |
| m1 log count | Fixed: `pass.heldAgain` (`label.ts:1111`) is subtracted (`label.ts:1301`). The tests now expect "2 batches asked a second time" and, on a pass with no call, "0". |
| m2 timed-out case | Fixed: an llm that advances the clock by `LABEL_SLOW_FAIL_MS` and returns null holds nothing (`worldLabel.test.ts:2534-2544`) |
| m3 vendor, coverage | Fixed: `OWN_OUTPUT_DIRS` is build, out, dist, target, obj (`repoFileList.ts:34`); the real-git codeIngest test commits `vendor/lib/v.go` and `coverage/lcov-report/sorter.js` and they are dropped. This now matches the world's `isIgnoredPath`, which already dropped vendor. |
| m4 watcher | Documented (`watchGuard.ts:53-55`); acceptable |
| m5 submodule venv | Fixed: `venvs.push(...venvsIn(recursed))` (`repoFileList.ts:365`) runs before the merge and `keepTracked` filter, and `inVenv` reads the same array. The test drops `libs/shared/py311/**` (its unreadable name too) and keeps `libs/shared/env/config.py`, which has no marker. |
| m6 KT_TOP constant | Fixed: `[ \t]+(?![ \t])` (`langImports.ts:341`) |
| m7 use-site annotations | Fixed in both annotation parts (`codeGraphExtract.ts:438`), with tests and two linear-time rows |

### I1: the name at each point where it can change

`labeller()` (`index.ts:2808-2810`) is `${worldAgent}/${cheapModelFor(agent, modelCatalog) ?? ''}`, the same two calls `llm` makes (`index.ts:2819`). The client sends it in `init` and in every `settings` message (`worldClient.ts:390`, `653`). The host keeps it in `state.labeller` (`worldHost.ts:1272`, `1289-1293`) and passes it as `heldBy` when it builds a run's label deps (`worldHost.ts:850`).

| Change | Host told? |
|---|---|
| Setting changed (`world:settings-set`) | Yes: `client.applySettings()` (`ipc.ts:316`) |
| Settings file loaded at startup | Yes: `worldSettings.ready().then(tellWorldHostSettings)` (`index.ts:2868`) |
| Catalog loaded from disk, or refreshed (startup probe, `models:refresh-catalog`) | Yes: `index.ts:4027` and `index.ts:4042`; these are the only two places `modelCatalog` is assigned after its builtin start (`index.ts:3981`) |
| Host restarted | Yes: a new host's `init` reads `labeller()` again |

**N1 (Minor): a label run uses the name it had when it started.**
- Where: `worldHost.ts:850` copies `st.labeller` into the run's `LabelDeps` once, while `llm` reads the agent and catalog again on every call (`index.ts:2814-2819`).
- Failure scenario: the person changes the Lumopolis agent from Codex to Claude while a label pass is running. For the rest of that pass, batches still read Codex's held `{}` entries, and a `{}` from Claude is held under `codex/…`. If they switch back to Codex within 24 h, Codex is not asked for those prompts. The same thing happens, on a smaller scale, if the catalog refresh at startup changes the cheap model during the first pass, or if a host started before the settings file loaded and named the default `claude/…` while `llm` (which awaits `ready()`) used the saved agent.
- Size: limited to one pass, and the wrong entry only costs a missed re-ask, never a wrong label.
- Fix, if wanted: make `heldBy` a getter (`() => st.labeller`) that `labelBatch` reads at each batch. That shrinks the window to one message's travel time. Closing it fully would need `llm` to return the name it actually used. This is not needed for merge.

**When `heldBy` is missing:** the code still holds, under the shared unnamed key `sha('held\n' + key)` (`label.ts:1101`). That is the 07463c0c key, which never shipped, so no stale entries can exist under it. Production always sends a name: `labeller()` is never empty (`claude/` at least), and the client drops only an empty one. So the unnamed key is used only by tests and by a `createWorldClient` caller that passes no `labeller`. Named and unnamed keys cannot collide, because the named key has an extra line. The test at `worldLabel.test.ts:2546-2566` checks this: an unnamed labeller is asked again over a store that holds only a named `{}`.

**Backward safety of the host message:** `labeller` is an optional field on `WorldInitMsg` and `WorldSettingsMsg`. The host accepts only a non-empty string (`labellerIn`, `worldHost.ts:327-329`); a missing value, `''` or a non-string means unnamed, which `worldHost.test.ts` exercises with `7` and `''`. An older host ignores the extra field. The host is a utilityProcess from the same app bundle, so main and host never differ in version anyway. A `settings` message without the field clears the name to unnamed. That is right because the only sender, `applySettings`, always includes the name when there is one.

### m6 timing test

I bundled `scanLangImports` from 07463c0c and from 64eebadd and ran the test's own measurement (best of 7, `hostile < 3 * plain + 2`):

| Version | hostile | plain | Bound | Result |
|---|---|---|---|---|
| 07463c0c | 116.4 ms | 6.7 ms | 22.2 ms | FAIL |
| 64eebadd | 7.0 ms | 6.7 ms | 22.1 ms | PASS |

So the test catches the regression and passes on the fix with about 3x headroom. Timing both inputs in turn keeps it fair on a loaded runner, and it sits in the `TIMED` describe like the other timing rows. The added `grows` row and the name checks (`Box`, `Box2`, `Z`) hold.

### Tests, coverage, typecheck at 64eebadd

12 files: worldLabel, worldCompile, worldLangImports, worldLangLines, codeGraphExtract, repoFileList, codeIngest, codeIngestListing, worldHost, worldClient, mainIpcMemory, worldScenarios. Result: 1354 passed, 0 failed.

| File | Coverage (lines / stmts / fns / branches) |
|---|---|
| `label.ts` | 100 / 100 / 100 / 100 |
| `langImports.ts` | 100 / 100 / 100 / 100 |
| `repoFileList.ts` | 100 / 100 / 100 / 100 |
| `codeGraphExtract.ts` | the same 4 pre-existing gaps (lines 600-680); the changed lines are covered |
| `worldHost.ts`, `worldClient.ts` | every changed line, branch and function covered (checked statement by statement against the diff hunks); the files' remaining gaps come from tests outside this subset |

`tsc` on `tsconfig.node.json` and `tsconfig.test.json`: clean. The two old repoFileList expectations that changed (vendor and coverage files and the `vendor/mod` nested repo now dropped; a `vendor/lib` submodule renamed to `third/lib`) changed because of m3, not to hide anything. The mainIpcMemory change from `toBe(1)` to `toBeGreaterThanOrEqual(1)` is there because the catalog's first load now also tells the host. That weakens the check a little, but the test at `mainIpcMemory.test.ts:4462` pins the catalog path directly.

### Re-review verdict

**APPROVE.** I1 and m1-m7 are fixed and tested. The one new note (N1, Minor) is a single-pass window that only costs a missed re-ask, and it can wait.
