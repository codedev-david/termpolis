# COPY1 review

## Round 1 (Opus)

- **Reviewed:** `git diff 572f6c2c b47c60e9` (origin/batch/copy1, one commit, 42 files), read with `git show b47c60e9:<path>`, nothing checked out.
- **Against:** signoff-decisions.md (line-10 marker rule, A, B1–B12, C, and the "COPY1 (2026-11-28)" entry) and copy1-report.md.
- **Verdict: LAND AFTER FIXES.** Every B row is exact. No old string survives in src, e2e, tests, docs or MCP text. No behavior changes beyond copy. The fixes below are small: two markers claim approval for something not approved, two strings have no literal pin, and the one stage gap that is already ruled.

### What was checked and holds

1. **B1–B12 text.** Each row matches signoff-decisions.md character for character:
   - LumopolisSettings.tsx:235 (B1); index.ts:2174 (B2); termpolis-githook.cjs:266 (B3); gitSource.ts:68 / :70 / :43 (B4 / B5 / B6);
   - worldNotes.ts:18 and worldStore.ts:83, the same words (B7); worldNotes.ts:39 (B8); WorldAnswer.tsx:35 (B9); useVoiceInput.ts:17 (B10); stageWords.ts (B11);
   - world-view-design.md:180, §5.6 (B12).
   - Searching for every old phrasing finds nothing left. Docs and MCP tool text never quoted these strings. The B5 sibling export.ts:137 NO_PROPOSAL ("anymore") matches. The non-Lumopolis "any more" sites are correctly left, since B5 rules them out of scope.
2. **Stages.** The full set main can send is compile.ts:37 `CompileStage` (structure, boundaries, grouping, status, labelling, layout), plus worldHost.ts 'cloning' (1396/1401/1429) and the early 'structure'/'boundaries' posts (1280/1283).
   - All of them have a word except `layout`, which is the gap already ruled ("Arranging"). Nothing else is missing.
   - The fallback is sensible: 'Mapping' is checked with an own-property test, so `__proto__`, `constructor` and `toString` fall back too.
   - The visible text `{pct}% · {word}` and the spoken text `Mapping: {word}` use the same word. The progressbar's accessible name, "Mapping progress", contains the visible label "Mapping". WCAG 2.5.3 holds.
   - Ids on the wire are unchanged. WorldView.tsx:1251 still compares the id 'labelling', not a word.
3. **Markers.** 43 markers were flipped to `SIGNED OFF 2026-11-27 (signoff-decisions.md)`. Searching src, e2e, tests and docs under every pending phrasing I could think of ("PENDING SIGN-OFF", "pending David", "awaiting", "Wording pending", "PROPOSED wording") finds no A/B marker left.
   - The six C markers (holotable plan :356/358/360, holotable spec :234, world-responsive.spec.ts:1339, world-scenarios.spec.ts:463) are correctly left under line 10's A/B scope.
   - Two flipped markers overclaim: see M1 and M2.
4. **Tests pin the new text.** Pinned literally: B1 (LumopolisSettings.test:290), B2 (mainIpcGit.test:915, now exact; :1088 for the remove sibling), B3 (gitHookScanner.test:302), B4 (worldGitSourceExec.test:347), B5 (worldIpcSources.test:442, WorldViewSources.test:799-800), B6 (worldGitSource.test:523), B7 (worldNotes.test:29, worldIpc.test:590), B8 (worldNotes.test:6), B9 (e2e only), B11 (stageWords.test, WorldView.test:209-216). B10 and NO_PROPOSAL have no literal pin: see M4 and N1.
5. **Behavior.**
   - The text matchers move with their constants. isFilesNotice (worldNotes.ts:84) uses startsWith(SAVED_BY_NEWER) and the updated READ_CAPPED regex (:14). WorldView.tsx:162 annotateFailed compares against savedByNewerNotice(), and main and the renderer carry the same B7 words.
   - WORLD_SAVED_BY_NEWER is refused by error code in ipc.ts:83 ANNOTATE_REFUSALS, not by its text.
   - filesNotice builds its text from doc flags, not from stored text, so worlds already saved are unaffected.
   - No IPC code, i18n key, test id or setting key changed. mcpServer.ts:1675's `startsWith('Memory is locked (')` matches a different string, not B9.
6. **Copy quality.** The new strings are plain US English, and each sibling pair (install and remove refusal, B7 main and renderer, B5 and NO_PROPOSAL) uses one form.
7. **CI.** The soak runs 46123416496, 46123426155 and 46123435922 all concluded success, and their logs check out b47c60e9 (the run headSha shows main because they were workflow_dispatch runs with `ref`).
   - I could not run focused vitest locally: the copy1 worktree's node_modules junction was removed (ERR_MODULE_NOT_FOUND), and installing is forbidden.

### Findings

**M1. MINOR: a sibling string is marked SIGNED OFF and reworded without any ruling.** src/main/index.ts:2177-2181.
- **Problem:** SHIELD_NOT_REMOVED.hooksPath was changed to "The Commit Shield was not removed: this repository's settings put its git hooks outside it (core.hooksPath)." Its marker was flipped to SIGNED OFF with the note "hooksPath in the install refusal's words, B2".
- B2 approves only the install refusal (SHIELD_NOT_INSTALLED). SHIELD_NOT_REMOVED is not a row in A or B, so this marker records an approval that does not exist. The new wording is good and consistent with B2, but under line 10 only an A or B item may carry SIGNED OFF.
- **Fix:** have the sign-off owner add one line to signoff-decisions.md ruling the remove refusal as B2's mirror. Otherwise put back `PENDING SIGN-OFF` on that block, keeping the new wording.

**M2. MINOR: the WorldToolbar marker covers a tooltip that is not the approved text.** src/renderer/src/components/World/WorldToolbar.tsx:107 (marker), :115 (QUALITY_TITLE).
- **Problem:** the marker now reads "SIGNED OFF ... (look A2): the menu's label, its four choices and its tooltip". But QUALITY_TITLE is still "How much the 3D map draws. Auto lowers it by itself when frames come too slowly.", which is not the A2.1 tooltip text approved in signoff-decisions.md.
- The approved text lives on origin/batch/look-a2-1 (aa1272a0) in qualityChoices.ts:15, which carries its own PENDING marker at :6 and deletes these WorldToolbar lines. So the marker overclaims, and the two branches will conflict on rebase.
- **Fix:** scope the marker to "the menu's label and its four choices", and add "the tooltip's approved words land with A2.1". Otherwise leave this block PENDING and let A2.1 flip it. Tell the A2.1 owner about the conflict, and that qualityChoices.ts:6 should be flipped there.

**M3. MINOR (already ruled): `layout` has no stage word.** src/renderer/src/world/engine/stageWords.ts (STAGE_WORDS).
- **Problem:** the compiler's last stage reads "40% · Mapping" and is heard as "Mapping: Mapping". The ruling is "Arranging".
- **Fix:**
  - Add `layout: 'Arranging'`.
  - In stageWords.test.ts, move layout from the fallback cases to the words, and add a test that every CompileStage value plus 'cloning' has its own word (a typed list, so a new stage fails the test).
  - Update WorldView.test.tsx:209-210 to '40% · Arranging' and /^Mapping: Arranging$/.

**M4. MINOR: B10 has no literal pin.** src/renderer/src/hooks/useVoiceInput.ts:17; tests/renderer/useVoiceInput.test.ts:735/754/767.
- **Problem:** the tests compare against the imported RECORDING_CAP_MESSAGE, and TerminalPane.test.tsx:2780 does the same. WorldAsk and WorldHome use their own fixture text. A later edit to the constant would pass every test, which breaks check 4's bar ("tests pin the new strings exactly").
- **Fix:** add `expect(RECORDING_CAP_MESSAGE).toBe('Recording stopped at the 5-minute limit. What you said up to then was transcribed.')` in useVoiceInput.test.ts.

**M5. MINOR: B9 is pinned only in e2e.** src/renderer/src/components/World/WorldAnswer.tsx:35; tests/renderer/world/WorldAsk.test.tsx:172-183.
- **Problem:** the unit test loops over the NO_MEMORY_NOTE constant. Only e2e/world-responsive.spec.ts:1190 holds the literal, so a change would surface only in the soak.
- **Fix:** add a literal `toBe` on NO_MEMORY_NOTE.locked in WorldAsk.test.tsx.

**N1. NIT: NO_PROPOSAL has no literal pin.** src/main/world/export.ts:137.
- worldExport.test.ts:336 and worldExportIpc.test.ts:594 compare only against the constant.
- **Fix:** add one `toBe("That proposal isn't in this world anymore.")`.

**N2. NIT: B8's e2e is effectively unexercised.** e2e/world-scenarios.spec.ts:403 runs only with WORLD_SCENARIO_HUGE=1, so neither the soak nor CI runs it.
- The unit pin in worldNotes.test.ts:6 covers the text. Acceptable, but note it in the report as unit-pinned only.

**N3. NIT: nobody owns the C markers.** The six C markers listed above stay PENDING, and no package is named to flip them once their C items land.
- **Fix:** add an owner per marker in signoff-decisions.md's C section (most belong to the holotable/look packages), or the release grep for PENDING will catch them late.

**N4. NIT: the report's file count is wrong.** copy1-report.md:3 says "51 files", but the commit touches 42 (`git diff --stat 572f6c2c b47c60e9`).
- **Fix:** correct the count.

**N5. NIT (outside COPY1 scope, for a later copy pass): UK spelling in visible Lumopolis text.** src/shared/world/documentation.ts:38-39, NOT_SEEN and NOT_SEEN_DESIGN, say "behaviour". It is rendered into the documentation export (:239).
- **Fix:** in a later approved-copy row, change it to "behavior" with its tests. Do not change it under COPY1 without a ruling.

### Overlaps with other branches

- **origin/batch/dsn (0853eedc)** makes the identical B7 change in worldNotes.ts and worldStore.ts. Whichever lands second should take the other side's text unchanged. It is the same string, so the merge is trivial.
- **origin/batch/look-a2-1 (aa1272a0)** conflicts with WorldToolbar.tsx:104-115 (see M2).
