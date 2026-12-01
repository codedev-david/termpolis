# Minors sweep: report

Branch `batch/minors` (worktree `C:\Users\DavidEngelhart\repos\termpolis-minors`, local branch `t36/minors`), based on origin/main 2dc91edb. origin/main had not moved at push time. Nothing was pushed to main.

| # | Item | Verdict | Commit |
|---|------|---------|--------|
| 1 | ASK #67 N3: a '{}' answer cost 8 calls per compile | FIXED | 6d0e0a87 |
| 2 | WP4a #63: tracked files in skip folders reached the code graph | FIXED | 8e58923b |
| 3 | WP4a #88: re-review minors | ALREADY FIXED (verified, no commit) | none |
| 4 | WP7 #89: N2, N3, N5 | FIXED (N5 also in Swift's identical rule) | 2ac379f1 |
| 5 | WP7 #103: test gaps (multi-source-root Java, TYPE_CHECKING) | FILLED (tests only) | 07463c0c |

## 1. ASK #67 N3 (6d0e0a87)

- **Before:** a labelling reply that described none of its parts (`{}`) was not cached, so the same prompts were asked again on every compile (8 calls per compile in the fixture).
- **What a held reply is:** such a reply is now held under `sha('held\n' + key)` as `{heldAt, reply}` for `NOTHING_HOLD_MS` (24 h).
- **During the hold:**
  - A batch whose reply misses takes the held reply instead of asking again.
  - The held reply's accepted fields are applied again.
  - The second-chance batches hit their own held replies, so a compile within the hold makes no calls.
- **After the hold**, the prompt is asked again.
- **Precedence:** a described reply is still cached under the prompt key and always wins over a held one.
- **Misses:** a held entry of the wrong shape, unreadable, or dated after now counts as a miss.
- **Failures** (null, not JSON, timeout) are not held.
- **Incremental path:** it reuses the sub pass's held reply, which brings the worldCompile case from 4 calls to 3.
- **Log:** the pass log notes how many batches a held reply answered.
- **Tests:** worldLabel.test.ts (the ASK #67 N3 block and exact cache shapes) and worldCompile.test.ts (exact prompts; a kept cache asks nothing). label.ts is at 100% coverage.

## 2. WP4a #63 (8e58923b)

- **Change:** `repoFileList.ts` `collect` (shared by codeIngest `discoverRepoFiles` and the world snapshot) now filters tracked files with `inTrackedSkipPath`.
- **Kept:** a tracked file is kept only in the skip folders a project also fills by hand and commits: `OWN_OUTPUT_DIRS` = build, out, dist, vendor, target, obj, coverage. termpolis itself commits `build/linux/after-install.sh`, `build/installer.nsh` and `build/icons`.
- **Dropped:** tracked files in every other skip folder (node_modules, .venv, `__pycache__`, .git, .worktrees, `.claude/worktrees`, caches and so on), plus any folder that holds a committed `pyvenv.cfg`. Ignored suffixes (`.min.js`, bundles) are dropped too.
- **Submodules:** listings are merged before the filter, so a gitlink goes with its files. A submodule under a dropped folder is no longer followed or watched.
- **Tests:**
  - repoFileList.test.ts: three new tests (dropped and kept folders; submodules inside a dropped folder; `inTrackedSkipPath`). All failed before the fix.
  - codeIngest.test.ts: a real-git test that commits node_modules, a venv and a minified file with `add -f`. It failed before the fix, with 7 files listed.
  - worldScenarios.test.ts: the `vendored` scenario asserted the old behaviour (`node_modules/x/index.js` listed by main). It now asserts the exact new listing: `package.json, src/main.ts, src/util.ts, target/z.rs`.
- **Coverage:** repoFileList.ts and codeIngest.ts are at 100% (318/318 statements, 177/177 branches).

## 3. WP4a #88: verified already fixed

Checked against the current code; the minors are known through re-review 2's table and wp4a-report-r2.md:150-161.

| Minor | Evidence |
|-------|----------|
| M1: a second snapshot reset runPct | worldHost.ts: `runPct.set(early, runPct.get(early) ?? 0)` plus the one-first-map-per-run guard (`drawing`/`provisional`/`running`). Compile: `runPct.set(key, scans ? runPct.get(key) ?? 0 : 0)`. |
| M2: a failed snapshot kept the first map | The snapshot catch does `runPct.delete` + `dropFirst`. The compile catch does `dropFirst(key, e)`. |
| M3: drawFirst comment | The comment now names what the first map is (nothing read, no lines, no test runs, no model, no label cache). |
| M4: unbounded wait for the first map | `Promise.race([pending, timeout(firstMapWait)])` with `FIRST_MAP_WAIT_MS = 10_000` (worldHost.ts:456); the comment cites fix round 2, m4. |
| M5: stale runPct | `sweepRuns` drops it `PRESCAN_TTL_MS` after `snapAt`. |
| M6: prescan used by the wrong run | The `prescans` entry carries `forRun`; `takePrescan` returns undefined when `p.forRun && !run` (worldHost.ts:560). |
| M7: filesRead counted chosen files, not read ones | compile.ts:1045: `readCount` counts `traced.has(f) && entries.has(f)`, and `filesRead: readCount`. |
| M8: an oversized file vanished | fileSnapshot.ts:253: past `MAX_SNAPSHOT_FILE_CHARS` the file is a part with `[]` imports; worldHost.test.ts:2436 asserts `src/big.ts` stays. |
| M9: eachLimit kept going after a rejection | readCap.ts has a `stopped` flag. |
| M10: readOrder sorted by recomputing keys | readCap.ts decorates once, then sorts and undecorates. |
| M11: test `until` hung on failure | worldFirstMap.test.ts:96-102 throws `until: still not true after ${ms} ms`. |

Re-reviews 3 and 4 and wp4a-sweep-check.md had already closed N3-N6, M1, M2, M4, M5, M7 and R4-1..3. The rest are recorded rulings (memory headroom to the final review, CRLF history, the worldKey deadline) and stay open as ruled.

## 4. WP7 #89 N2, N3, N5 (2ac379f1)

**N2 (src/main/world/langImports.ts `attrsAbove`).**
- The walk back to an attribute's `[` now counts brackets. So `#[path = "x.rs"]` above `#[cfg(any(a, b[0]))]` still keeps that `mod` from being followed; before, it drew `rs:m:p`.
- String contents are already blanked by `blankRust`, so `#[doc = "]"]` is safe.
- The bounds are unchanged (16 attributes, 1000 characters each, a stop at `;{}`).
- An old test asserted the bug: `#[path = x([1])]` above a mod was not seen. It now expects the mod to be skipped.

**N3 (`KT_TOP`).**
- Annotations on the declaration's own line are read: `@Serializable data class Z`, `@Ser(with = X::class) @file:Keep internal class W`.
- Type parameters after the name are read with their bounds and one level of nesting: `class Box<T : Any>`, `interface Repo<K : Comparable<K>, V>`, `typealias Pairs<T : Any>`, `value class Id<T : Comparable<T>>`.
- Indented members stay excluded.

**N5 (src/main/codeGraphExtract.ts).**
- The Kotlin function rule keeps its `{0,8}` bound on annotations that may each end their own line, and now also reads any number of annotations on the `fun`'s own line (a run that cannot cross a newline).
- Swift's func rule had the same cap and got the same fix.
- Nine or more annotations stacked on their own lines were already found: the match starts at a later line.

**Linear time.** Every new repetition is told from the next by its first character. New timed hostile inputs, all passing the existing 8x/24x linearity check:
- langImports: `#[a[0]]` lines, a `]` run, `class A<<<...`, `class A<B><B>...`, `@a ` runs, `@a(b) ` runs.
- codeGraphExtract: `AnnLine.kt`, `AnnArgs.kt`, Swift `@a `.

**Tests.** worldLangImports.test.ts and codeGraphExtract.test.ts; the new behaviour tests failed before the fix. langImports.ts is at 100% coverage. codeGraphExtract.ts keeps the same 4 branch gaps as before; they are pre-existing, and the line numbers moved by the new comment.

## 5. WP7 #103 (07463c0c)

These are new compile-level tests in worldLangLines.test.ts.
- **Several source roots:** Java and Kotlin across main and test roots, java and kotlin roots and four modules. The test asserts the exact edge set:
  - a Java class to a Java class, from both a main and a test root;
  - Kotlin to a Java class;
  - Kotlin to a Kotlin top-level function in another root;
  - a test-root Kotlin file to a main-root top-level function.
  - A JUnit import draws nothing, and every file is its own part.
- **`if TYPE_CHECKING:`:** relative and absolute imports inside the block draw their lines.
- Both pass on the current code, so no code change was needed.

## Checks

- **Typechecks:** `npm run -s typecheck:node`, `typecheck:web` and `typecheck:test` are clean.
- **eslint:** clean on every changed file. `git diff --check` is clean.
- **Line endings:** LF.
- **Test runs:**
  - Targeted suites: repoFileList, codeIngest and codeIngestListing (72 tests).
  - The listing-dependent suites (discoverRepoFilesFallback, gitSafety*, mainIpcMemory, memoryPlannerProxy, worldHost, worldLangLines, worldReadCap, worldScenarios).
  - worldLangImports, codeGraphExtract and worldLangLines (296 tests).
  - Full `--project main` run: see below.
- **Soak:** none. No e2e spec or user flow was touched. e2e/world-scenarios.spec.ts checks only the world's parts, which already left vendored files out.

**Full `--project main` run** at 07463c0c: 21312 passed and 7 failed, across 737 files.
- The 7 failures are in accountsChooserE2eMock (real PTY), codeIngest (real-git submodule/worktree tests) and worldGitHttps (local git server). All three are timing-bound.
- Run alone at the same sha, all three files pass: 68 passed, 3 skipped, 0 failed. So the 7 failures were load timeouts during the 21k-test concurrent run, not regressions.
- The codeIngest submodule and worktree tests are also the ones the #63 change touches, and they pass in every targeted run.

## Fix round 1

This round answers minors-review.md (NEEDS FIXES, 0C/1I/7m). Each fix was written test-first, and each new test failed before its fix. There are three commits on t36/minors:
- ca17a70c: I1, m1 and m2.
- da50dfc4: m3, m4 and m5.
- 64eebadd: m6 and m7.

**I1: a held `{}` is held under the agent and model that gave it.**
- `LabelDeps.heldBy` names the labeller. With a name, the held key is `sha('held\n' + heldBy + '\n' + key)`. Without one (tests, or a caller with no agent), the key keeps its old form and acts as a labeller of its own.
- Main names the labeller as `<worldAgent>/<cheapModelFor(agent, catalog)>` through a new `labeller` option on the world client (index.ts).
- The client sends that name in the host's `init` and `settings` messages, leaving it out when it is empty. The host keeps it in its state, and depsFor passes it on as `heldBy`. A non-string or empty name counts as none.
- Changing the agent already called applySettings (ipc.ts). Now the model catalog's startup load and its refresh also tell a running host, because the cheap model can change with the catalog.
- Tests:
  - worldLabel: a `{}` held under model A, then model B: B is asked for every prompt and its names are used.
  - worldLabel: A, on a cache that holds only its own `{}`, is not asked.
  - worldLabel: an unnamed labeller is not answered by A's held reply.
  - worldClient and worldHost: the init and settings fields.
  - mainIpcMemory: the name for each agent, and the call after a catalog refresh. The startup applySettings count is now "at least once".

**m1:** a second-chance batch that a held reply answered is counted in the new `Pass.heldAgain` and taken out of "asked a second time". The two log tests now pin 2 (was 3) and 0 (was 3).

**m2:** the not-held test now has its timed-out case. A call that takes `LABEL_SLOW_FAIL_MS` and returns null is asked again later and never held.

**m3:** `OWN_OUTPUT_DIRS` is now build, out, dist, target and obj.
- Committed `vendor/` (third-party code) and `coverage/` (generated reports) are dropped like node_modules.
- Updated tests:
  - repoFileList: the set, the committed-skip listing, the submodule-in-a-skip-folder listing, and the nested-submodule test, which moves to `third/lib`.
  - codeIngest: committed vendor and coverage are neither listed nor ingested.
- worldScenarios' `vendored` fixture has no vendor or coverage folder, so its exact listing is unchanged. `vendored-untracked` already expected them dropped.

**m4: no behaviour change.** The watcher still ignores dist, out, build and target, since watching them would reindex on every build. A comment in watchGuard.ts now says so.
- **Note:** an edit to a committed file in one of the kept output folders is not picked up by a watcher run. The next full relist picks it up, which happens on opening the world or on a compile.

**m5:** the change was cheap, so it was made.
- The `pyvenv.cfg` venv markers are now collected from the submodule listing as well, before any file is kept.
- A submodule's committed `py311/` venv is dropped, with its unreadable names too. Its `env/config.py` source folder is kept. New repoFileList test.

**m6:** `(?![ \t])` after the keyword's `[ \t]+` in KT_TOP, so the head can no longer begin on those spaces.
- The test line is `class` + 199 spaces + `<<` + 512 KiB of `a` + `>><`. A whole scan of it takes:
  - 115 ms before the fix;
  - about 6 ms on main;
  - about 6 ms now, the same as a plain line of its length.
- The test times the hostile line and a plain line of the same length in turn, best of seven, and requires the hostile one to finish within 3 times the plain one plus 2 ms. Against the old rule it read 99 ms against a bound of 18 ms. It also checks linear growth (8x in under 24x) and that `class   <T> Box`, `class Box2<T : Any>` and `@Ser data class Z` are still read.
- An absolute 20–40 ms bound passed alone but failed under an 11-file parallel coverage run, so the ratio replaced it.

**m7:** the code-graph Kotlin function rule takes `@[\w.:]+` in both annotation parts, as the world's KT_TOP does.
- New test: `@get:JvmName("x") fun h()`, `@field:Inject @param:Named("p") fun i()`, and `@file:…` above `  @set:JvmStatic internal fun j()` are all found.
- Two linear-time rows: `@get:a ` runs and `@field:a\n` lines.

**Checks for round 1:**
- typecheck:node, typecheck:web and typecheck:test are clean.
- eslint is clean on every changed source file. The test files have warnings only, from code that was already there, and no errors.
- Coverage on the changed lines is 100%, from the json coverage of the affected suites, and of mainIpcMemory and mainIpcRemaining for index.ts. That covers label.ts, worldClient.ts, worldHost.ts, repoFileList.ts, langImports.ts, codeGraphExtract.ts and index.ts. watchGuard.ts changed only a comment.
- Each affected file passes on its own:

| File | Tests passed |
|---|---|
| worldLabel | 220 |
| worldCompile | 171 |
| worldClient | 78 |
| worldHost | 122 |
| repoFileList | 41 |
| watchGuard | 108 |
| worldLangImports | 59 |
| worldLangLines | 16 |
| codeGraphExtract | 227 |
| codeIngest | 27 |
| worldScenarios | 14 |
| mainIpcMemory | 374 |
| mainIpcRemaining | 131 |

- No soak was run, since there are no e2e or user-flow changes.

## Fix round 2 (re-review N1)

- 62294909: `LabelDeps.heldBy` is a getter (`() => string | undefined`) that each batch reads where it computes its held key. The world host passes `() => st.labeller`, its live settings state, which the settings handler changes in place. A Lumopolis agent or model switch made during a pass now holds and serves that pass's later batches under the new name. A getter answering undefined keeps the unnamed key.
- Tests, both red before the fix:
  - worldLabel: a switch between the first pass and the second chance holds the second batches under the new name, and the old name's held replies do not answer a batch asked after the switch.
  - worldHost: a running label pass's deps follow a settings message sent while it runs, including one that clears the name.
- Checks:
  - Rebased on origin/main 2dc91edb (unchanged).
  - typecheck:node, typecheck:web and typecheck:test are clean, and eslint on the 4 files is clean.
  - The changed lines in label.ts and worldHost.ts are 100% covered.
  - The 13 files run alone all pass. worldLabel now has 221 tests; the other 12 have the same counts as in round 1.
