### Finding Verdicts

- **Important 1: no re-clamp when other layout changes shrink main** - ADDRESSED. worldPane.tsx useLayoutEffect now has a guarded ResizeObserver on mainRef, with disconnect on cleanup. Room = main + pane + 4 does not change when the pane's own width changes, so there is no feedback loop. The saved width is kept, so the pane widens again when room returns. Test: worldPane.test.ts "re-clamps when the terminals column changes size on its own" covers observe, re-clamp (700 -> 680) and disconnect.
- **Minor 1: 4 px divider off-by-one** - ADDRESSED. clampWorldPaneWidth subtracts WORLD_DIVIDER_PX. Terminals = room - 4 - pane = 320 at the maximum. Tests updated: 676, 476, 1480 and P12 (500,600) = 276, which matches the ruling as restated. The worldPane test at line 599 was fixed to 1480.
- **Minor 2: Esc dead after a focused child unmounts** - ADDRESSED. WorldView.tsx has onFocusCapture setting hadFocusRef, plus a render effect that refocuses the pane root when focus is on body. It clears the flag when focus is elsewhere. Two WorldView tests cover both paths.
- **Minor 3: divider leaks listeners on unmount, no aria-value attrs** - ADDRESSED. stopRef plus an unmount cleanup, and aria-valuenow/min/max set. Test in WorldPaneDivider.test.tsx. Touch and pointer input is deliberately not done (the brief says mouse and keys), which is acceptable.
- **Minor 4: e2e test 7 ran after the console-errors test** - ADDRESSED. The typing test is now 6 and the console-errors test is 7. The typing test re-opens the pane from the palette if it is absent.
- **Minor 5: report misstated the e2e changes** - ADDRESSED. The report has the correction.
- **Minor 6: overflow hidden** - ACCEPTED as kept. The report's reason is reasonable.
- **CI failure (a): pane not found in test 7** - ADDRESSED in code. The palette re-open guard is the fix. The `getByRole('button', { name: /^Open Lumopolis\s*See your project.../ })` locator is a guess, because the button text is not in this diff. CI-only, so the controller should confirm it from run 44024155099.
- **CI failure (b): labels under the legend** - ADDRESSED by the threshold change, verified by reading only. rightInset(width) now reserves for any width >= 342, and the pane is >= 360 whenever room allows. The renderer's ResizeObserver on the canvas host (threeRenderer.ts:1211) re-fits on width change. viewMath.test.ts covers the 360, 342 and 341 boundaries.

### New Breakage in the Fix Diff

- Minor, design (not a defect): rightInset.
  - The threshold is sound mechanically. The inset is a fixed 244 px (LEGEND_RESERVE), and the pane's 360 px minimum is above 342, so the legend strip is always reserved and labels cannot sit under it.
  - Readability depends on the pane width. The fit area is pane - 244.
    - At the minimum pane (360 px) it is 116 px, so the city is tiny.
    - At about 500 px (a 1024 px window) it is about 256 px, roughly half the pane.
    - It is comfortable only above about 700 px.
  - The reserve is static. It stays when the legend is collapsed (WorldLegend has an `open` state), and it covers the full height although the legend only sits top right (maxHeight calc(100% - 120px)). A narrow pane therefore wastes space.
  - Suggested follow-up, non-blocking: cap the inset (for example at <= 40% of the width), or drop the reserve when the legend is collapsed, or switch to a horizontal legend strip below the fit at narrow widths.
  - The e2e label-overlap checks in world-visual are unverified locally, as the report says. CI decides.
- Minor: WorldView.tsx focus-effect, around line 215. hadFocusRef stays true when focus leaves the pane to body without any render, for example a click on non-focusable chrome. The next background re-render, such as a push event, then pulls focus into the pane. This is harmless, because body had focus and nothing was typed into. It does not affect terminal focus, since a focused xterm clears the flag.
- No other regressions found. The App.tsx wiring is correct. The min/max values stay consistent when room is smaller than 360 (min = max = room - 324).

### Out-of-Scope Observations

None.

### Verdict

**Fix round:** All findings addressed, no new Critical/Important breakage. The two Minor notes above are non-blocking. The only open point is the CI confirmation of the palette locator and the world-visual label checks (run 44024155099), plus the narrow-pane readability trade-off as a possible follow-up.
