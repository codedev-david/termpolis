# WP2 re-review of fix rounds 2 and 3 (bebbf809..cdc22651)

Branch t7/wp2, HEAD cdc22651, worktree `repos/termpolis-wp2`. Five commits: d435b147 (deselect ends the tour), 0fa8002f (slab polygonOffset), 21890706 (line close-up search order), 1a738742 (2D map while the context is lost), cdc22651 (drawing-buffer cap). I read the diff, the touched code around it, the new tests and the e2e specs that cover these paths. I ran only the world suites (see Verification). I edited nothing in the worktree.

## Verdict: NEEDS FIXES

| Severity | Count |
|---|---|
| Critical | 0 |
| Important | 2 |
| Minor | 5 |
| Nit | 2 |
| For David (not to fix) | 2 |

## Findings

### Important

- **I1. A stale `why.blocked` cuts a look short at its first try** (`threeRenderer.ts:1629` and `:1640`). `endsHidden` returns early, with `hidden > 0`, when an end has no probe point in the free area, and that path never writes `why.blocked`. The flag keeps the previous call's value. The previous call is usually the try that broke out of the last direction (`blocked = true`). So when a new direction's nearest try leaves an end outside the free area, the loop breaks at `:1750` after one try and never steps back. Stepping back is exactly what brings an end into the free area. Whole directions of the wide search are skipped with no rays spent. Fix: set `if (why) why.blocked = false` at the top of `endsHidden`. Add a test where direction 1 is blocked and direction 2 only frames both ends after one back-off.
- **I2. The release-blocker fix is not proven on the world that fails.** The fix commits are on no remote branch (`git branch -r --contains cdc22651` is empty), so world-visual test 3 (`termpolis/neon: server, an end of "calls 1 web address", is not in view`, Linux shard 6 and macOS) has not run on them. The root cause given is that the budget was spent stepping back along turn 0. That is plausible, and it fits ci-triage row 5 (every ray at `server` hits the line's tube or a neighbour, and the e2e shot is a fallback view with one end that can't be clicked). But it was reproduced only in a jsdom stand-in (`pickFocus.test.ts:511`, towers ringed round `p`), not on this repository's world. Even with I1 fixed (see M1), the new order does not guarantee that a view is found. Don't close the blocker until world-visual test 3 passes on Linux shard 6 and on macOS at the fixed HEAD.

### Minor

- **M1. Lift-outer, turn-inner does not guarantee a view within the budget, and it trades one blind spot for another.**
  - Cost per try: a blocked try costs (floors + 4) rays for the hidden end, plus about 1 for the end that shows. That is about 17 rays for a 12-floor end and about 45 for a 40-floor end.
  - Why the budget runs out: with break-on-blocked, every direction costs at least one try. There are 30 directions (5 lifts × 6 turns).
  - Reach: 150 rays reach about 9 directions (all of lift 0.45, then half of lift 0.7), and only about 3 for a 40-floor end.
  - What is lost: turned views at lifts 1, 2 and 4 are never tried. The near search covers those lifts only straight across, at up to 1.9× the fit distance. The old order did reach them, on turn 0.
  - Break-on-blocked: it is right for an occluder near the end, but it also drops views where stepping back clears an occluder at mid-distance. `blocked` cannot tell the two apart.
  - When no view is found and one end shows, the user gets the same close-up the e2e rejects: one end beside the card that no click can pick (`:1754`). When no end shows, they get the overhead view.
  - Suggestion: make the wide search's probes cheap, for example the top floor plus the roof corners instead of every floor (about 5 rays a try), so the budget covers every direction. Or give each direction an equal share of the budget. Add a test where an end is visible only from a turned high lift.
- **M2. A loss during a tour or an Ask answer keeps playing in the hidden viewer.**
  - What the code does: `onContextLost` (`createWorldViewer.ts:279`) emits only `'lost'`. WorldView's `'lost'` branch (`WorldView.tsx:523`) sets `glPaused` and nothing else.
  - What the user sees over the 2D map: a tour keeps putting its captions on screen every TOUR_STEP_MS, with instant flights (the rig lands at once while the context is lost). An Ask answer that is being revealed, or still in flight, does the same: `useWorldAsk.ts:167` captured `v`, and `reveal(v, …)` keeps applying `openCard` and `highlight` to the hidden viewer, which renders the card.
  - On restore: a card opened from the 2D map (`fallbackIdRef`) stays up while the 3D map has no matching selection or focus.
  - Fix: `onMap2d` (`:611-617`) already clears the card and refs when it switches. Make the glPaused transitions do the same, and call `viewer.cancelActions()` on `'lost'`.
- **M3. A resize can briefly allocate a buffer over the cap** (`threeRenderer.ts`, the resize hunk). `renderer.setPixelRatio(ratio)` runs `setSize(oldW, oldH)` at the new ratio before `setSize(width, height)` runs. Example: a capped 5120×1440 view at r = 1.6 shrinks to 800×600 at r = 2, which allocates 10240×2880 for a moment (RGBA plus depth is about 230 MB), which is the case the cap exists to avoid. The old code never called setPixelRatio on resize, so this is new. Fix:
  - when the ratio drops, call setPixelRatio first, then setSize;
  - when it rises, call setSize first, then setPixelRatio.

  That keeps every intermediate size within the cap and also avoids one of the two reallocations each resize makes now.
- **M4. The cap's comment and commit message over-claim** (`threeRenderer.ts`, the `bufferCap` doc: "A bigger buffer … draws nothing, a white map"; commit cdc22651: "a 4K or wider display no longer draws a white map").
  - What actually happens over the limit: the browser clamps a drawing buffer that is too big, and three's viewport then over-runs it, so the picture is cropped or scaled wrongly, not white.
  - ci-triage row 6 found the CI white map was environmental, not caused by the cap.
  - A 4K screen at 2× (CSS 1920×1080, buffer 3840×2160) is far under every real limit, so the cap does nothing there. The test's 3840×2160 CSS view at DPR 2 is an 8K-class buffer.

  The cap is still worth keeping. Fix the comment so nobody later reads it as the white-map fix.
- **M5. The cap is read once and not again after `webglcontextrestored`.** A context restored after a GPU reset can come back on a different adapter (for example a software fallback with smaller limits). Read `bufferCap` again in `onContextRestored` and apply `pixelRatio()` again.

### Nit

- **N1.** MAX_TEXTURE_SIZE is not part of the cap. The composer's render targets are textures sized width × ratio. That limit is normally at least MAX_RENDERBUFFER_SIZE, but adding it to the `Math.min` costs nothing.
- **N2.** While the context is lost, the toolbar's 2D switch reads off (`aria-checked=false`) while the 2D map shows. Turning it on or off changes nothing visible until the restore.

### For David (raised, not to fix: wording and policy are his call)

- **D1. GRAPHICS_LOST can stay up for good.** If the context never returns, "The 3D map paused: the graphics stopped. It comes back when they do." stays over a working 2D map for the rest of the session. It has no dismiss button, and the promise in it may never come true.
  - Against spec R03 ("pause, then restore or fall back to 2D, with a notice"): the behaviour meets it, because the 2D map shows with a notice. Only the wording promises a return.
  - A context that never returns is realistic. After a GPU reset Chromium can block 3D APIs for the page and never send `webglcontextrestored`. Electron has `app.disableDomainBlockingFor3DAPIs()` for that case, and Termpolis doesn't call it (src/main, outside this diff).
  - Options:
    - keep it as it is;
    - switch to GRAPHICS_FLAT after N seconds with no restore;
    - make the notice dismissible.
- **D2. A second loss sends the map to 2D for the rest of the session.** That holds even when the first loss was restored hours earlier: the `losses` counter never resets, so two sleep and wake cycles are enough. This is the round-1 policy and these commits don't change it. Raised only so the trade-off is a conscious one.

## Checks against the brief

**1. Line close-up search order**
- The root cause is plausible but not proven on the real world (I2).
- It is no guarantee (M1), and it has a real bug (I1).
- When no view exists: the user gets a close-up with one end that can't be clicked, or the overhead view (M1).
- Budget:
  - The 150-ray budget overshoots by at most one `endsHidden` call. This is old behaviour.
  - Tries whose ends fall outside the free area cost no rays.
  - The non-ray work per try (`insideAny`, `clearOf`, `inSight`, all O(nodes)) is not bounded by the budget. See Out of scope.
- Break-on-blocked reduces the worst case. It never raises it.

**2. webglcontextlost and restored**

The good:
- The 2D map shows on a loss and 3D comes back on a restore.
- The viewer is not recreated: its effect depends only on `[webgl]`.
- The listeners are added once and removed in dispose.
- No stale loop: `wake()` returns while paused or lost, and the restore redraws `lastModel` before `glPaused` goes false.
- No leaked GPU resources: three's own restore handler creates its state again first, so the old handles died with the context, and `draw()` disposes the JS-side meshes.
- The export uses `flat`, so it skips the canvas picture during a loss.
- The e2e test (`world-scenarios.spec.ts:455`) covers loss, restore and a second loss.

The problems:
- A loss during a tour or an Ask answer: M2.
- Repeated losses: D2.
- A notice that never clears: D1.
- M3 from round 1 (the notice slot overwrites other notices) still applies: a notice that replaces GRAPHICS_LOST is not cleared on a restore. This is correct, but the loss notice is then gone.

**3. Canvas cap**
- `bufferRatio` is correct.
- NaN, 0 or missing limits apply no cap.
- The composer gets the same ratio when it is created and on every resize.
- Picking (`getBoundingClientRect` + NDC), `screenPoint` and labels all work in CSS pixels, so a buffer capped below CSS×DPR does not move picks or labels.
- A 4K screen at 2× never hits the cap (M4).
- Problems:
  - the transient oversize (M3);
  - the cap is not read again after a restore (M5);
  - MAX_TEXTURE_SIZE is not included (N1);
  - a DPR-only change is not handled (out of scope).

**Round-2 items**
- **deselect ends the tour.** It is correct:
  - `tourCard` and `tourLit` are cleared before `endTour`, so deselect itself takes down the card and focus once;
  - the tour step clears the selection directly, not through `deselect`, so a tour never ends itself;
  - `sleep`/`wakeDwells` belong to the tour alone, so an empty click with no tour wakes nothing else.
- **Slab polygonOffset.** It is correct and goes on the fill only. The outline and seam LineSegments keep their true depth and win the depth test against the faces they lie on. A polygon offset moves faces only, so the lines cannot z-fight with them.

**Do the new tests fail without their fixes?** Judged by reading them:

| Test | Fails on the old code? |
|---|---|
| Reset during a tour, empty click during a tour (`createWorldViewer.test.ts`) | Yes: caption `two` comes back |
| WorldView lost and restored | Yes: no fallback on `'lost'` |
| pickFocus gap ring | Yes: the old turn-outer order spends 150 rays on turn 0 |
| `input.test.ts` resize cap | Yes: the old code never called composer.setPixelRatio or capped the ratio |
| Slab polygonOffset | Yes |

Two tests pass on the old code too, and that is fine:
- The "no limits" test is a coverage guard.
- The themesLod LineSegments loop is not vacuous: the slab lines are direct children of `world` (`threeRenderer.ts:1382-1384`). It is a guard, and it passes on the old code as well.

**Other checks**
- **Timing.** The new unit tests use fake timers only. No new e2e assertions are in the diff.
- **ES2020.** None of the added lines use `.at(`, `findLast`, `replaceAll`, logical assignment, `Object.hasOwn`, `structuredClone` or `toSorted`. The labelled `break wide` is ES3.

## Why the wide coverage run collects fewer files than it should

I found no "37" in `wp2-report.md`. The report's own wide run, which passes `--coverage.include` for the three globs, gives 53 test files and covers all 54 sources at 100%. My re-run gives the same.

The gap is in the config. The default include in `vitest.config.ts` lists `src/renderer/src/components/**/*.tsx` (tsx only). So these 9 `.ts` files under `components/World/` are never collected in a default `test:coverage` run:
- buildAgent
- exportFormat
- index
- useOpenWorld
- useWorldAsk
- worldAgentModel
- worldNotes
- worldOpen
- worldTargets

I checked this with the same world tests and the config's own include. The report lists 22 files under `components/World/`, all `.tsx`, and 0 `.ts`.

They escape both the 100% `components/World/**` gate and the global gate. Any run that relies on the config's include and counts world files comes up short by those nine, and nothing warns about it. They are at 100% today, but only because the scoped run happens to include them. The fix is to add `src/renderer/src/components/**/*.ts` (or `components/World/**/*.ts`) to `coverage.include`. That is a config change outside this diff (see Out of scope).

The report's command also names `tests/components/world`, which does not exist. Vitest treats it as a filter that matches nothing, so it is harmless, but the command does not mean what it looks like.

## Out of scope (code these commits don't touch)

- `vitest.config.ts` coverage include leaves out `src/renderer/src/components/**/*.ts`, so the 9 World `.ts` files sit outside every gate (above).
- A DPR-only change, such as moving the window to another monitor, does not resize the buffer: ResizeObserver doesn't fire on it, and `pixelRatio()` is read only on resize. This is old behaviour.
- Non-ray work in the line search is unbounded:
  - `insideAny`, `clearOf` and `inSight` are O(nodes) per try;
  - the wide search makes up to 30 directions × about 15 back-offs;
  - the near search spends rays without limit;
  - all of it runs synchronously on a click.

  On a dense world this can be a long frame. It is old behaviour, and break-on-blocked lowers it.
- The ray budget is checked after each `endsHidden` call, so it overshoots by up to one call's probes.
- Chromium can block 3D APIs after a GPU reset, and `app.disableDomainBlockingFor3DAPIs()` is not called in src/main (relevant to D1).
- `losses` never resets (D2), and the notice slot overwrites (round-1 M3).

## Verification run

In `repos/termpolis-wp2`, after `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER` and with Git's cmd folder first on PATH, with coverage written to the scratchpad:

- `npx vitest run tests/renderer/world tests/renderer/worldExport --coverage --coverage.include=<world, components/World, world-export globs>`:
  - `Test Files 53 passed (53)`, `Tests 1191 passed (1191)`.
  - Statements 6766/6766, branches 3795/3795, functions 1324/1324 and lines 5257/5257, all 100%.
  - Every one of the 54 world sources is at 100%. threeRenderer.ts has 918/918 branches, viewMath.ts 245/245, WorldView.tsx 451/451 and createWorldViewer.ts 473/473.
- The same tests with the config's own include: the same pass, and 22 files collected under components/World, all `.tsx`.
- Not run: the full suite (per the brief), and the e2e specs. world-visual test 3 needs CI or a Linux box, which is I2.
