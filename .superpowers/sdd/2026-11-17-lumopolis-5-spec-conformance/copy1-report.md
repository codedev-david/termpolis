# COPY1 report (signoff-decisions.md section B, line-10 markers, line-80 note)

- **Commit:** b47c60e94f161799232207639149bc112fb33088 on `batch/copy1` (worktree `C:\Users\DavidEngelhart\repos\termpolis-copy1`, branch t92/copy1), rebased onto origin/main 572f6c2c. That main commit changes only tests/electron/shellIntegrationSpawn.test.ts. Before the rebase the commit was 5d80b069 on 3d4550ec, pushed with --force-with-lease. b47c60e9 touches 42 files (`git diff --stat 572f6c2c b47c60e9`; the 51 first written here was wrong, review R1 N4), all text plus the STAGE_WORDS lookup.
- **DSN collision (B7):** origin/batch/dsn did not exist when I checked, so B7 is done here.

## B1–B12

| Row | Where (file:line) | Status |
|---|---|---|
| B1 | src/renderer/src/components/SettingsPane/LumopolisSettings.tsx:235 `aria-label="Show frame rate"`; test tests/components/LumopolisSettings.test.tsx:290 | done |
| B2 | src/main/index.ts:2174 (install refusal, new text); sibling :2180 (remove refusal, "own" dropped to match); tests/electron/mainIpcGit.test.ts:915 (now exact) and :1088 | done |
| B3 | src/mcp-adapter/termpolis-githook.cjs:266; tests/electron/gitHookScanner.test.ts:302 | done |
| B4 | src/main/world/gitSource.ts:68; tests/electron/worldGitSourceExec.test.ts:347 | done |
| B5 | src/main/world/gitSource.ts:70 "anymore"; sibling src/main/world/export.ts:137 NO_PROPOSAL "anymore"; tests/electron/worldIpcSources.test.ts:442, tests/renderer/world/WorldViewSources.test.tsx:799-800 | done |
| B6 | src/main/world/gitSource.ts:43 "stopped downloading it"; new pin tests/electron/worldGitSource.test.ts:523 | done |
| B7 | src/renderer/src/components/World/worldNotes.ts:18 and src/main/world/worldStore.ts:83 (the same words); tests/renderer/world/worldNotes.test.ts:29, new pin tests/electron/worldIpc.test.ts:590 | done |
| B8 | worldNotes.ts:39 (text) and :14 (READ_CAPPED regex, so isFilesNotice still sees it); worldNotes.test.ts:6; e2e/world-scenarios.spec.ts:403 | done |
| B9 | src/renderer/src/components/World/WorldAnswer.tsx:35; e2e/world-responsive.spec.ts:1190 | done |
| B10 | src/renderer/src/hooks/useVoiceInput.ts:17; fixtures tests/renderer/world/WorldHome.test.tsx:704/707/708/761 and WorldAsk.test.tsx:612/614/616/628 | done |
| B11 | new src/renderer/src/world/engine/stageWords.ts (STAGE_WORDS + stageWord, own-property check, frozen); WorldEmptyState.tsx:92 (`{pct}% · {words}`) and :96 (`Mapping: {words}`); new tests/renderer/world/stageWords.test.ts (100%); tests/renderer/world/WorldView.test.tsx:209-216 | done |
| B12 | docs/superpowers/specs/2026-11-15-world-view-design.md:180 (§5.6, "Memory evidence" bullet) | done |

Notes:
- **B11 file location.** stageWords.ts lives under `src/renderer/src/world/engine/`, not `components/World/`. Coverage `include` takes `components/**/*.tsx` only, so a `.ts` file under components/World would have gone ungated. Under engine/ it falls under the 100% engine gate. Ids are unchanged on the wire.
- **B11 observation (resolved in R1, M3).** `layout` used to have no row and read "40% · Mapping" / "Mapping: Mapping". It now reads "Arranging", and stageWords.test.ts checks that every stage main sends has its own words.
- **B5 siblings not changed (outside Lumopolis, candidates for a later pass):** "isn't registered any more" in src/main/accountsIpc.ts:1010, AgySwitchSheet.tsx:65, SignInSheet.tsx:27, conductorManager.ts:344, swarmRestart.ts:681 and their tests.

## Markers (line-10 rule)

- **43 markers** now read `SIGNED OFF 2026-11-27 (signoff-decisions.md)`, across 25 src files. Both sections A and B are covered: headlessExec, index.ts (5, one of them split over two lines), gitSource (7), ipc (3), lumopolisOpen, windowError, worldClient, worldStore (3), termpolis-githook.cjs, LumopolisSettings (4), SecuritySettings, LumopolisSidebarEntry, WorldCard, WorldEmptyState, WorldToolbar, WorldView, worldNotes, worldTargets, cards.ts, types.ts (2), WorldAnswer ("PROPOSED wording, awaiting David's sign-off"), useVoiceInput (2), voiceDeadline, world-export/boot.ts. The last few used "Pending David's sign-off" or "Wording pending" phrasings.
- `git grep "PENDING SIGN-OFF"` over src finds none left.
- **Left as is (section C rulings, not A or B):** docs/superpowers/plans/2026-11-24-wp-look-holotable.md:356/358/360, docs/superpowers/specs/2026-11-24-lumopolis-holotable-look-design.md:234, e2e/world-responsive.spec.ts:1339 and e2e/world-scenarios.spec.ts:463.

## Gates

- **typecheck:** node, web and test all at 0 errors (re-run on web and test after the stageWords move, and on test after the rebase; shellIntegrationSpawn, stageWords and worldNotes pass after the rebase). **lint:** 0 errors, 444 warnings, all pre-existing.
- **Targeted vitest:** 15 changed test files plus 22 files around the marker files all pass (883 passed, 2 skipped in the second batch).
- **Full suite with coverage, under suite.lock (1053 s):** 32746 passed, 19 failed, 79 skipped. Coverage is 99.35 / 98.7 / 99.04 / 99.67 (gates 96/95/96/97 hold), and the world dirs report no threshold error.
  - Failures by file: gitHookE2E, secureFile.integration, accountsChooserE2eMock, codeIngest, debUpdateRunner, gitSafetyHarness, mainThreadHotPaths, worldGitHttps, worldScenarios.
  - Alone, all pass except gitSafetyHarness: 19/19, 11/11, 35/35, 27/27, 13+4 skipped, 18/18, 6+3 skipped, 14/14.
  - **gitSafetyHarness (load, not COPY1).** Run alone 4 times while other packages ran their suites (dsn, SHOT), it failed a different set each time: 1, 2, 4 and 4 of 33, at 80–320 s per test against 30 s git timeouts.
    - None of its imports changed in this commit (gitCommand, gitCache, gitSafety, commitScan, labelContext, worldRuns, fileSnapshot, procHost, binPath).
    - **A/B on the same box:** the failing tests ("own config filter", "diff.submodule=diff", the 3 "partial clone" tests) give 5 passed on main 572f6c2c and 5 passed on COPY1 b47c60e9.
    - I did not get a clean whole-file pass alone, because the box was never quiet for long enough. The file is on the known load-only list.
- **stageWords.ts and WorldEmptyState.tsx:** 100% lines, branches and functions (lcov).

## E2E soak (sha 5d80b069d68d9cd48555b4d835bf1fc34da3c0de; specs e2e/world-scenarios.spec.ts e2e/world-responsive.spec.ts; copies [1, 2])

### Final, on the rebased sha b47c60e94f161799232207639149bc112fb33088: all three pass the bar

| OS | Run | Result |
|---|---|---|
| ubuntu-24.04 | 46123416496 | success, 0 failed, 0 flaky, 0 retries |
| windows-latest | 46123426155 | success, 0 failed, 0 flaky, 0 retries |
| macos-latest | 46123435922 | success, 0 failed, 0 flaky, 0 retries |

### Earlier, on 5d80b069 (before the rebase), and why the reruns were needed

| OS | Run | Result |
|---|---|---|
| macos-latest | 46116325900 | success, 0 failed, 0 flaky, 0 retries |
| ubuntu-24.04 | 46116292747 | success, **1 flaky** |
| ubuntu-24.04 (rerun) | 46118085426 | success, 0 failed, 0 flaky, 0 retries |
| windows-latest | 46116309246 | **failure**, 1 failed (copy 1,1) |
| windows-latest (rerun) | 46118883539 | success, **2 flaky** |

- **Why the reruns were needed.** Every bad result on 5d80b069 was the same test: world-responsive.spec.ts:1332 "dragging the pane divider with a line card open stays smooth". It failed the assertion "no frame of the page spends over 200 ms on its own work during the drag", with one software-rendered frame of 268 ms on ubuntu.
- **Why it is not COPY1.** This is main's own long-frame timing check, and it flakes on main too: ubuntu 45979011981 and 45922582589, windows 45923237925, macOS 45997623651. A2.1 is meant to replace it but has not landed. COPY1 changes no rendering, drag or resize code. Each rerun was on the same sha and asked one question: does it pass the 0-flaky bar? On the rebased sha all three OSes did.
- **Text-pinning e2e.** world-responsive:1169 (B9, memory-locked) passed on every OS in every run.
- **Not run in the soak:** world-scenarios:403 (B8), whose test runs only with WORLD_SCENARIO_HUGE=1. Its text is pinned by tests/renderer/world/worldNotes.test.ts:6, which passes.

## Cleanup
- The node_modules junction in `C:\Users\DavidEngelhart\repos\termpolis-copy1` was removed with `cmd /c rmdir`; main's node_modules is intact. The worktree is kept, on t92/copy1 at b47c60e9.

## Review round 1 fixes (commit 198ff31d48ae127bba27eef3cc7f4b7720a1aadd, pushed to batch/copy1)
Rulings: signoff-decisions.md "COPY1 R1". The commit touches 12 files; the branch as a whole is 48 files against 572f6c2c.
- **M1.** src/main/index.ts SHIELD_NOT_REMOVED keeps SIGNED OFF. Its hooksPath wording now cites "COPY1 R1 M1".
- **M2.** WorldToolbar.tsx keeps SIGNED OFF. The tooltip now cites "COPY1 R1 M2". A2.1 deletes these lines; on the rebase after A2.1 lands, COPY1 keeps whatever A2.1 leaves.
- **M3.** stageWords.ts gains `layout: 'Arranging'`.
  - stageWords.test.ts has a typed list of every stage main sends (CompileStage plus 'cloning'), with a compile-time check that the list is complete. Each stage must have its own words, never "Mapping".
  - WorldView.test.tsx:209-210 now pins '40% · Arranging' and /^Mapping: Arranging$/.
- **M4.** useVoiceInput.test.ts pins RECORDING_CAP_MESSAGE word for word with toBe (B10).
- **M5.** WorldAsk.test.tsx pins NO_MEMORY_NOTE.locked word for word with toBe (B9).
- **N1.** worldExport.test.ts pins NO_PROPOSAL word for word with toBe.
- **N5.** documentation.ts:38-39 now say "behavior". Updated to match:
  - documentation.test.ts:453/459/460;
  - the documentationHtml snapshot:93;
  - the same words in the spec docs/superpowers/specs/2026-11-20-lumopolis-export-and-docs-design.md:244.
- **N4.** The file count above is corrected.
- **Gates.**
  - typecheck (node, web, test): 0 errors.
  - eslint on the 10 changed code files: 0 errors.
  - Focused vitest: 8 files, 650 passed, 1 skipped (stageWords, WorldView, WorldAsk, useVoiceInput, worldExport, documentation, documentationHtml, mainIpcGit).
  - stageWords.ts: 100% lines, branches and functions.
- **Soaks:** none yet. They run after the rebase onto main once A2.1 has landed.
