# EXP report: the exported page (E4, E6, E7) and the export save (S9)

Branch `t11/exp`, worktree `C:\Users\DavidEngelhart\repos\termpolis-exp`, cut from main at 9dc50530. Nothing pushed.

I checked each review item against the code before fixing it. All four were real:
- **E4.** `boot()` caught the `ReferenceError` from `new DecompressionStream` (blocks.ts:38) and showed BROKEN_PAGE ("data is missing or damaged").
- **E6.** `tokenize('שלום')` returned `[]`, so the askBox bailed out before ranking anything. Emoji-only names failed the same way.
- **E7.** `plainPath` turned every `\` into `/`, so a POSIX `a\b.ts` was exported as `a/b.ts`.
- **S9.** `asHtml(chosen)` appended `.html` after the dialog, and `exportWorld` then renamed its temp file over an existing `notes.html` without asking.

## Commits

| Commit | Item |
|---|---|
| a6fabd0d | S9: a name that gets `.html` added never replaces an existing file; it takes the next free numbered name |
| e6056e97 | E7: a POSIX world keeps a backslash in a name inside the project; Windows, unknown and outside paths normalize, and outside names show only the last part |
| 7adc8b57 | E6: Ask tokenizes letters, numbers and marks in every script (NFC); an emoji-only name fits by its whole name |
| 8ddc64ad | E4: the "browser too old" message, the docs Limits bullet, the e2e option and test |

## Changes by file

**S9**
- `src/main/world/exportIpc.ts`:
  - `asHtml` now lives inside `registerWorldExportIpc` and is async.
  - A chosen name that already ends in `.html` (one the dialog approved) is used as it is.
  - Otherwise it tries `<name>.html`, then `<name> (2).html` … `<name> (100).html`, and takes the first that `deps.fs.stat` cannot find.
  - If all 100 are taken, it uses `<name> (<12 random hex>).html`.
  - The Documentation save uses the same `pickTarget`.
- `tests/electron/worldExportIpc.test.ts`: three tests.
  - An existing `notes.html` and `notes (2).html` are never replaced; the save goes to `notes (3).html`. The Linux documentation save goes to `guide (2).html`.
  - A `.html` name the dialog approved is replaced, as before.
  - When all 100 numbered names are taken, the random-suffix name is used.

**E7**
- `src/shared/world/exportSanitize.ts`:
  - `plainPath(p, keepBackslash)`.
  - `mappedOnWindows(ctx)`: true when any context folder has a drive letter or a backslash, or when none starts with `/`. Unknown therefore counts as Windows.
  - `backslashKept(p, ctx)`: a POSIX world, and a path that is not drive-, UNC-, `~`- or `file:`-rooted.
  - `relativePath`, when the backslash is kept:
    - a relative path is resolved with the backslash kept as a name character;
    - an absolute path inside the project root is returned relative to the root;
    - any other absolute path falls through to the old, normalized logic. So `/home/dev\secret\x` is still recognised as the home folder, and `/home/dev/repo\src\a.ts` still becomes `src/a.ts`.
  - `baseName` (the outside-the-project name) keeps only what follows the last backslash, so a POSIX name that climbs out (`../a\..\home\dev\x.ts`) shows `x.ts` and never the folders it spells.
- `tests/shared/world/exportSanitize.test.ts`: the describe block "a backslash in a path, by the platform that mapped the world", with eight tests covering:
  - POSIX keep;
  - kept through sanitizeWorld (members, floors, growth, evidence);
  - Windows, UNC and design contexts normalize;
  - an unknown platform normalizes;
  - POSIX traversal (`..`, absolute, drive, UNC, `\\?\`, `~\`, `file:`);
  - Windows traversal;
  - a Windows-written path in a POSIX world;
  - backslash names outside the project.

**E6**
- `src/shared/world/askIndex.ts`:
  - `tokenize` applies NFC, splits camelCase with `/([\p{Ll}\p{N}])(\p{Lu})/gu`, then splits on `/[^\p{L}\p{N}\p{M}]+/u`. It keeps a token that has a letter or number, is not a single ASCII letter or digit, and is not a stopword. The stem is unchanged.
  - For ASCII text this is identical to the old tokenizer.
  - `plainName`: NFC, lower case, whitespace folded and trimmed.
  - `nameFit`: a name with no letter or number at all (an emoji, an arrow) fits only a question that is the whole name, as typed (WHOLE_NAME). Every other name works as before.
  - `rankAsk`: when the best lead is WHOLE_NAME, a leading entry the keyword ranking left out is added among the leaders. A partial fit still never adds a part, so the existing test "never adds a named part the keyword ranking left out" holds.
- `src/world-export/askBox.ts`: the "nothing to search" bail-out now also requires that no part's name fits. `nameFit` runs first, and BM25, the ranking and the embedding are still never called for `''`, `?!` or stopwords.
- `tests/shared/world/askIndex.test.ts`, describe "names in every script" (25 cases):
  - the tokenizer on Hebrew, Arabic, Cyrillic, CJK, Devanagari (marks), NFC versus NFD, accented camelCase, emoji, symbols and a lone mark, with English unchanged;
  - nameFit;
  - rankAsk adding a whole-name lead;
  - keyword and smart ranking each put the named part first for 10 questions;
  - non-Latin words found inside part text.
- `tests/renderer/worldExport/askBox.test.ts`: in the box, a Hebrew and an emoji name are found by keyword and by meaning (the meaning ranking prefers another part), and an unknown emoji shows "No matching parts".

**E4**
- `src/world-export/boot.ts`:
  - `OLD_BROWSER` (wording pending sign-off).
  - `showMessage(text)` is shared by both messages: same `.wx-broken` element and inline style.
  - `boot()` checks `typeof DecompressionStream !== 'function'` straight after DOM ready, before reading any block, and shows OLD_BROWSER. Ask settles to `'failed'`.
- `tests/renderer/worldExport/boot.test.ts`: `DecompressionStream` undefined, or not a function, gives the OLD_BROWSER text. It is checked before any block read; there is no page and no viewer.
- `e2e/export-page/helpers.ts`: the `OLD_BROWSER` constant and an `OpenOptions.noDecompression` init script.
- `e2e/export-page/fallback.page.ts`: two tests, for the smart and keyword pages, with no DecompressionStream. They check the OLD_BROWSER text, that it is visible, that there is no `.wx-page` and no canvas, and that there are no foreign requests, page errors or CSP violations.
- `docs/DOCUMENTATION.md` §31 Limits: a new bullet stating the floor (pending sign-off).

## Scenario rows

edge-matrix.md names no scenario rows for EXP. The review items stand in for them:

| Item | Before | Now |
|---|---|---|
| S9 | extensionless name, existing `notes.html` replaced silently | saved as `notes (2).html` (the toast shows the real name); a `.html` name the dialog approved still replaces |
| E7 | POSIX `a\b.ts` → `a/b.ts` | `a\b.ts` kept inside the project on POSIX; Windows and unknown unchanged; no traversal through either |
| E6 | `שלום`, `数据库`, `🚀` → no result | found first, by keyword and smart; English unchanged (keyword quality gate passes) |
| E4 | old browser → "data is missing or damaged" | old browser → OLD_BROWSER (pending sign-off) |

## Rulings

- **Ruling (S9): a numbered name (`notes (2).html`) instead of replacing, asking again, or using an exclusive create.** Why: the dialog approved `notes`, not `notes.html`. Asking again would need new wording and a second dialog. An exclusive create would need the temp-and-rename write in export.ts changed. Numbering matches what browsers and Windows do, and the "Exported <name>" toast already tells the person the real name. Cost if wrong: someone who meant to replace `notes.html` gets a second file. That is cheap to notice and nothing is lost.
- ~~**Ruling (S9): the stat-then-rename race is accepted.**~~ **Superseded in fix round 1 (a5441152):** the name is now claimed with an exclusive create (`wx`) when the file is written, so there is no window between a check and the write. A file another program makes under the name is kept and the save takes the next number.
- ~~**Ruling (S9): a dangling symlink at the numbered name counts as free.**~~ **No longer true after fix round 1 (a5441152):** `wx` refuses any existing entry, a dangling link included, so the save takes the next number and the link stays.
- **Ruling (S9): only the extension case is guarded. A name the dialog returned with `.html` is trusted.** Why: the OS dialog already asked "replace?". Cost if wrong: none beyond today's behaviour.
- **Ruling (E7): the platform comes from the SanitizeContext folders (root, home, userData), because WorldDoc has no platform field.** Why: the export always runs on the machine that mapped the world, and those folders are that machine's real paths. Cost if wrong: a world mapped on Windows and exported on Linux (not possible today) would keep backslashes inside its own names.
- **Ruling (E7): an unknown platform (no folder starts with `/`) counts as Windows, so backslashes become separators.** Why: that is the old, privacy-safe behaviour: a separator can only cut names, never join them into a leak. Cost if wrong: a POSIX name with a backslash, in a context with no folders, is shown split.
- **Ruling (E7): outside the project, a name keeps only what follows its last backslash, and an absolute path not inside the root is read the Windows way.** Why: the outside-the-project rule promises a bare file name. Keeping the backslash there let `/home/dev\secret\x` or `../a\..\home\dev\x` spell out the account and folders. Cost if wrong: an outside file whose real POSIX name contains a backslash shows only its tail, which is the safe side.
- **Ruling (E6): ASK_INDEX_VERSION stays 1, even though its comment says to bump it when the tokenizer changes.** Why: the page rebuilds BM25 in the browser from the entry texts, with the tokenizer bundled in the same page. Nothing reads the stored version (blocks.ts only types it). The entry text format is unchanged, and the existing "keeps the spec values" test pins 1. Cost if wrong: none today. If a future reader ever compares versions, it would treat old and new pages alike, which is correct because their stored data is the same.
- **Ruling (E6): an emoji or symbol-only name fits only the exact whole name as typed, not when said among other words.** Why: substring matching on symbols would make an arrow `→` name fit any question containing an arrow, and the existing test bars names with no words of their own from fitting a question. Cost if wrong: "what is 🚀" finds nothing, while "🚀" alone finds the part.
- **Ruling (E6): a single non-ASCII letter (for example `中`) is a word; a single ASCII letter or digit is not, as before.** Why: one CJK character is often a whole word, while one Latin letter is noise. Cost if wrong: a few one-letter Greek or Cyrillic tokens add slight noise to BM25.
- **Ruling (E4): detect only `DecompressionStream` and show the message straight after DOM ready.** Why: the page's floor (Chrome/Edge 80, Firefox 113, Safari 16.4) is set by that API alone. Everything else the page uses is older. No dependency is added. Cost if wrong: a browser that has DecompressionStream but lacks some other ES2020 feature shows a blank page or the damaged-data message (see Concerns).

## Tests

All runs used `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`.

| Command | Result |
|---|---|
| `npx vitest run tests/electron/worldExportIpc.test.ts` | 88 passed |
| `npx vitest run tests/shared/world/exportSanitize.test.ts --coverage --coverage.include=src/shared/world/exportSanitize.ts` | 135 passed; 100/100/100/100 |
| `npx vitest run tests/electron/worldExport.test.ts tests/shared/world/documentation.test.ts tests/shared/world/documentationHtml.test.ts tests/renderer/worldExport/exportRoundTrip.test.ts` | 214 passed, 1 skipped |
| `npx vitest run tests/shared/world/askIndex.test.ts tests/renderer/worldExport/askBox.test.ts --coverage --coverage.include=src/shared/world/askIndex.ts --coverage.include=src/world-export/askBox.ts` | 90 passed; 100/100/100/100 |
| `npx vitest run tests/electron/worldAskQuality.test.ts tests/electron/worldExport.test.ts tests/renderer/worldExport/` | 207 passed, 2 skipped (the keyword quality gate passes unchanged) |
| `npx vitest run tests/renderer/worldExport/boot.test.ts --coverage --coverage.include=src/world-export/boot.ts` | 34 passed; 100/100/100/100 |
| `npx tsc --noEmit -p tsconfig.node.json --composite false && npx tsc --noEmit -p tsconfig.web.json --composite false` | clean, after each item |
| `npx eslint <changed files>` | 0 problems |
| e2e (electron): `npx playwright test -c playwright.export.config.ts --project=electron e2e/export-page/fallback.page.ts` | 3 passed (2.5 min): the WebAssembly fallback test, and the old-browser test on the smart and keyword pages. Each run logged the known `app.close()` teardown overrun warning (killed after 20 s), which is not a failure |
| full unit suite, `--maxWorkers=4` | see the end of this report |

The existing tests were not edited. The only edited line is in my own new E7 test, after the privacy fix.

## Wording (needs David's sign-off)

| Where | Old | New | Why |
|---|---|---|---|
| exported page, `boot.ts` OLD_BROWSER | (none; the page showed "This Lumopolis page's data is missing or damaged, so the world can't be shown.") | "This browser is too old to open this Lumopolis page. Open it in Chrome or Edge 80 or later, Firefox 113 or later, or Safari 16.4 or later." | The data is fine; the browser cannot decode it. The reader needs to know what to open it in. |
| `docs/DOCUMENTATION.md` §31 Limits | (none) | "An exported world needs Chrome or Edge 80 or later, Firefox 113 or later, or Safari 16.4 or later. An older browser shows a message saying so. The documentation page opens in any browser." | States the floor where the export docs list their limits. The documentation page needs no script, so it has no floor. |

S9, E6 and E7 add no wording. S9 reuses the existing "Exported <fileName>" toast, which now names the numbered file.

## Concerns

1. **In-app Ask does not use askIndex.** The in-app search goes through `filterWorld` (worldHost.ts, WP4a), so E6's NFC/NFD and non-Latin handling only reaches the exported page. Someone should check whether `filterWorld` matches `שלום` and NFD names. That is WP4a's file; I did not touch it.
2. **CJK text without spaces is one token.** `数据库连接` is one word, so the question `数据库` finds it only through its name (an exact fit) or the meaning ranking, not through BM25. Proper CJK segmentation (`Intl.Segmenter`) is not ES2020 everywhere on the floor (Firefox only gained it in 125). This is left as a known limit.
3. **A browser older than ES2020 shows nothing.** The bundle may fail to parse before boot() runs, so no message is shown at all. This only affects browsers below the stated floor.
4. **S9: "the parent folder is reopened by path" is not addressed.** The export still writes to a temp file in the chosen folder and renames it by path. A folder swapped for a link between the dialog and the write is not guarded against. That needs a handle-based write (out of scope, and risky on Windows).
5. **The website docs (termpolis-web) may list browser support too.** I did not check them; they are outside this repository.

## Tours follow-up (T3, T12: the export part)

From `codex-review-tours-voice-verified.md`, rows T3 and T12 and the "Proposed WPs" EXP line. Each is a separate commit.

| Commit | Item |
|---|---|
| fc9c59d6 | T3: `setFlat(true)` calls `viewer?.cancelActions()` before pausing the city, so a tour step waiting out its dwell (or a pending frame that resumes after 3D comes back) never writes its caption over the 2D map. Switching back to 3D cancels nothing. |
| aeb748b2 | T12: `buildPage` returns `dispose()` (on `Page`). It removes the document keydown listener and the window resize listener and disconnects the ResizeObserver. `boot`'s catch calls `page?.dispose()` (after the viewer is disposed, before `.wx-page` is removed), so a boot failure after the page was built leaves no listeners. |

Verified first: `controls.ts` `setFlat` never cancelled actions, and the keydown, resize and ResizeObserver hooks were anonymous with no way to remove them. Tests were written first and failed (4 red) before the fix.

Rulings:
- T3 cancels only on the way to 2D: in 2D a tour shows as the caption-list card (`playTour`), so there is nothing to cancel on the way back.
- T12: the disposer does not cancel a layout frame already queued by the observer. It fires at most once on detached nodes and does nothing visible. `dispose` also does not remove `.wx-page`; boot keeps doing that, as before.
- The 2D tour card for the in-app pane (T3's UI part) and the dwell-sleep cancel in `createWorldViewer` (T12's WP2 part) are not EXP's and are not touched.

No wording changes.

| Check | Result |
|---|---|
| `npx vitest run tests/renderer/worldExport/ --coverage` (controls.ts, boot.ts) | 139 passed; both files 100/100/100/100 |
| tsc (node, web, test), eslint on the changed files | clean, 0 problems |
| `npm run build:world-viewer` (runs `checkWorldExportBundle.cjs`) | "world-export.js is fine" |
| all export-page e2e, `npx playwright test -c playwright.export.config.ts --project=electron`, after both commits | 29 passed (15.3 min) |

## Fix round 1

From `exp-review.md` (Critical 1, Important 1, Minor 4) and the coordinator's rulings. Each item is a separate commit on `t11/exp`. The tests came first. For I1, M2 and M3, each new test was shown red on the old code: the fixed file was copied aside, HEAD's version put back with `git show HEAD:<file> > <file>`, the tests run, then the copy restored. No stash.

| Commit | Item |
|---|---|
| a37438fd | **C1 (E7).** On Linux and macOS every path is first read with each backslash as a separator. If that reading roots the path (`\home\dev\secret.txt`) or climbs out (`..\x`, `a\..\..\x`, `/home/dev/repo/a\..\..\..\ann\x`), it is outside the project, exactly as before 9dc50530. Only a path that stays inside the project under that reading keeps its backslashes as name characters (E7's case, `a\b.ts`). `see \home\dev\secret.txt` now exports as `see <outside the project>/secret.txt`. The test at exportSanitize.test.ts:686 now expects `<outside the project>/passwd`. |
| a5441152 | **I1 + M1 (S9).** The free name is now claimed when the file is written, not when the dialog closes. `asHtml` only marks a target whose `.html` Termpolis added (`newName`). `writeAtomically` writes the `.part`, then `claimName` creates `<stem>.html`, `<stem> (2).html` … `(100).html`, then one random name, each with `writeFile(name, '', { flag: 'wx' })`, and renames the `.part` over the empty file it created. Only EEXIST moves on to the next name. Any other error (M1) fails the save with the existing path-free message. A cancel during the claim, or a failed rename, removes both the `.part` and the claimed file. A `.html` name the dialog approved is still replaced as before. `ExportFs.writeFile` gained an optional `{ flag: 'wx' }`. Main passes `fs/promises`, which takes it as is. |
| 328fea6a | **M2.** `boot` declares `smart` and a `failed` flag outside the try. The smart chain checks `failed` after the first paint and never calls `startSmartAsk` once the boot has failed. The catch sets `failed` and attaches `smart?.catch(() => undefined)`, so the chain leaves no unhandled rejection whether or not the Ask box took it. |
| 509f6877 | **M3 (E6).** `plainName` strips U+FE0E and U+FE0F, so an exact-name match ignores variation selectors on both the name and the question (`❤️` and `❤` fit each other). The escapes in the source are written `\uFE0E\uFE0F`, never as the invisible characters. NFKC (full-width Latin) was left out as optional. |

Not done here, as ruled: the in-app Ask tokenizer (WP4a) and the website docs (M4).

New tests:
- exportSanitize: "reads a backslash as a separator on POSIX whenever that reading roots the path or climbs out of the project". It covers posix, design and macOS contexts: backslash-rooted paths, the home folder itself, `..\` climbs at the start and after a name, sanitizeText, and mixed separators. It also checks that `a\..\b.ts` keeps its backslash and that `a\b/../../x.ts` is outside.
- worldExportIpc:
  - Two concurrent `world:export` calls that both answer `D:\out\notes` (held until both dialogs have closed): the files come out as `notes.html` and `notes (2).html`, each its own world's whole page. The same holds for an export and a documentation save of one name.
  - A file another program makes under the name while the export runs is kept, and the export goes to `(2)`.
  - EACCES on the claim fails with NO_ACCESS and leaves no file behind.
  - All 100 numbered names and the random one taken: the save fails (EEXIST, 102 attempts) and no taken file changes.
  - A failed rename (FILE_IN_USE) and a cancel during the claim leave no file behind, and a cancel never renames.
- boot: two cases (the Ask box cannot be made; wiring it throws) on a smart page. The first frame is painted after the failure, `startSmartAsk` is never called, and there is no unhandled rejection.
- askIndex: an emoji with VS16, without it, and with VS15 all fit each other on either side. A lone selector is no name.

Red before the fix: for C1, the old code shows the whole path for every new backslash-rooted and climbing case (the review's probe), and the test at :686 asserted that whole-path output; I1 had 4 (`× claims the free name …`, `× never replaces a file another program made …`, `× counts a name as taken only when it exists …`, `× removes the name it claimed …`); M2 had 2; M3 had 1.

Rulings:
- **C1, "the stricter answer wins".** The ruling says to treat the backslash as a separator on Linux and macOS too. I apply that whenever the separator reading roots the path or leaves the project. A backslash is kept as a name character only when both readings stay inside the project. This keeps E7's in-project case (a POSIX file literally named `a\b.ts`) and is as strict as 9dc50530, or stricter, for everything else. If the ruling meant "always a separator, never a name character", E7's in-project case goes back to `a/b.ts`; that is a one-line change.
- **I1, the empty claimed file.** `wx` creates an empty file under the claimed name, which the rename then replaces. If Termpolis is killed between the claim and the rename, an empty `<name>.html` stays behind (next to the `.part`, which was already the case before). The cleanup on a failure or a cancel removes it.
- **I1, the approved `.html` name.** A name the dialog approved is still replaced, unclaimed: the dialog asked first, as S9 says.

Wording: none new. The all-names-taken case reuses the existing generic message ("Termpolis couldn't save the file (EEXIST).").

| Check | Result |
|---|---|
| `npx vitest run tests/shared/world/exportSanitize.test.ts --coverage` (exportSanitize.ts) | 136 passed; 100/100/100/100 |
| `npx vitest run tests/electron/worldExportIpc.test.ts tests/electron/worldExport.test.ts tests/electron/worldExportAsync.test.ts tests/electron/worldExportEmbedParity.test.ts --coverage` (export.ts, exportIpc.ts) | 167 passed; both files 100/100/100/100 |
| `npx vitest run tests/renderer/worldExport/boot.test.ts --coverage` (boot.ts) | 36 passed; 100/100/100/100 |
| `npx vitest run tests/electron/worldAskQuality.test.ts tests/renderer/worldExport/askBox.test.ts tests/renderer/worldExport/smartAsk.test.ts tests/shared/world/askIndex.test.ts --coverage` (askIndex.ts) | 105 passed; 100/100/100/100 |
| `npx tsc --noEmit` on tsconfig.node.json, tsconfig.web.json (`--composite false`) and tsconfig.test.json | clean |
| `npx eslint` on every changed file | 0 problems |
| `npm run build:world-viewer` (runs `checkWorldExportBundle.cjs`), under the e2e lock | `checkWorldExportBundle: …\dist-world\world-export.js is fine` |

Not run, under the coordinator's new rule: the full `vitest run` (the coordinator runs it per landing batch on the Linux machine) and the e2e specs, since this round touched none. An earlier full run in this worktree (before the rule) deleted `coverage/.tmp` mid-run twice, and had main-suite failures (worldGitHttps, accountsChooserE2eMock, codeIngest, mainThreadHotPaths) in files EXP never touched. Neither was resolved, and both are left for the Linux run.

## Fix round 2

From `exp-rereview-1.md` (Critical N1, Minor N2 and N3). Each item is a separate commit on `t11/exp`. The tests came first and were shown red on the old code: the fixed file was copied aside, HEAD's version put back with `git show HEAD:<file> > <file>`, the tests run, then the copy restored. No stash.

| Commit | Item |
|---|---|
| 5b163800 | **N1 (Critical).** A path that starts with a backslash is now read as rooted on every system, so it is found inside or outside the project like any absolute path and is never kept whole as one file name. On Linux and macOS `\home\dev\repo\src\a.ts` exports as `src/a.ts`, `\home\dev\repo` as `.`, and in text `see \Users\ann\repo\plan.md now` as `see plan.md now`. `backslashKept` now refuses any path that starts with a backslash (it refused only `\\` before). Windows twin: a path rooted on the current drive with its drive letter left out (`\Users\dev\repo\src\a.ts`, `/Users/dev/...`) is read on the drive of the project, userData or home folder it falls under, else on home's drive (`onDrive`). In text, `baseSource` gives a drive folder a drive-less alternative that never follows a drive, a share's `$`, a name or another slash, so `D:\Users\dev` and `x\Users\dev` are not taken for it. UNC: the long forms `\\?\` and `\\.\` with no drive after them stay rooted (`\\?\home\dev\repo\src\a.ts` exports as `src/a.ts`; before, it became the relative `home/dev/repo/a.ts`, which kept the account name). A host's share (`\\host\home\dev\repo\a.ts`) stays another machine's: `<outside the project>/a.ts`. The POSIX folder's backslash form is matched only where no name or slash comes before it, for the same reason. |
| 97af7821 | **N2.** `tokenize` strips U+FE0E and U+FE0F right after `normalize('NFC')`, so a digit keycap typed `1` + U+FE0F + U+20E3 and `1` + U+20E3 are one word. Written as escapes, never as the invisible characters. |
| 911851a6 | **N3.** The stale comment on the numbered save names (exportIpc.ts:130, above `field`) is removed. `MAX_NUMBERED` in export.ts keeps its own comment. |

New tests (exportSanitize.test.ts, three `it`s, so each example fails on its own):
- "reads a path that a backslash roots inside the project as project-relative, never with the home folder": posix `\home\dev\repo\src\a.ts` gives `src/a.ts`, `\home\dev\repo` gives `.`, `\home\dev/repo/x.ts` gives `x.ts`, mac `\Users\ann\repo\plan.md` gives `plan.md`; text `see \home\dev\repo\src\a.ts now`, `see \Users\ann\repo\plan.md now` and `cwd=\home\dev\repo done`; and `\a.ts` gives `<outside the project>/a.ts` (the cost below).
- "reads a path rooted on the current drive, its drive letter left out, like the drive path on Windows": `\Users\dev\repo\src\a.ts` and `/Users/dev/repo/src/a.ts` give `src/a.ts`, `\Users\dev` gives `<outside the project>`, `\Users\dev\Documents\plan.md` and `\etc\hosts` go outside, the same in text, a project on D: with home on C:, a design world (no project), and `D:\Users\dev`, `\\host\D$\Users\dev`, `x\Users\dev` and a drive-root project left as before.
- "reads the long forms with no drive after them as rooted on this machine, and a host's share as another machine's": `\\?\home\dev\repo\src\a.ts` gives `src/a.ts` (path and text), `\\.\home\dev\x` goes outside, `see \\.\Users\dev\repo\src\a.ts now` on Windows gives `see src/a.ts now`, and `\\host\home\dev\repo\a.ts` gives `<outside the project>/a.ts` (path and text).

askIndex.test.ts: "nameFit fits a digit keycap typed with or without a variation selector, on either side" (tokenize equal, nameFit both ways, and inside a question).

Red before the fix:

```
$ git show HEAD:src/shared/world/exportSanitize.ts > src/shared/world/exportSanitize.ts   # fix copied aside first
$ npx vitest run tests/shared/world/exportSanitize.test.ts
     × reads a path that a backslash roots inside the project as project-relative, never with the home folder
     × reads a path rooted on the current drive, its drive letter left out, like the drive path on Windows
     × reads the long forms with no drive after them as rooted on this machine, and a host's share as another machine's
AssertionError: expected '\home\dev\repo\src\a.ts' to be 'src/a.ts'
AssertionError: expected '<outside the project>/a.ts' to be 'src/a.ts'
AssertionError: expected 'home/dev/repo/src/a.ts' to be 'src/a.ts'
      Tests  3 failed | 136 passed (139)

$ git show HEAD:src/shared/world/askIndex.ts > src/shared/world/askIndex.ts
$ npx vitest run tests/shared/world/askIndex.test.ts
     × nameFit fits a digit keycap typed with or without a variation selector, on either side
AssertionError: expected [ '1️⃣' ] to deeply equal [ '1⃣' ]
```

The text example `see \Users\ann\repo\plan.md now` (mac) and the Windows text twin `see \Users\dev\repo\src\a.ts now` were also probed on the old code (esbuild bundle of HEAD's exportSanitize.ts): both came back unchanged, account name included.

Rulings:
- **N1, the cost.** A real Linux or macOS file whose name starts with a backslash (`\a.ts`) is now shown as a rooted path (`<outside the project>/a.ts`). That is the safe side: such names are rare, and the other reading leaked the home folder. A backslash inside a name (`a\b.ts`, E7) is still kept where both readings stay in the project.
- **N1, drive-less on Windows.** `\x` means the current drive. Termpolis can't know which drive was current for whoever wrote it, so it takes the drive of the project, userData or home folder the path falls under, else home's. A path that falls under none is outside either way.

Wording: none new or changed.

| Check | Result |
|---|---|
| `npx vitest run` on the 13 files that import exportSanitize, askIndex or exportIpc (ipcChannelSync, worldAskQuality, worldExport, worldExportAsync, worldExportEmbedParity, worldExportIpc, askBox, boot, exportRoundTrip, smartAsk, askIndex, documentation, exportSanitize) `--coverage` on exportSanitize.ts, askIndex.ts and exportIpc.ts | 13 files, 529 passed; Statements 100% (598/598), Branches 100% (430/430), Functions 100% (150/150), Lines 100% (438/438) |
| `npm run typecheck` (node, web, test) | clean (exit 0) |
| `npx eslint` on every changed file | 0 problems |
| `npm run build:world-viewer` (runs `checkWorldExportBundle.cjs`), under the e2e lock | `checkWorldExportBundle: …\dist-world\world-export.js is fine` |

Not run, under the coordinator's rule: the full `vitest run` and e2e (no spec touched).

Note: the N1 commit message lost one backslash in each long form when the shell passed it (it reads `\?\` and `\.\` for `\\?\` and `\\.\`). The code and tests are right.

## Fix round 3

Head: 4ea62a1c (branch t11/exp, not pushed). Five commits, one per item:

| Item | Commit | What changed |
|---|---|---|
| R1 (Critical) | 7d397c50 | `baseSource`: a POSIX home folder written with backslashes is rewritten after any character except a host's name (`\\host\home\ann` stays that host's folder). The Windows drive-less form is rewritten after anything except a drive letter, a share's `$` (`\\host\D$\…`), a name character or another slash. The character in front is kept (`PATH=/bin:` keeps its `n:`). |
| R2 (Important) | 9ed544d1 | `knownPattern`: a known folder ends only at a separator, a quote, whitespace, the end of the text, or punctuation that ends a sentence or a list (a dot only when no name follows it). A name that runs on with anything else (`DEV~1`, `dev+old`) is taken whole as a folder beside the known one, and its name is never shown. `relativePath` never shows the home folder's own name as the basename of a path outside the project. |
| 3(a) | 6599d96e | Test only. The Unicode split (`/[^\p{L}\p{N}\p{M}]+/u`) shipped in 7adc8b57. The new test asks five questions with a CJK, Cyrillic or accented name inside English text. |
| 3(b) | a2682646 | `export.ts`: for a new name it picks, Termpolis hard-links the written .part to that name (`fs.link`, so the name holds the whole file in one step), then removes the .part. Where hard links fail with anything but EEXIST (FAT, some shares), it falls back to the old empty `wx` claim plus rename, starting again at the same name. `ExportFs.link` is optional; main passes `fs/promises`, which has it. |
| 3(c) UI M4 | 4ea62a1c | Applies the 61d5d657 hunks (`export const tourCard` in engine/cards.ts plus its test). controls.ts drops its own copy and imports the app's; controls.test.ts checks that the 2D card is exactly `tourCard(tour)`. |

### R1 tests (exportSanitize.test.ts, "rewrites a backslash-written folder after any character but a host name…")
For posix (`\home\dev`), mac (`\Users\ann`) and win (`\Users\dev`), each form below is checked to equal its expected output and to have no account name in it (case-insensitive):
`cwd:H` → `cwd:<outside the project>`, `cwd:H\x`, `a.ts:12:H\x`, `see src\..\..\..H\.ssh\id_rsa now` → `see src\..\..\..<outside the project>/id_rsa now`, `see ..H\x now`, `see .H\x now`, `-H\x`, `$H\x`, `PATH=/bin:H\bin` → `PATH=/bin:<outside the project>/bin`, `a.ts:12:H\repo\src\a.ts` → `a.ts:12:src/a.ts`.
These still hold: `\\host\home\dev\repo\a.ts` (posix) → outside, `\\host\D$\Users\dev\…` and `D:\Users\dev\…` (win) → outside, `x\Users\dev` kept.

### R2 tests ("ends a known folder only where its name ends…" and "never shows the home folder's own name…")
Win, with no `dev` in any output: `{"cwd":"\\Users\\DEV~1\\x"}` and `{"cwd":"C:\\Users\\DEV~1\\x"}` (JSON-escaped, without and with a drive) → `{"cwd":"<outside the project>/x"}`. Also `see \Users\DEV~1\x now`, `see C:\Users\DEV~1\x now`, `see /c/Users/DEV~1/x now`, `cwd:\\?\C:\Users\DEV~1\x`, `C:\Users\DEV~1, then`, `C:\Users\DEV~1\x\..\`, `C:\Users\DEV~1\DEV~1`, `C:\Users\dev+old\y`, `C:\Users\dev, then`, `C:\Users\dev. Then` and `(see C:\Users\dev)`.
Two are left to the revealing pass as before: `/api/users/devices` (mac, home `/Users/dev`) unchanged, and `/home/dev2/x` → outside.
Basename guard: `\\host\home\dev` → `<outside the project>`, `x \\host\home\DEV:12` → `x <outside the project>:12`, `{"cwd":"\\Users\\dev"}` and `PATH=\\Users\\dev:/bin` (win) → outside. Unchanged: `/srv/dev.txt`, `/srv/dev2`, an in-project `dev`, and a home with no name (`/`).

### 3(b) tests (worldExportIpc.test.ts; memFs gains an optional `link`)
- A kill right after the page reaches its name: rename and the .part removal never finish, and the name already holds the whole page (`</html>` at the end). No `wx` claim and no rename are made.
- A linked save skips a taken name (`notes (2).html`), removes its .part, reports the linked file's size and leaves `notes.html` alone. The documentation is placed the same way.
- With links failing with EPERM, ENOTSUP or EXDEV: one link is tried, then the same name and the ones after it are claimed with `wx` and renamed onto, as before.
- Every name taken (101 links, then the random name): the save fails with EEXIST and leaves nothing. A cancel during the link removes the linked name and the .part.

### Red first
```
$ cp exportSanitize.ts aside; git show HEAD:src/shared/world/exportSanitize.ts > src/shared/world/exportSanitize.ts   (911851a6 source, R1 tests)
     × rewrites a backslash-written folder after any character but a host name, and keeps the character before it
$ (R1 source at 7d397c50, R2 tests)
     × ends a known folder only where its name ends, so a short or longer name beside it never shows
     × never shows the home folder's own name as the basename of a path outside the project
$ askIndex.ts with the old English-only split /[^a-z0-9]+/ (by script, restored after)
AssertionError: expected 'en' to be 'zh'
      Tests  3 failed | 2 passed | 68 skipped (73)
$ git show HEAD:src/main/world/export.ts > src/main/world/export.ts   (6599d96e source, new tests)
 FAIL ... hard-links a new name to the written page, so a kill at any point never leaves an empty or partial file there
AssertionError: expected '' to match /<\/html>\s*$/        <- the empty file a kill leaves at the name today
      Tests  6 failed | 92 passed (98)
```
Each file was restored from its copy afterwards, and `git diff --stat` was checked.

### Leak probe (52,932 cases: 9 contexts, every form, 31 wrappers plus JSON; a leak is the account name or its `~` short name in the output, case-insensitive)
```
$ node leakprobe.cjs b509=es-509f6877.cjs b911=es-911851a6.cjs head=es-4ea62a1c.cjs
cases 52932
b509 leaks 15067 prefix-eaten 819
b911 leaks 14062 prefix-eaten 635
head leaks 1636 prefix-eaten 281
leaks at head not at b509: 0
leaks at head not at b911: 0
leaks at head at neither earlier: 0
prefix eaten at head at neither earlier: 0
```
Each bundle is esbuild of `git show <commit>:src/shared/world/exportSanitize.ts`.

| Version | Leaks | Prefix eaten |
|---|---|---|
| 509f6877 | 15067 | 819 |
| 911851a6 | 14062 | 635 |
| 4ea62a1c (new head) | 1636 | 281 |

No form leaks at the new head that didn't leak at either earlier one: 0 against 509f6877 and 0 against 911851a6.
The 1636 leaks left are all at both earlier heads too:
- drive-relative `C:Users\…` (out of scope 4)
- percent-encoding (out of scope 5)
- POSIX `.\home\qacct\…`, which on POSIX is a name inside the project

The 281 eats left are the established glued-drive reading (`cwd:` and `/bin:` read as drive `d:`, out of scope 2), which is tested as is.

### Checks
| Check | Result |
|---|---|
| `npx vitest run` exportSanitize, askIndex, cards, tests/renderer/worldExport/ (askBox, blocks, boot, controls, controlsEngine, exportRoundTrip, smartAsk), worldExport, worldExportAsync, worldExportEmbedParity, worldExportIpc `--coverage` on exportSanitize.ts, askIndex.ts, cards.ts, controls.ts, export.ts, exportIpc.ts | 14 files, 558 passed; Statements 100% (1322/1322), Branches 100% (838/838), Functions 100% (293/293), Lines 100% (996/996) |
| The other importers: ipcChannelSync, worldAskQuality, documentation, worldCardText | 4 files, 96 passed |
| `npm run typecheck` (node, web, test) | exit 0 |
| `npx eslint` on every changed file | 0 problems |
| `npm run build:world-viewer`, under the e2e lock | `world-export.js 736.87 kB` (736,871 bytes, under 800,000); `checkWorldExportBundle: … is fine` |

Not run, under the coordinator's rule: the full `vitest run` and e2e (no spec touched).

### Rulings and concerns
- **R2 is wider than the review's literal fix.** Ending at a separator, quote, whitespace or the end alone would send `/c/Users/WACCT~1/x` (Git Bash) to the general pattern, which has no Git Bash form, and it would leak. So a name running on with a non-name character is taken whole as a "folder beside" and replaced. Sentence and list punctuation (`,` `;` `:` `.` `)` …) still ends a folder, as it did.
- **New behaviour: the home folder's own name is never a basename outside the project.** `\\host\home\dev` → `<outside the project>`. This also closes out-of-scope 1 (a doubled backslash read as UNC) and 6 (a UNC path ending in the account name) for the account name itself.
- **3(b) fallback.** On a volume without hard links, the old empty claim is still used, so a kill there between the claim and the rename can still leave an empty file. Removing such a claim on start-up was not added (it would need a record of the claims).
- **3(a)** needed no code change: the split had already shipped. Only the test is new.
- Wording: none new or changed.
