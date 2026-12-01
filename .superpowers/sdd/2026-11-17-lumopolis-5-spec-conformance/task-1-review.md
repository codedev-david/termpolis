### Spec Compliance

- ✅ Spec compliant, with Ruling P12 applied (terminal minimum wins: clamp(500,600)=280; `minWidth` follows the clamped width, so the brief's fixed `WORLD_PANE_MIN_PX` minWidth is superseded). All listed files are touched. `worldPaneStyle` is `relative`, `flex 0 0 auto`, and has no `fixed` or `zIndex`. The pane sits after `</main>` in the same flex row, below `TitleBar`, with the opaque background applied from `WorldPaneOpening`. `WorldPaneDivider` is a 4 px vertical separator with 24 px arrow steps. The `role="region"` change, the removal of the focus trap, and the Esc scoping are done. localStorage access is wrapped in try/catch. There is no `.at`.
- Deviation, harmless: Esc is a window-capture listener that tests `pane.contains(target)`, not an `onKeyDown` on the pane root (`WorldView.tsx:~392`). The behaviour is equivalent, and the capture listener lets the ask box's Esc keep priority.
- ⚠️ Cannot verify from the diff: the 100% World coverage and the CI e2e run (44023404438). The report claims 100% from a local coverage run.

### Strengths
- The clamp, load and save, and hook are cleanly separated in `worldPane.tsx`, which stays free of engine imports and so stays small for App's main chunk.
- `widthRef` handles two drags that land before a render. Tests cover this at `worldPane.test.ts` "Two moves before a render".
- Real-behaviour tests: the divider drag, throwing localStorage, corrupt values, and the focus hand-back (opener, then active terminal, then nothing). The AppWorld test asserts the sibling order main → separator → pane.
- Focus restore guards against `body` and detached elements (`WorldView.tsx` focus effect).
- The e2e test 7 asserts real focus on `xterm-helper-textarea`, then real typed text via the probe, then the geometric non-overlap of the pane and the terminal.

### Issues

#### Critical (Must Fix)
None.

#### Important (Should Fix)
1. `worldPane.tsx` `useWorldPaneWidth`, layout effect (~line 66). The room is re-measured only on open and on `window` resize. Anything else that shrinks `main` (the Changes panel, which is a sibling in the same row at `App.tsx:1202`; a sidebar collapse or resize) does not re-clamp. With Lumopolis and Changes both open, the terminals can fall below `TERMINAL_MIN_PX`, which is Review Focus 1. Fix: observe `mainRef` with a `ResizeObserver` (guard `typeof ResizeObserver`) alongside the `resize` listener. Room is invariant to the pane's own width, so there is no feedback loop. Add a test.

#### Minor (Nice to Have)
1. `worldPane.tsx` `useWorldPaneWidth` room formula (~line 64), with the test at `worldPane.test.ts` "the terminals' 320". `room = main + pane + DIVIDER` is passed as `rowWidth`, and the clamp then leaves `room - 320` for the pane. The terminals get `room - 4 - pane` = 316 px at the maximum, 4 px under the minimum. Fix: pass `room - WORLD_DIVIDER_PX`, or subtract the divider inside the clamp.
2. `WorldView.tsx`, Esc `inside` test (~line 392). Focus dropping to `body` is no longer "inside". When a focused child unmounts (the card closes, `BuildItDialog` closes), Esc stops working in the pane until the pane is clicked. Consider refocusing the pane root when focus falls to `body` after such a close.
3. `WorldPaneDivider.tsx:~12-20`. The drag listeners leak if the divider unmounts mid-drag (the pane is closed with a shortcut while dragging). The separator has no `aria-valuenow`, `aria-valuemin` or `aria-valuemax`, which a focusable ARIA separator should carry. It handles mouse only, with no pointer capture, so a drag over the 3D canvas is fine but touch is ignored.
4. `e2e/world-view.spec.ts:~530`. Test 7 runs after the console-errors test 6, so its own run is not covered by the `consoleErrors` assertion. Move test 7 before 6, or re-assert at its end. It also assumes `.xterm` `.last()` is the active visible terminal. The probe is called without an id, so it reads the default terminal, which may not be the clicked one if several exist (the single-terminal e2e setup makes this fine today).
5. The report says "updated expectations in the existing e2e specs", but the diff shows only the added test 7 in `e2e/world-view.spec.ts`. `world-visual.spec.ts:512-516` (below the title bar, opaque) still holds by construction.
6. `worldPane.tsx` `worldPaneStyle` adds `overflow: 'hidden'`, which the brief's interface does not list. It is sensible, but the cards and the tooltip must not need to overflow the pane.

### Assessment

**Task quality:** Approved with one recommended fix (Important 1).

**Reasoning:** A clean, well-tested pane-beside-terminals implementation that honours Ruling P12 and the title-bar and opaque-background constraints. The only substantive gap is that the terminal minimum is not re-enforced when other layout changes (the Changes panel, the sidebar) shrink `main`, plus a 4 px divider off-by-one at the clamp edge.
