# FLAKES Codex Round 1 (david-linux job d07a14d72cfc13ab-42bdcc2b2666, 98cb0a4c) — LAND AFTER FIXES
- High worldHost.ts:650 — a sync reader throw during a typing REST becomes a rejection read as an absent file (same reader aborts the snapshot without a rest); cancel during a rest lets queued disk reads start after cancellation returns. Probe /tmp/fl1/tests/probe/typing.test.ts.
- High ipc.ts:419, progressPace.ts:34 — pending progress can arrive after the page handles an error/cancel and restore "updating"; a same-stage retry's first event delayed by the previous run's lane; project removal leaves the lane; emitted 100% events bypass pacing and clear pending. Probe /tmp/fl1/tests/probe/progress.test.ts.
- Medium webglSupport.ts:104 — a silent worker stays alive forever, every waiting pane on DOM; a later pane can retry successfully while earlier panes stay on DOM. Probe /tmp/fl1/tests/probe/webgl.test.ts.
- Medium webglSupport.ts:46/:124 — an already-lost probe context can look like hardware; a hardware reply invalidated by a page context loss still reaches waiting panes and grants leases. Same probe.
- Low e2e/lumopolis-sources.spec.ts:334 — any different sole outline satisfies the poll; check the Payments building holds index.test.ts. Probe /tmp/fl1/tests/probe/payments.test.ts.
- Targeted tests pass; 2 host tests fail on the base archive too; e2e unverified.

## Round 2 (Codex, job d07a14d72cfc13ab-209a3cad7165, 3d270295) — LAND AFTER FIXES
- High progressPace.ts:71 — incoming progress events carry no run id: compile A still emitting when same-project relayout B begins -> A's next event shown as B's progress; a late event after settle opens an unowned lane. Archive probe reproduced.
- High worldHost.ts:1361 — sync reader throw after a rest rejects the snapshot, but releasing its owner leaves queued reads eligible: c.ts read starts after b.ts threw. Explicit cancel passes. No FIFO deadlock/starvation.
- Medium index.ts:1309 — unkeyed program writes still count as typing: conductor's automatic `claude --version` write (conductorManager.ts:137) takes the keystroke path and activates give-way.
- Medium TerminalPane.tsx:1265 — a leased pane whose addon fires context loss while visible, then a healthy probe: addon disposed, budget still marks lease held, pane unsubscribed -> stays on DOM forever.
- Fixed/passing: worker deadline, lost-context check, stale reply, broadcast; Payments poll; canary 10% cap. 148 focused tests pass.

## Round 3 (Codex, job d07a14d72cfc13ab-651039e788a1, c927465c) — HOLD
- High WorldView.tsx:581 — page ignores run ids: relayout B at 40% overwritten by overlapping compile A's 12%. Probe /tmp/fl3/tests/probe/worldProgressView.test.tsx.
- High worldHost.ts:742 — percent high-water mark shared per project: compile A at 90% -> snapshot B's first event says 90% under B's id. Probe worldProgressPercent.test.ts.
- Medium worldHost.ts:1463 — clone joiner gets neither 0% nor 100% under its id. Probe cloneProgress.test.ts.
- Medium TerminalPane.tsx:1307 — loadAddon throwing during activate leaves the failed WebGL addon registered (xterm registers before activate); budget can retry without disposing. Probe webglActivation.test.tsx.
- Low index.ts:1312 — byte classification wrong both ways: Shift+F3 (CSI 1;2R) suppressed as cursor reply; focus report CSI I counts as typing. Probe typingOrigin.test.ts.
- Low App.tsx:615 — global keyboard macro uses untagged API; same macro in xterm tagged -> give-way depends on focus. Probe globalMacro.test.tsx.
- FX-2 passes; conductor/primer/intervention/MCP/phone outside typing signal. 1721 pass; 5 subprocess failures (canary/host) in runner; Playwright spawnSync EPERM there.

## Round 4 (Codex, job d07a14d72cfc13ab-f45c09a928cf, 9494de1a) — HOLD
R3 probes pass (foreign tagged progress rejected, separate snapshot at 0%, clone fan-out 0/100, addon disposed on throw, Shift+F3/focus at IPC, global macro). In-pane macro, paste, drop, voice and static write inventory verified. 6 focused suites 273/273 x3. Probes /tmp/fl4/tests/probe/.
- High WorldView.tsx:627-646, worldClient.ts:573-575 — any project update clears the active run's progress; a provisional-map push resets the bar mid-read; another compile's project-wide error replaces the active run's provisional map. worldProgressView.test.tsx:138.
- High worldHost.ts:689-697/1211-1213 — prescans keyed by folder; an overlapping compile takes another run's prescan, next event falls 40% -> 1%. worldProgressPercent.test.ts:188.
- Medium worldHost.ts:1136-1145/1270-1274 — cancel after snapshot, before compile dispatch, leaves the tagged lane + provisional map; reopen shows "Still reading" until TTL sweep. worldSnapshotAbandon.test.ts:107.
- Medium TerminalPane.tsx:1347-1355 — real xterm WebGL addon can throw after attaching two canvases and before registering their cleanup; both canvases survive dispose. webglPartialConstruction.test.ts:5.
- Medium inputOrigin.ts:58-70 — the IME window tags every onData across several timer turns; CPR/DA replies queued before compositionend count as typing. imeProgramReply.test.ts:5.
- Low WorldView.tsx:615-625 — page accepts untagged progress while its own tagged request is pending; WorldViewSources.test.tsx:1017-1019 expects it.

## Round 6 (Codex, job d07a14d72cfc13ab-207d2ad1f180, 61a0d9c4) — LAND AFTER FIXES
FR5-2 is fixed. Read-only probes confirmed that, at head, a standalone 229 multi-character insert, a backspace and an equal-length replacement of selected text all count as typing (they failed on R5). By inspection, the reopen and project-switch tests fail on R5. The full suite was not run.
- MED WorldView.tsx:587. The reopened pane's own failure clears a first map it adopted from another run. Probe: run A publishes its first map, then run B fails during snapshot while A is still active. B's failure clears A's map, through both the update handler and the compile response.
- MED WorldView.tsx:688. A delayed foreign fetch can overwrite a finished world while another local ask is still pending. Probe:
  1. Delay the fetch for A's provisional update.
  2. Start a second local compile.
  3. Resolve the initial compile with a full world.
  4. Release A's fetch. The provisional map replaces the full world.

  FR4-1 still holds (foreign progress is rejected), and the FR4-2 host cleanup is unchanged.
- MED inputOrigin.ts:118. The IME match compares bytes only, so a program report can use up a pending match. Probe: after a 229 key, set the textarea delta to `\x1b[1;1R` and deliver a CPR before the timer, and the CPR is tagged as typing. The same holds for DA, focus or mouse reports with matching bytes. The CPR test uses a different payload from the delta.
- MED inputOrigin.ts:101. Two cases where real timer input is still missed:
  - A 229 key appends `9`, then an ordinary key arrives before the timer and clears the match, so the `9` xterm sends is not counted.
  - Android-style: a `漢字` commit ends, then a 229 key appends `2` before xterm's finalizer runs. xterm can send `漢字2`, which matches neither `漢字` nor `2`.

## Codex R7 review (david-linux, 61a0d9c4..a07a73f2): LAND AFTER FIXES
- HIGH WorldView.tsx:713: stuck "Loading". Run B owns the borrowed map and fails while the pane waits on its own run A; B's failure starts an adopt worldGet; A fails before it returns, so :590 suppresses A's error and turns mapping off; B's fetch returns null, passes :701 (B still owns), and clears the document without an error. Recheck "still waiting" when the fetch resolves.
- HIGH WorldView.tsx:590: keeping B's map hides A's failure and the in-pane retry until B finishes (and only if B fails). Show A's error and retry alongside B's map. The test change at WorldView.test.tsx:3752 masks this by injecting B's failure before looking for "Try again".
- MED :711: after A settles, an unrelated run C's failure whose follow-up worldGet errors turns into null at :702 and clears B's map; `takenMapGone` expects an unrelated run to clear on a null read, which conflicts with the owner-only rule.
- MED :574: FR6-2 guards only update-triggered fetches; a delayed opening worldGet can install a first map over a full world.
- MED :565: an attach reply can register a run that already finished (its done arrived before worldAttach resolved), leaving a waiter that never settles and filters later progress.
- LOW WorldView.test.tsx:3828: all three ownAnswer cases pass at 61a0d9c4; they don't pin the new bookkeeping.
- The 22532326 clause removal is equivalent.

## Codex R8 review (a07a73f2..3f21bd05): LAND AFTER FIXES
- HIGH WorldView.tsx:751: a late provisional worldGet response resurrects a failed run's map and erases its retry. Run 2 pushes a first map (its worldGet captures it), run 2 fails, the failure fetch returns null first (clears map, shows Try again), then the earlier provisional response installs the dead map and clears the error. Nothing from run 2 settles it again.
- MED :594: F8-4 relies on docRef, which updates during render. A push fetch queues a full world, then the opening fetch queues a first map before React commits; both callbacks see the old ref and the first map wins. openingLate forces a commit between responses and misses this.
- MED :594: the opening fetch leaves stale ownership. Run 2's push installs a borrowed first map while opening is pending; opening installs a full world without clearing mapRunRef. Opening attaches run 3, run 3 fails, handler returns because a full world is visible, run 2 stays recorded as owner. F8-4 test checks only the displayed world.
- MED :681: F8-5 recently-finished cache can evict: 16 other attached runs report done after run 7 ends but before its delayed attach reply, run 7 falls out, the reply registers a wait that never settles and can block later world updates.
- LOW WorldView.test.tsx:94: neverBlank checks only the opening label; a settled pane with no world, no error and a stale mapping flag passes (mapping screen renders a default 0% bar), and a blank state that clears before the next assertion is missed.
- Present and fine: F8-1 failure cases, F8-2 banner and retry, F8-3 non-owner guard, N1, N2, header limits; ownAnswer labelled a regression pin.

## Codex R9 review (3f21bd05..eb08a2fc, 2026-11-30): LAND AFTER FIXES
- HIGH F9-1 WorldView.tsx:620: the opening fetch can roll appliedSeqRef back. Opening fetch 1 (full world) stalls; push fetch 2 starts; failure fetch 3 clears the first map and shows Try again; then fetch 1 installs its world, clears the error and sets the watermark back to 1, after which fetch 2's full reply can overwrite too. Keep the watermark monotonic; reject stale opening replies after a terminal failure; scope any F9-3 exception to the live-map case. openingWorldClears currently REQUIRES the stale reply to erase the failure.
- HIGH F9-1 WorldView.tsx:610: the opening fetch has no run identity. Opening worldGet captures run 2's first map; run 2 fails; its failure read starts; the opening reply lands before that read applies, and installs the dead map although the pane recorded run 2's end. openingDeadMap resolves the failure read first and misses this. Provisional reads must return the owning run, validated before install (worldGet reads the project's current map, and the host can move it to another run: worldHost.ts:747).
- MED F9-2 :665: a REJECTED opening fetch bypasses the opening guard; its catch sets an error (a banner over a full world installed meanwhile by a watcher). Route opening rejections through the same guard.
- MED F9-1 :497: Ask's whenComplete (third worldGet site) checks only mount and root. Tour asks a full world over a first map; same-root retry shows a new first map; the old tour reply installs the old world and clears the new error. Capture visit generation + request seq; validate; advance the watermark. Deferred same-root retry test.
- MED F9-1 :481: a held reply (Ask busy) can undo a newer failure on setBusy(false). Carry generation + seq with the held reply; revalidate on release. Add to bannerKept.
- MED F9-4 :717: ends are kept for the whole visit (unbounded while the pane is open). Hold only what outstanding attaches/fetches need; prune once they settle.
- LOW tests :99 (and WorldViewSources.test.tsx:108): neverBlank(true) trusts the test that some run is live; accepts "Choose another folder" for Try again; some sequences (failureNewest) skip intermediate checks.
- F9-3 covered.
