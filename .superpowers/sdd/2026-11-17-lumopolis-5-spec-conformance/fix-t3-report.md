# Fix T3: a long line's close-up keeps both ends in view beside the card

CI failure: `e2e/world-visual.spec.ts` test 3 (Termpolis repo, e2e-full (4), runs 44113688261 and 44114774111):
`termpolis/neon: swarmMemory, an end of "reads 2 settings", is not in view`.

## Root cause
`lineShot` (threeRenderer.ts) framed a line by fitting the arch and the ends' anchor points into the
free area with `fitView`, then accepted the first eye that was clear of roofs and had the arch middle
and the ends' anchors in line of sight. It never checked the promise the spec makes: a click on each
end picks that end, inside the part of the view the card, legend and ask bar leave free.
For a long line across districts in a narrow pane (~415 px, card as a top strip, legend chip on the right),
the fit put an end at the very edge of the canvas (its anchor inside, its floors and roof corners
outside), or behind the fat pick tubes of the lines that crowd a busy building's roof, so `screenPoint`
found no pickable point. The fallback ("from high above") had no end check at all.
The test landed on such a line once the repo's file layout changed (TESTS regroup), so it was a latent
product weakness, not a test change. A line sweep (every visible line of the 8-12 busiest buildings)
reproduced it locally: before the fix 13 of 30 lines had an end that was not pickable
(e.g. `mainAgentIntegrationIpc.test -> main`, `cliFlagProbe.test -> App`, `_switchTerminal -> App`).

## Change
- `threeRenderer.ts`
  - `endsHidden(ends, eye, target)`: tries a framing on a scout camera with the card-open lens
    (`lens()`, split out of `project()`), projects each end's probe points (`probePoints()`, split out of
    `screenPoint`, so the product and the e2e probe test the same points) and requires one per end to sit
    `END_INSET_PX` (12) inside the free area AND to pick that end with a ray (`rayHit()`, split out of
    `rayPick`, works for any camera).
  - The existing near search (LINE_LIFTS x LINE_BACKS) now also requires `endsHidden === 0`, so short
    lines keep the same shot whenever it already showed both ends.
  - When it fails, a wider search: 6 sides (`LINE_TURNS`), lower and higher (`LINE_WIDE_LIFTS`), backing off
    from the fit to the controls' reach (`backOffs`, x1.3) until both ends show and the arch's middle is in
    sight; else the view hiding the fewest ends; only if no view shows any end, the old overhead fallback.
  - Cost bounded: the cheap projection test runs first, rays only when every end projects inside; the wider
    search spends at most `LINE_RAY_BUDGET` (150) rays; scene matrices update once per line shot.
- `viewMath.ts` (pure, 100% covered): `inFreeArea`, `backOffs`, `turnAcross`.
- `e2e/world-visual.spec.ts`: the `${tag}-${theme}-line-card.png` shot is taken before the both-ends
  assertion. `cardLine` matches each end's name exactly against the card's "from → to" route (it used
  `includes`, so "main" matched a route through "mainAgentIntegrationIpc.test" and could pick the wrong line).
  The both-ends assertion itself is unchanged; no long lines are skipped.

## Test evidence (local, Windows, Tailwind 3 stand-in for the build only, reverted)
- Line sweep after the fix: 29 lines, 0 ends unpickable (2 flagged only by the sweep's stricter
  "a DOM name label covers the probe point" check, which the real test does not make; both ends pickable).
- `e2e/world-visual.spec.ts`: 3/3 passed (final build). Test 3 line card: linkedHost -> mainAgentIntegrationIpc.test, both ends in view.
- `e2e/world-view.spec.ts`: 8/8 passed (`--retries=1`; no retry used). Earlier runs on this loaded box
  failed test 5 (typing p95 / compile still running after 60 s) — timing only; test 7 depends on test 5 and
  fails the same way on the unfixed baseline when 5 is skipped.
- Unit: `tests/renderer/world` 25 files / 475 tests pass; viewMath.ts 100% statements/branches/functions/lines.
- TSC (node + web) 0 errors; eslint on the changed files 0 errors.

## Concerns
- A line whose ends hide behind towers from every side now costs up to ~150 extra raycasts on click
  (bounded; measured worst ~0.3-1.5 s before the budget was lowered from 400 to 150).
- threeRenderer.ts is excluded from coverage (needs a GPU); the framing itself is proven by e2e only.

## Fix round 1 (commit 9a5b7d5e)
- Change, in `src/renderer/src/world/engine/threeRenderer.ts` (`lineShot`): every eye the wide search tries must now pass `insideAny` and `clearOf(eye, target, e)`, the same checks as the near search.
  - When the ray budget runs out, the loop breaks out (`break wide`) instead of returning the best view so far.
  - The `best.score < ends.length` guard (already there from 36a623e8) means a view that hides every end is never returned. Those cases fall through to the overhead fallback, which backs off until it clears the roofs.
- No guard logic was added to viewMath.ts, so no new unit tests. tests/renderer/world/viewMath.test.ts still holds 100% coverage.
- Test files: `tests/renderer/world/viewMath.test.ts`, `e2e/world-visual.spec.ts` (neither changed in this round).
- Commands and results:
  - `npx eslint` and `npx tsc` (web and node) on the change: 0 errors.
  - `vitest run tests/renderer/world/viewMath.test.ts --coverage`: all passed, viewMath.ts at 100%.
  - `npm run build`: OK.
  - `TERMPOLIS_E2E_PREBUILT=1 npx playwright test e2e/world-visual.spec.ts --workers=1 --retries=0`
    - First run: 2 passed, 1 failed. Test 3 timed out in `settled()` at line 242: the world canvas stayed hidden for 240 s. That is the known local compile stall, and it happens before any line card opens.
    - Rerun: **3 passed (5.4m)**. Every line close-up stayed nearly free of whiteout (0.000% to 0.003%); the termpolis line close-up was at 0.000%.
- The Tailwind stand-in (postcss.config.js, index.css) was reverted before the commit. `git status` is clean, and the commit was pushed after `pull --rebase --autostash`.
