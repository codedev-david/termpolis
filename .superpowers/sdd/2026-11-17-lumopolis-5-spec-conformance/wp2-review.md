# WP2 review: Lumopolis renderer robustness

- **Branch:** t7/wp2, worktree `C:\Users\DavidEngelhart\repos\termpolis-wp2`.
- **Diff:** 9dc50530..b1ff7cb4, 6 commits, 31 files, +2104/-154.
- **Reviewed:** 2026-11-23, read-only.
- **Inputs:** wp2-review-pkg.txt, wp2-report.md, edge-matrix.md (R03–R34), codex-review-export.md (E1–E3), codex-review-ui.md (U5/U6, viewer side), codex-review-tours-voice(-verified).md (T1, T2, T4, T5, T12), global-constraints.md, parallel-common.md and the world-view design spec.

**Proof run.** I ran 10 vitest files in the wp2 worktree, with `PROMPT_COMMAND` and `TERMPOLIS_LIMIT_CHOOSER` unset and Git on PATH: createWorldViewer, createWorldViewer.tour3d, threeRenderer.demand, WorldView, worldExport/controls, cameraRig, actionQueue, themesFallback, mapPlacement and preload. All 571 tests passed. I did not run the e2e specs.

## Spec compliance

| Row | Requirement | Status | Evidence |
|---|---|---|---|
| R03 | Context lost at runtime: pause, then restore or fall back to 2D, with a notice | Met (see M2) | threeRenderer: the `webglcontextlost` handler calls preventDefault, sets `lost`, cancels the rAF, lands the rig and stops pulses and changes, then `onContextLost`. createWorldViewer: `losses` counts them; the first emits `'lost'`, the second calls `dropToFlat()`. WorldView.tsx:131-133 and :515-518 show the notices. e2e world-scenarios covers the loss. |
| R04 | Context restored: the scene rebuilds | Met | The restore handler redraws `lastModel`, wakes the loop and emits `'restored'`. The WorldView notice clears only if it is GRAPHICS_LOST. The e2e test sees frames rise and buildings > 0. |
| R05 | 2D fallback with a design overlay | Met | fallback2d `withPlan()`: planned parts are dashed and removals faded. createWorldViewer passes `{planned, proposal, reveal}`. WorldView renderFallback passes `{planned: layers.planned, proposal}`. Tests: themesFallback and WorldView "the 2D map shows the plan". |
| R10 | Keyboard only: Tab to parts, Enter opens a card, arrows move | Partly met (M4) | Tab, Enter/Space and Esc work on the 2D map: createWorldViewer.ts:610-614 `onKeyDown`/`selectItem`, and WorldView `onFallbackKey`. The e2e walk covers them. Arrows do not move between 2D items, and the items are `<li tabindex="0">` with no button role (fallback2d.ts:13). The 3D canvas points the user to the 2D map (CANVAS_DESCRIPTION). |
| R11 | Screen reader: the canvas has a text alternative and cards are announced | Met | The canvas has `role="img"`, `aria-label="Map of <title>"` and `aria-description` (createWorldViewer.ts:503-506). `setTitle` keeps the label current. WorldCard's details region has `aria-live="polite"`. |
| R13 | Reduced motion switched on while open is followed at once | Met | A matchMedia `change` listener, removed in dispose, calls `r3.setReducedMotion`, which lands the flight and stops pulses, changes and autoRotate. The actionQueue reads `reducedMotion()` before each step. cameraRig reads `deps.reduced` on every `fly` (cameraRig.ts:131) through a getter that includes `paused` and `lost`. e2e via `emulateMedia`. |
| R27 | HTML in 2D names is shown as text | Met | `esc` is used for the new plan parts and the title (fallback2d.ts:94). themesFallback has an R27 test. |
| R34 | WebGL appearing after mount is re-detected | Met | WorldView.tsx:146-155 rechecks on focus and visibilitychange, only while WebGL is missing. The viewer effect cleanup resets `loadedRef`, so the new viewer loads the world. |
| E1 | WebGL lost after start leaves the exported page blank | Met | controls.ts: `v.on('graphics')` calls `showFlat` on a loss and hides the 3D switch unless the state is `'restored'`. Two controls tests cover it. |
| E2 | The 2D map drops the selected proposal | Met | Shared `layers` and `setPlan` state; the 2D map is drawn from the same planned layer and proposal. The plan controls now show without WebGL. |
| E3 | Large ungrouped worlds make startup quadratic | Met | mapPlacement builds its sums Map in one pass, fallback2d builds `byDistrict` in one pass, and drawMap is lazy. The 50,000-district tests cover all three. |
| U5 (viewer) | cancel stops the active flight and settles its promise | Met | `cancelActions` = queue.cancel + endTour + stopPulses + stopFlight (createWorldViewer.ts:798-803). `stopFlight` calls `rig.stop()`, which resolves `done`. Tested ("cancelActions ends the active flight…"). |
| U6 (viewer) | Hiding the 3D viewer settles a pending flight | Met | `setPaused(true)` cancels the rAF, calls `rig.land()` and stops pulses. A flight asked for while paused or lost is instant (the getter). Tested in threeRenderer.demand "nothing waits on a frame…". |
| T1 | District tour steps can't be framed | Met | `shownIds()` (createWorldViewer.ts:678-688) turns a district into its buildings. An empty step is skipped (:734-735). Tested in tour3d with the real renderer. |
| T2 | The tour leaves its caption and highlight, a reload leaves a stale caption, and the flight survives a load | Met, with a regression (I1) | `endTour()` (:690-699) runs from cancel, load, play, a new tour and the tour's own finish. |
| T4 (engine) | Esc or close stops an answer tour | Met (engine side) | cancelActions now ends the tour and its flight. The host-side Esc capture belongs to the UI agent. |
| T5 | Reduced motion removes the reading time; the caption has no live region | Met | `sleep(TOUR_STEP_MS)` runs whatever the motion setting (:743-744), and the card is aria-live. |
| T12 | The dwell timer survives dispose | Met | The `dwells` set and `wakeDwells()` clear the timers in endTour, which runs from dispose. Tested ("dispose during a dwell…"). |
| Idle redraw | An idle map draws no frames | Met | threeRenderer: `wake()` and `idleLeft = SETTLE_FRAMES`, every setter wakes, and the fog snaps once settled. threeRenderer.demand has 11 tests. The e2e saw 0 frames idle under reduced motion and 91 with motion. |
| world-responsive:850 | The settle flake | Met (not proven on CI) | `drawnCounts()` calls `tickChanges()` on the wall clock. The `settled()` poll now uses `compileMs`. Unit test "counts the changes as of now". |

| Constraint | Status |
|---|---|
| ES2020 | Met. No `.at(`, `findLast`, `replaceAll`, `Segmenter`, `Object.hasOwn` or logical assignment in the added src lines. |
| 100% coverage | Claimed: 100/100/100/100 over world, components/World and world-export (report line 118). Not re-measured; the targeted suites pass. |
| Main stays async | Met. `sendShown` is a non-blocking `webContents.send`. |
| No new MCP tools | Met. No MCP files in the diff. |
| Reduced motion honoured | Met. |
| A lost context never leaves a blank or frozen pane | Met. The notice shows on the first loss and the 2D map after the second, but a first loss that never restores stays paused (M2). |

## Findings

### Critical

None.

### Important

**I1. A tour that ends clears a card the user opened during it, and leaves the selection out of step.**
- **Where:** createWorldViewer.ts:690-699 (`endTour` calls `renderCard(null)` and `setFocus(null)` whenever `tourActive`), :746 (the tour's own `endTour()` at its finish), and `select()` at :389-401, which neither ends the tour nor clears `tourActive`.
- **Trigger:** while a tour plays, after its last caption has appeared, any of these opens a card:
  - a click on a building (`onClick` :525-537);
  - a double-click;
  - a tree or chip choice (`WorldView.openPart` and `openTech`, :631-645, both through `viewer.apply`);
  - an Ask answer's `openCard` + `highlight` (WorldAsk.tsx:179-180).
  `apply` does not call `endTour`; only `play` does (:906-907).
- **Effect:** up to 1.4 s later (the last step's dwell), the tour's finish calls `renderCard(null)` and `setFocus(null)`.
  - The user's card or the answer's card vanishes, and the answer's highlight is wiped.
  - `selection` still holds the part: `getSelection()` returns it, `r3.setSelected(id)` keeps its outline, and no `select(null)` event is sent, so the host and viewer disagree.
  - Before WP2 the last caption simply stayed, and a card opened during the last dwell stayed too. This is the caller-breaking side of report item 9 (concern 9).
  - No unit test covers a selection made during a tour.
- **Fix:** do either or both of these. Add a test where you click or `apply({type:'openCard'})` during the last dwell and check that the card and selection survive the tour's end.
  - (a) In `select()` (or in `apply` for `openCard` and `highlight` coming from outside the tour), end the tour first. Bump `tourToken` and clear `tourActive` without the clear, so a user choice stops the tour, as Esc does.
  - (b) In `endTour`, clear the card and focus only while `selection === null`, so only the tour's own caption is cleared.

### Minor

**M1. Unpausing depends on Electron emitting `restore`.**
- **Where:** src/main/index.ts:944-952 sends `window:shown` on minimize, restore, hide and show. WorldView.tsx:157-158 and :534 drive `setPaused(... || !shown)`.
- **Trigger:** a window manager that emits `minimize` but not `restore` (some Linux and Wayland setups).
- **Effect:** `shown` stays false and the 3D map stays paused, frozen on its last frame, until the pane is reopened.
- **Fix:** also send on `focus` (cheap and idempotent), or let the renderer unpause on its own `focus` or `visibilitychange`.

**M2. A first loss that never restores stays paused for good.**
- **Where:** the `losses` logic in createWorldViewer, and GRAPHICS_LOST ("It comes back when they do.").
- **Trigger:** the GPU process never hands the context back.
- **Effect:** the pane is paused under a notice indefinitely. This matches the controller's ruling (wait out the first loss).
- **Fix (optional):** drop to the 2D map after a timeout (for example 10 s) with no restore.

**M3. The GRAPHICS_LOST notice overwrites any notice already showing.**
- **Where:** WorldView.tsx:516.
- **Trigger:** a loss while an error or other notice shows.
- **Effect:** that notice is lost, and it is not shown again after the restore (`'restored'` clears to null).
- **Fix:** keep the earlier notice and restore it, or show the graphics notice in its own slot.

**M4. R10 is only partly met.**
- **Where:** fallback2d.ts:13.
- **Trigger:** keyboard or screen-reader use of the 2D map.
- **Effect:** the 2D items are `<li tabindex="0">` with no `role="button"`, so screen readers do not announce them as activatable. The arrow-key movement that R10 asks for is absent.
- **Fix:** add `role="button"` to the list items (or the matrix row's exact pattern). Add arrow navigation, or record a ruling that Tab alone suffices.

**M5. The e2e specs now race the tour's finish.**
- **Where:**
  - world-platform.spec.ts:390-395 clicks `world-card-close` about 1.5 s plus a screenshot after the first caption;
  - world-view.spec.ts test 5 runs `isVisible()` and then clicks close.
- **Trigger:** the tour ends between the check and the click.
- **Effect:** the click waits for a card that has gone and the test times out. Generated tours have at least 2 steps (compile.ts:440), and each step is a 1.5 s flight plus a 1.4 s dwell, so the margin is about 4 s. It is low risk, but it is new.
- **Fix:** close the card only if it is still there (`click({ trial })`, or `.catch`), or assert that the card clears on its own.

## Test quality

- **Strong:**
  - The new tests check behaviour rather than wiring.
  - threeRenderer.demand checks the rAF requests and the frame counts across idle, hover, keys, resize, fog, pause, loss and reduced-motion transitions.
  - createWorldViewer.tour3d runs the district tour over the real renderer harness and checks camera movement and lit-versus-dimmed materials, which would fail without `shownIds`.
  - The cancel and dispose tests check that the dwell timers are cleared and that promises settle.
  - The mapPlacement 50,000-district test bounds the work.
- **Gaps:**
  - Nothing tests a user or host selection made during a tour, which is I1.
  - The e2e restore test checks the frame count and `buildings > 0`, not that pixels are drawn after the restore. A scene rebuilt into an unattached canvas would still pass.
  - The `window:shown` test covers the four events but not a WM that skips `restore` (M1).
  - The 100% coverage figure is the implementer's. I did not re-measure it.

## New strings (need David's sign-off)

| String | Where |
|---|---|
| "The 3D map paused: the graphics stopped. It comes back when they do." | WorldView.tsx:131 (GRAPHICS_LOST) |
| "The graphics stopped again, so the map shows in 2D." | WorldView.tsx:133 (GRAPHICS_FLAT) |
| "To go through the parts with the keyboard, switch to the 2D map." | createWorldViewer.ts:212 (CANVAS_DESCRIPTION, the canvas `aria-description`) |
| "Map of <project>" | createWorldViewer.ts:503 (canvas `aria-label`; the 2D svg already used this wording) |

"Planned parts" and "Proposal" in the exported page are existing strings, now also shown without WebGL.

## Verdict

**Approve after I1 is fixed.** Every row is met or partly met, the constraints hold, and the targeted suites pass. There are no critical findings. I1 is a real regression from the new end-of-tour clear: a card or answer opened during a tour's last step vanishes, and the selection is left out of step. It needs a small fix and a test before merge. M1–M5 can follow.

**Counts:** Critical 0, Important 1, Minor 5.
