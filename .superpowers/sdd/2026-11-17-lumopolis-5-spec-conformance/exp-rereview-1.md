# EXP re-review 1: fix round aeb748b2..509f6877 (t11/exp)

Reviewer: re-reviewer, 2026-11-23. Worktree `C:\Users\DavidEngelhart\repos\termpolis-exp` at 509f6877, read-only. The scope is the findings in `exp-review.md` and the four fix commits (a37438fd, a5441152, 328fea6a, 509f6877). Untouched code was not reviewed again.

Note: `exp-report-r1.md` is still the round-0 report. It has no section for this round, so the fixes were judged from the diff (`exp-fix1-pkg.txt`) and the code.

## What I ran

All runs used `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER` with `/c/Program Files/Git/cmd` on PATH.

| Run | Result |
|---|---|
| `vitest run` exportSanitize, askIndex, worldExportIpc, worldExport, boot and askBox tests, `--coverage` with include set to exportSanitize.ts, askIndex.ts, export.ts, exportIpc.ts and boot.ts | 6 files, 427 passed; 100/100/100/100 (908 statements, 557 branches) |
| Probe: `relativePath` and `sanitizeText` over 25 backslash paths and 6 texts, POSIX, macOS and design contexts (esbuild bundle of exportSanitize.ts, in the scratchpad) | the reviewer's five C1 cases are now outside; a path that a backslash roots **into** the project is still shown whole (N1) |
| Probe: `nameFit`/`tokenize` with VS15/VS16, ZWJ sequences (🏳️‍🌈, 👨‍👩‍👧), lone surrogates, lone ZWJ, keycaps | no throw; VS folds both ways on the whole-name path; digit keycaps miss (N2) |

## Original findings

### C1. A POSIX backslash path that roots or climbs out passes whole: **Partly fixed**

- Fix (a37438fd): `relativePath` now reads every path with backslashes as separators first (`separatorReading`). It returns that reading when the path has no backslash, when the reading is outside, or when the backslash is not kept. Only after that does it try the kept form, and the kept form can make the result stricter, never looser. Example: `a\b/../../x.ts` gives `<outside the project>/x.ts`.
- Verified (probe and the new test at `exportSanitize.test.ts`, "reads a backslash as a separator on POSIX whenever…"). Every example in the review is now outside on Linux and macOS:
  - `\home\dev\secret.txt`
  - `src\..\..\..\home\dev\.ssh\id_rsa`
  - `/home/dev/repo/a\..\..\..\ann\x`
  - `see \home\dev\secret.txt now`
  - `see \Users\ann\Documents\plan.md now`
  - Also outside: `\etc\passwd`, `..\a`, `.\..\x`, `a\.\..\..\x`, `/home/dev/repo\..\..\ann\x` and `/\home\dev\repo\a.ts`.
- Line `:686` now expects `<outside the project>/passwd`, as the review asked.
- Would the test fail without the fix? Yes. At aeb748b2 the kept branch returned `\home\dev\secret.txt` and `src\..\..\..\home\dev\.ssh\id_rsa` unchanged.
- Not fixed: a path that a backslash roots *inside* the project is still shown whole. See N1. The review's proposed guard (`/^\\/.test(p)` in `backslashKept`) was not adopted, and it would have covered this case.

### I1. Concurrent saves to one extensionless name replace each other: **Fixed**

- Fix (a5441152): `asHtml` no longer stats anything. It marks an added `.html` as `newName`, which is passed through `pickTarget` into `exportWorld` and `writeDocument`. In `writeAtomically` (`export.ts`), once the `.part` is fully written, `claimName` creates the target empty with `writeFile(name, '', { flag: 'wx' })`. On EEXIST it tries `(2)` … `(100)`, then a random name. The `.part` is then renamed onto the claimed empty file.
- Two concurrent saves: the first `wx` wins `notes.html` and the second gets EEXIST and takes `notes (2).html`. The claim now happens at write time, not when the dialog closes, so the window the review described (the whole export) is gone. Checked in the test "claims the free name when the file is written…": both embeds are gated until both runs are in flight. It covers export+export and export+documentation.
- A file another program creates during the export: it holds the name before the claim, so the claim moves on. Test: "never replaces a file another program made…". What remains is the gap between our `wx` create and the rename, a few milliseconds. In that gap the other program would be writing over our own empty placeholder, not over a file of theirs.
- Errors other than EEXIST: `claimName` rethrows, `writeAtomically` removes the `.part` (`claimed` is still null) and `writeError` words the failure. EACCES gives `NO_ACCESS`. A random name that is also taken gives "Termpolis couldn't save the file (EEXIST)."; that template already existed, so it is not new wording. Test: 102 `writeFile` calls (1 part, 100 numbered, 1 random), nothing left behind.
- Cancel and failure after the claim: a cancel between the claim and the rename removes both the `.part` and the claimed placeholder. A rename failure (EBUSY) gives `FILE_IN_USE` and removes both. Tested, and the test also checks that `rename` is never called on a cancel.
- Production fs is `fsPromises` (`src/main/index.ts:2920`), which honours `{ flag: 'wx' }`. A dangling symlink at the name now counts as taken (O_EXCL does not follow links), which is safer than the round-0 ruling. A folder at the name gives EEXIST and moves on.
- Would the tests fail without the fix? Yes. At aeb748b2 both runs picked `notes.html` before either wrote, and the second rename replaced the first. The mid-export file was replaced, and EACCES was never surfaced.
- The e2e saves name `.html` files (`e2e/world-export.spec.ts:181,214`), so they take the unchanged `newName: false` path.

### M1. Any stat error counted as free: **Fixed** (by I1's rework)

The stat is gone. Only EEXIST moves on to the next name, and any other code fails the save with nothing left behind. The EACCES test above pins this.

### M2. Smart Ask kept starting after a failed boot: **Fixed**

- Fix (328fea6a): `smart` is hoisted. A `failed` flag set in the catch makes the `afterPaint().then` throw instead of calling `startSmartAsk`. The catch also attaches `smart?.catch(() => undefined)`.
- Late load: every failure point after `smart` is created (`mountAskBox`, `page.setAsk`, `current = box.state`) is synchronous. `box.ready` never rejects (`askBox.ts:23`, its own contract). So the catch always runs before the first frame, and `startSmartAsk` can never have started by then. No late load.
- Unhandled rejections:
  - If `mountAskBox` throws, nothing else holds `smart`. The added `.catch` handles the flag's throw.
  - If the box was built, askBox's own `deps.smart.then(ok, fail)` (`askBox.ts:164`) also handles it.
- Test (`boot.test.ts`, the `it.each` with two cases) fires the one rAF, waits past the `setTimeout(0)` in `afterPaint`, and asserts that `startSmartAsk` was not called and that no `unhandledRejection` fired. It is meaningful: `afterPaint` is a single rAF plus `setTimeout(0)`, so without the flag `startSmartAsk` would run. In case 1 the rejection would go unhandled without the `.catch`.

### M3. An emoji name with a variation selector did not fit the same emoji without one: **Fixed** (one residual, N2)

- Fix (509f6877): `plainName` strips U+FE0E and U+FE0F after NFC. Both sides of `nameFit`'s whole-name comparison go through `plainName` (`askIndex.ts:201,204`).
- Probe: `❤`, `❤️` and `❤︎` fit each other both ways. 🏳️‍🌈 and 🏳‍🌈 fit each other both ways. A ZWJ family fits itself.
- A lone surrogate (`\uD83D`, `\uDE80x`) or a lone ZWJ neither throws nor matches anything else. `\uD83D` fits `\uD83D\uFE0F`, which is consistent.
- A name or question of selectors alone fits nothing (tested).
- The regex has no `u` flag, which is fine because both selectors are in the BMP. No `Intl.Segmenter`, `.at`, `findLast` or `replaceAll`.
- The test fails without the fix: `❤️` against `❤` gave 0 before.
- NFKC (full-width Latin) was optional in the review and was not done. That is fine.

### M4. Routing notes (in-app Ask E6, website browser floor): **Not in scope**

Not an EXP defect, and nothing in this round touches it. It still needs routing.

## New findings

### Critical

**N1. In a POSIX world, a path or text that a backslash roots inside the project is still shown whole, home folder and account name included.** (This is the part of C1 that is still open.)
- Where: `src/shared/world/exportSanitize.ts:168-170`. `separatorReading` reads `\home\dev\repo\src\a.ts` as `/home/dev/repo/src/a.ts`, which is inside the root, so `read` is `src/a.ts` and is not outside. `backslashKept` is true, because a single leading `\` is not excluded. `kept` keeps the backslashes, so it does not start with `/`. The function then returns `resolveRelative(['\home\dev\repo\src\a.ts'])`, which is the input unchanged.
- Probe, Linux context `/home/dev` (root `/home/dev/repo`) and macOS context `/Users/ann`:
  - `relativePath('\home\dev\repo\src\a.ts')` gives `\home\dev\repo\src\a.ts`. At 9dc50530 it gave `src/a.ts`.
  - `relativePath('\home\dev\repo')` gives `\home\dev\repo`. It should give `.`.
  - `relativePath('\home\dev/repo/x.ts')` gives `\home\dev/repo/x.ts`.
  - macOS: `relativePath('\Users\ann\repo\plan.md')` gives `\Users\ann\repo\plan.md`.
  - `sanitizeText('see \home\dev\repo\src\a.ts now')` is unchanged. `knownPattern` matches the root with either slash, but `rewrite` hands it back to `relativePath`.
  - `sanitizeText('see \Users\ann\repo\plan.md now')` (macOS) is unchanged. `cwd=\home\dev\repo done` is unchanged.
- Effect: this is the same breach as C1. A shared export names this machine's account and home folder in any path field or free text that holds a Windows-written absolute path into the project. That is what an agent writes on Linux or macOS when it echoes a project path the Windows way. It breaks the module's contract (header lines 21-24: the project, home and userData folders are "found wherever they appear … either slash"). The new tests cover a backslash root outside the project (`${home}\secret.txt`, `\etc\passwd`) but none inside it, so they stay green.
- Fix:
  - Keep a backslash only when the path does not start with one. Either add `!/^\\/.test(p)` to `backslashKept`, as the review proposed, or in `relativePath` return `read` whenever `plainPath(p, false)` is absolute and `kept` is not. Then `\home\dev\repo\src\a.ts` gives `src/a.ts` again.
  - Add the six probes above as tests: `relativePath` and `sanitizeText`, in the Linux and macOS contexts.
  - Cost: a real POSIX file whose name starts with `\` is shown split. That is the safe side, and the same trade the round already made for climbing paths.

### Important

None.

### Minor

**N2. A digit keycap emoji name (`1️⃣` … `9️⃣`, `0️⃣`) does not fit the same keycap typed without VS16, and the other way round.**
- Where: `askIndex.ts:204`. The name has `\p{N}` (the digit), so it skips the whole-name path that `plainName` folds. `tokenize` splits on `[^\p{L}\p{N}\p{M}]` and U+FE0F is a mark (Mn), so it stays inside the word.
- Probe: `tokenize('1️⃣')` gives `["1️⃣"]` and `tokenize('1⃣')` gives `["1⃣"]`. `nameFit` gives 0 across the two forms. `#️⃣` and `*️⃣` fit both ways, because they take the whole-name path.
- Fix (optional): strip `\uFE0E\uFE0F` in `tokenize` too, right after `normalize('NFC')`. ASCII output is unchanged, so the quality gate is unaffected.

**N3. A stale, orphaned doc comment in exportIpc.ts.**
- Where: `src/main/world/exportIpc.ts:130`. `/** How many numbered names (\` (2)\` to \` (100)\`) a save tries before it takes a random one. */` was left behind when `MAX_NUMBERED` moved to `export.ts`, so it now documents `field`.
- Fix: delete it.

**N4. The round-1 report is missing, and two of its S9 rulings are now wrong.**
- `exp-report-r1.md` has no section for a37438fd..509f6877 (commits, rulings, test runs).
- Two round-0 rulings no longer hold:
  - "the stat-then-rename race is accepted" is superseded by the exclusive create.
  - "a dangling symlink at the numbered name counts as free" is now false: `wx` treats a dangling link as taken.
- Fix: append a round-1 section and strike the two rulings, so the record matches the code.

## Constraints

- **ES2020:** clean. No `.at`, `findLast`, `replaceAll` or `Intl.Segmenter` in the changed lines. `\p{}` appears only with `u`.
- **Coverage:** 100/100/100/100 on all five changed source files.
- **Main stays async:** `claimName` uses `fs.promises` writeFile, and no `*Sync` was added.
- **New user wording:** none in this round. The "couldn't save the file (<code>)" template already existed.
- **Still pending David's sign-off (from round 0, unchanged):**
  - the `OLD_BROWSER` sentence;
  - the docs §31 browser-floor bullet;
  - the `<name> (2).html` naming rule.

## Verdict

**NEEDS FIXES.**
- I1, M1, M2 and M3 are fixed, with tests that fail without the fixes.
- C1 is only partly fixed: a backslash path rooted inside the project still exports the home folder and account name (N1).
- Fix N1, then re-review that one change. N2 and N3 are cheap and best done in the same round.

Counts (new findings): Critical 1, Important 0, Minor 3.
