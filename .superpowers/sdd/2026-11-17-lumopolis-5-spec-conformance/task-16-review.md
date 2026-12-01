# Task 16 review (ab484cc5..76eb694e)

### Spec Compliance

- ✅ Spec compliant. Every file the brief lists has its hunk, and the binding rulings are met.
  - **P9.**
    - The `createWorldViewer.ts` exclusion is gone (vitest.config.ts:123-126).
    - The c8-ignore pair in worldClient.ts is gone, and the transport is tested against a stand-in `utilityProcess` (tests/electron/worldHostTransport.test.ts).
    - `threeRenderer.ts` stays excluded.
    - `tests/electron/main-thread-allowlist.json` is not in the diff.
    - Check run: scoped coverage over createWorldViewer.ts, worldClient.ts and worldRuns.ts, with 5 test files and 150 passing, gave 100 / 100 / 100 / 100 (883 statements, 586 branches, 177 functions, 699 lines).
  - **P1 revised.**
    - `DEFAULT_WORLD_SETTINGS.worldCiResults` is `true`, and `parse` uses `!== false` (worldSettings.ts).
    - The UI does the same (LumopolisSettings.tsx `useState(true)`, `!== false`). The copy says it "runs the gh command", "On by default" and "never runs gh".
    - `ciRuns` checks `ciAllowed()`, then `ghOnPath()`, before any exec (worldRuns.ts `ciRuns`).
    - The test "never starts gh or git unless the setting is on" asserts `exec` and `ghOnPath` are never called. The no-gh-on-PATH case and the no-GitHub-remote case are each tested (tests/electron/worldRuns.test.ts).
    - The old "off by default" comments and tests are updated. A repo-wide grep finds no stale CI-off wording in the docs, README or PRIVACY.md.
  - **Brief tests.**
    - worldFacts.test.ts has the 4 tests (#21, #129, #132, #12).
    - world-visual.spec.ts has the 10 tests in a new serial describe, on the small app plus a verified store and an external, in neon at high quality.
  - **Spec amendments checked against the code:**
    - **§3 Gemini.** It matches the `lumopolis-gemini-note` in LumopolisSettings.tsx:95-96.
    - **§5.2.** `twoWay: boolean` matches types.ts:24. `layers: { plan; live? }` (types.ts:54) has no `built` key. `BuildStatus = 'verified'|'built'|'gap'|'proposed'` matches types.ts:11. `reconcile` is on the proposal (types.ts:39).
    - **§5.6 reading pace.** It matches useWorldAsk.ts:7-8 and :105-116, including the reduced-motion "all at once".
    - **§10 CI on by default** and **§10 only threeRenderer excluded** both match the code.
  - **e2e ordering.** world-engine.spec.ts still ends with "logs no console errors" (line 208). world-visual.spec.ts has no console-error test, so the new describe at the end breaks no ordering.
- ⚠️ Cannot verify from the diff: **"verified buildings carry a rotating ring" has never been seen to pass.**
  - It skips locally (Node 20.16 has no `fs.promises.glob`; confirmed at worldHost.ts:215-216).
  - The skip is keyed on Node < 22, not on the report being absent. It cannot pass silently: with no verified building, `seals` is empty, so `ringAngle` stays 0 and the assertion fails (threeRenderer.ts:815-822, :2171).
  - CI runs the whole e2e directory, blocking, on Linux and Windows with 4 shards each (test.yml e2e-full and the Windows e2e job), on Electron 43.7.9 (Node 22 or later), so it will run there.
  - **The controller must confirm in the Tests run for 76eb694e that this test ran and passed, not skipped, on both platforms.** The fixture's relative `name: 'src/store/db.test.ts'` in vitest-report.json, and how it maps to the store building, is exercised nowhere else.

### Q/E ruling

**The code is right: Q flies down and E flies up. The brief's "up after Q" is wrong.**
- Spec §5.5 says only "WASD/QE flight". It also says "The interactions match the v2 prototype".
- The approved prototype (`.superpowers/brainstorm/2400-1794800636/content/world-relationships.html:687`) has `if (keys['e']) mv.y += 1; if (keys['q']) mv.y -= 1;`.
- threeRenderer.ts:2141-2142 matches the prototype, and the e2e test asserts Q down and E up. No swap is needed.

### Label every line

The labels now step aside instead of being dropped (threeRenderer.ts layLabels, `nudge: true`). This is in line with the spec.
- The prototype's "Label every line" shows every line's label (world-relationships.html:709, `labelAll || e.focus` → `display: block`).
- Dropping overlapping labels was the bigger departure from it. See Minor 3 for the remaining gap.

### Strengths

- `motionState()` reads every new field from objects already drawn:
  - the `radialSegments` of the platform geometry;
  - the lamps counted as they are created;
  - the floor captions' DOM text sorted by each floor's `baseY`;
  - the `n.orb` nodes;
  - the top floor's `position.y - baseY`;
  - `e.label.visible` as set by label placement.
  
  So the e2e tests check what is drawn, not what the doc says, and none is tautological. `floorOrder` in particular checks that drawn heights follow the doc's floor order.
- The e2e tests are real interaction tests:
  - The double-click works round the card stealing the second click.
  - The W test first orbits until the camera looks along -z, rather than assuming a heading.
  - The flight-easing test compares rates per unit of time, so uneven frames do not make it flaky.
  - `bareSpot()` makes drags start on empty canvas.
- `cameraRig.flight()` is small, pure and fully tested, including clamping at both ends and the zeros after landing (cameraRig.test.ts).
- `commandOnPath` handles the PATH lookup correctly:
  - It skips empty, relative and quoted-empty entries.
  - It restricts Windows to `.exe` and `.com`, which is correct for `shell: false`, so it ignores PATHEXT and `.cmd` shims on purpose. The tests cover each of these.
  - It never uses the current directory.
- The GitHub-remote regex `(^|[@/])github\.com[:/]` rejects `notgithub.com` and `github.com.evil` look-alikes. The tests cover https, ssh:// and scp forms, mixed case and a non-first remote line.

### Issues

#### Critical (Must Fix)

None.

#### Important (Should Fix)

1. **The `gh` guard checks one file but may start another**, so a project can plant its own `gh`. This is in worldRuns.ts `commandOnPath`/`lookUp`, index.ts `ghOnPath`, and procHost.ts:120.
   - **What's wrong:**
     - `commandOnPath` returns a boolean.
     - The spawn is then `exec('gh', …, { cwd: root })`, which is `execFile` with `shell: false`.
     - On Windows, libuv's `search_path` looks in the child's cwd (the repository root) **before** PATH, unless `NoDefaultCurrentDirectoryInExePath` is set.
     - On POSIX, `execvp` honours the empty and relative PATH entries that `commandOnPath` deliberately skips.
     - So with a real `gh` on PATH, a cloned repository that carries `gh.exe` at its root (or `./gh` under a PATH with `.`) gets that file run.
   - **Why it matters:**
     - The guard does not mean what its comment says ("found the way a process start finds it").
     - P1 now makes this path run **by default** on any project opened in Lumopolis that has a GitHub remote.
     - Bare `git` with cwd = root has the same property, and it predates this task (gitCommand.ts:66, worldRuns `git`). This task does not widen it, but `gh` is new on the default path.
   - **Fix:** have `commandOnPath` return the absolute path it found, or null. Pass that path to `exec` instead of `'gh'`, and add a test that the exec'd binary is the PATH hit. Consider the same for `git` as a separate follow-up.

#### Minor (Nice to Have)

1. **world-visual test 3 can click at a different distance from the one it aimed at** (e2e/world-visual.spec.ts, the `further` loop at ~703-712).
   - When all four tries fail, the loop leaves `further` at 16 while the camera stands at 12.
   - The final `steady = await jitterAim(connected)` exists to surface the error. If it happens to succeed, the jitter clicks run `toBuildingsTier(16)`, a different distance from the aim.
   - Fix: keep `further` at the last value tried, or throw after the loop.
   - Otherwise the change does not hide a regression. The test checks that a click a few pixels off the aim opens the same card from one fixed distance, and it still does. It no longer pins the *first* buildings notch, as the report says.
2. **Stale or misplaced doc comments.**
   - createWorldViewer.ts: the old `/** The looping motions as they stand now; … (all 0 in 2D). */` is still stacked above the new `WorldDrawnVisual` comment.
   - threeRenderer.ts: `MotionState` was inserted between `LabelRec`'s JSDoc ("dim: the focus dimming…") and `interface LabelRec`, so that comment now documents `MotionState`.
3. **"Label every line" still drops a label when every nudge slot collides** (viewMath.ts:176-179, `if (!fit) continue`).
   - "One label per edge" therefore holds only for sparse views like the motion fixture.
   - The prototype shows all of them regardless. If the spec's "label every line" is meant literally, allLabels candidates need a last-resort placement.
4. **#132 check is narrow** (tests/shared/worldFacts.test.ts).
   - `\bfetch\(` misses `fetch (`, `window['fetch']`, `navigator.sendBeacon` and `new EventSource` written through an alias.
   - It is fine as a tripwire. Consider adding `sendBeacon`.
5. **`ghOnPath()` runs before the CI cache check** (worldRuns.ts `ciRuns`).
   - Every compile repeats up to 2 × (PATH folders) `access` calls even when the cached answer holds.
   - It is cheap and async, but it could sit after the cache hit, or be cached for the same 10 minutes.
6. **The GitHub-remote detection starts `git remote -v` rather than reading `.git/config`** (worldRuns.ts `lookUp`).
   - The brief's checklist asked about this, so the answer is recorded here.
   - Ruling P1 only requires no spawn while the setting is off, and a remote before `gh`, so this complies.
   - It runs off-thread through the proc host, after `git rev-parse HEAD` has already started git. `remote -v` reads no index or worktree, so fsmonitor and hooks do not fire.
   - Reading `.git/config` would mean handling worktrees (`gitdir:`), includes and `insteadOf`, which is a worse trade. No change is needed.
7. **Noise in the report's full-suite run.**
   - The gitignored scratch file `.superpowers/sdd/…/fix-t3-zz-repro.spec.ts` is still on disk and gets picked up by `vitest run`. Delete it, as controller housekeeping.
   - The two load-sensitive failures (accountsChooserE2eMock, mainDisconnectAgentsExit) are known flakes that pass alone.

### Other checks

- **world-engine "reduced motion freezes…".** Narrowing it to the four motion fields does not weaken it.
  - The test's title names exactly those four.
  - Before this task, `visual` *was* exactly those four fields.
  - The new fields are layout or counts (`lineLabels` changes with placement), so comparing them would test something the title does not claim.
- **No sync fs on main.** index.ts adds only `fsPromises.access` (async) for `ghOnPath`.

### Assessment

**Task quality:** Needs fixes

**Reasoning:** The drawn-result e2e tests are genuine reads of rendered objects, P9 is verified at 100%, and P1 and the spec amendments match the code. The one Important issue is that the PATH guard and the actual `gh` spawn can resolve different binaries; spawning the absolute path that the guard found fixes it. The ring test still needs a CI confirmation that it ran and passed.
