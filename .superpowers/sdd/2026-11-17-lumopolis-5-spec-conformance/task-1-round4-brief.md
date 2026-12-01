# Task 1, fix round 4 of 5 (escalated)

Plan 5's Task 1 moved Lumopolis from an overlay to a **pane beside the terminals**. The pane is resizable and its width is saved; the default is 40% of the window, and the terminals keep a minimum. Rounds 1–3 were done by another implementer:
- the Esc and focus, ARIA and ResizeObserver fixes;
- the legend becomes a chip below 732 px, and the fit reserves only the chip;
- measured district-label widths in the fit;
- district labels clamped into the view;
- dialogs use `max-w-[calc(100%-24px)]`.

Read the rest of the history in `task-1-report.md` (sections "Fix round 1–3") and in `task-1-rereview-{1,2,3}.md`, all in this folder.

## What is still failing (CI e2e on windows-latest, real build)

`e2e/world-visual.spec.ts` test 1 fails with "small/neon: readable district labels".

Evidence from run 44026760837, which recorded the label and canvas boxes:

```
api   label 961,444-1053,479   canvas 864,189-1280,775
auth  label 0,0-0,0            (display:none)
store label 989,498-1082,533
ui    label 0,0-0,0            (display:none)
```

Screenshot of the canvas host: scratchpad `soak7/.../small-neon-host.png`. Re-download it with `gh run download 44026760837 -D <empty dir>` if you need it.
- The canvas is 416×586, portrait.
- The four district orbs span about x 75–245 and y 255–330, a wide, flat band in the middle.
- The labels are about 92 px wide.

**Root cause:** auth and ui are not off-canvas. `placeLabels` (viewMath.ts:156) drops them because they collide with api and store.
- District labels are tier 3 and have no nudge, so they get only one position to try.
- At this aspect the oblique `OVERVIEW_DIR` lays the city out as a wide, shallow band.
- The horizontal fit is bound by the label ends, so four 92 px names cannot fit side by side in ~170 px of city.
- About 70% of the vertical space is unused.

## A second narrow-pane defect, in the same screenshot

The ask bar's suggestion chips overflow the pane horizontally:
- "How does it all fit together?" is clipped at the left edge;
- "…in a terminal?" is clipped at the right;
- the input placeholder is clipped as well.

The chips must wrap, or scroll horizontally inside the pane, and the input must fit. The ask bar also covers about the bottom 130 px of the canvas. Either the overview fit reserves that bottom strip, the same way it reserves the legend, or you show that the city never sits under it.

## Ruling (controller) — implement this

Every district name shows at the overview in any pane from the 360 px minimum up, with the city using the pane's shape.

1. **Use the pane's shape.**
   - When the fit area is portrait (aspect < 1), the overview looks more steeply down, so the city's depth spreads vertically.
   - It also turns the city so its longest ground axis runs up the screen. Turn it by azimuth, in 90° steps or by the principal axis, whichever is stable; it must not flip between frames or on small resizes.
   - Landscape keeps today's `OVERVIEW_DIR` exactly. Wide panes must not change: the termpolis-repo test 3 and the big-project test 2 pass today at wide sizes.
   - Pick the portrait direction as a constant, compute it in a pure, unit-tested function in viewMath.ts, and use it in the fit and for the camera home/overview position.
2. **District names may move aside before they are dropped.** Let district labels (tier 3) try the vertical nudges, above or below their point, before giving up. Keep their pin and clamp.
3. **Reserve the ask bar's strip** at the bottom of the fit, from its real height. Pass it through the same mechanism as `setRightReserve`, with a bottom reserve; re-fit when it changes.
4. **The ask bar fits in a 360 px pane:** chips wrap, or scroll inside the bar, and the input never clips. Add a unit or e2e check.
5. **Tests.**
   - Unit tests for the portrait direction or azimuth choice and for the district nudge.
   - Keep `e2e/world-visual.spec.ts` assertions as they are, without weakening them.
   - Add one e2e assertion in world-visual or world-view: with the pane at its default width, every district label of the small project is visible, and none overlaps.
   - The diagnostic `box` field and the host screenshot on failure, which the controller added in e2e/world-visual.spec.ts, stay.

## Constraints

- The world folders stay at 100% coverage. Repo coverage gate: lines 97, functions 96, branches 95, statements 96.
  - Run: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER && export PATH="/c/Program Files/Git/cmd:$PATH" && npx vitest run <files> --coverage`
- tsc web baseline: 29 errors. eslint: 0.
- **You cannot run e2e locally** (missing @tailwindcss/postcss), so never `npm install`. The controller runs CI. Reason carefully about the real layout and CSS.
- Commit directly to main and push: `git pull --rebase --autostash` first, then `git commit -F <file>`, ending with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never force-push and never branch.
- No subagents.
- **Monitored corporate laptop.** Never run tasklist, wmic, Get-Process, Get-CimInstance or netstat. Never read credential stores or credential files. Never put credential-signature words (password, oauth, cmdkey, …) in shell commands.

## Report

Append "Fix round 4" to `task-1-report.md` with:
- each change;
- the test that covers it;
- the commands you ran and their output.

Then reply in 8 lines or fewer: status, commit, a one-line test summary, and concerns.
