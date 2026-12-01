### Finding Verdicts
- Chip below 732 px, fit reserves chip footprint only - ADDRESSED. WorldLegend.tsx legendDefaultOpen/legendReserve; WorldView.tsx derives open = choice ?? width>=732.
- Opening legend in narrow pane overlays, no refit - ADDRESSED. legendReserve returns 108 when open but under 732.
- Wide panes keep expanded legend and 244 strip - ADDRESSED.
- Default pane 40% - ADDRESSED (worldPane.tsx).
- Overview fit fills pane - ADDRESSED by reading (3x rule restored, 108 reserve gives about 404 of 512 px). Real fit unverified locally.
- e2e test 2 unambiguous building, assertion kept - ADDRESSED. Picks the building farthest from all others, requires 24 px gap, same assertions.
- CI: labels outside canvas (small/neon) - PLAUSIBLY ADDRESSED, unverified. The report never names the cause; the likely fix is the smaller reserve and the restored viewMath. CI run 44025328735 decides.
- CI: test 2 click on neighbour - ADDRESSED by the 24 px gap.

### setRightReserve
Correct. threeRenderer.ts: reserve starts from opts.rightReserve, so the first draw is right (WorldView passes refs at creation). Changes call resize(), which runs applyView and fitOverview, and it moves a camera at the overview. Width changes re-fit through the canvas-host ResizeObserver. The effect in WorldView re-runs on viewer/reserve change, so the toggle and the 732 crossing are covered. Same-value calls return early.

### New Breakage
- Minor: the default-open threshold uses the pane width prop, rightInset uses the canvas width. A pane just over 732 may have a canvas just under it. The fit degrades to inset 0 and the expanded legend overlays the map. Cosmetic, a few px band only.
- Minor: opened in a narrow pane, the legend covers labels. The e2e underLegend checks only fail if a test opens it.

### Coverage
threeRenderer.ts and createWorldViewer.ts are both in the coverage exclude list (vitest.config.ts:125-126, "needs a real GPU"). Their 100% gate does not apply, so the gap is not hidden. They are covered only by e2e (world-engine.spec.ts), and nothing there exercises setRightReserve. WorldView and createWorldViewer pass-through are unit tested via mocks.

### Chip footprint
Matches. WorldLegend.tsx: chip width 84, boxSizing border-box, right 12, so 12+84+12 = 108 (LEGEND_CHIP_RESERVE, same constant, and a test asserts chip width equals its reserve). Not measured in a browser.

### Out-of-Scope
None.

### Verdict
All findings addressed, no new Critical/Important breakage. Open: CI 44025328735 confirms the label fix and the 512 px fit.
