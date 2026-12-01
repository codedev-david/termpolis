# Task 10 report: plan versus built (changed outline, removed fade, proposal selector)

## P5: `changed` is stateless (reversed in fix round 1)
`PlanReconcile.changed` lists the built ids matched by a plan part whose planned members, floors or tech the built building does not yet contain. It is recomputed on every reconcile, so a recompile with no file change keeps the outline; once the build meets the plan the part is done (solid). There is no `seen` field.

## removePart
Design op `removePart {id}` validates against the design's own building ids and records them in a design proposal `removals` ("Removals") in `layers.plan[].removes`; `remove` prunes them. `overlayPlan` maps those ids through `reconcile.matched` to built ids and writes the linked proposal's `removes` (a missing, unbuilt part has nothing to fade).

## P4 selector wiring
`LayerState.proposal` (null = none). WorldView holds the pick (undefined = linked design id), pushes it with `viewer.setLayers({proposal})`, feeds the toolbar `<select data-testid="world-proposal">` ("No proposal", then each proposal) and passes it as the 5th `askSlot` argument; WorldAsk sends it as `proposalId`. Behaviour change: the linked design's wireframes show only while it is selected (default selected).

## Rendering
`outline`: wireframe LineSegments shell at 1.08x in the proposed colour. `fading`: opacity pulse 0.15-0.45 at 0.5 Hz, 0.3 for reduced motion, driven by the existing animate loop (disposed with it, not run when no fading parts).


## Fix round 1
- Reversed P5 per spec 5.4: removed `seen` (types, validate, planOverlay); `reconcilePlan` now uses `techOf`/`unmet`.
- Tests: worldReconcile (members, floors/tech case-insensitive, stateless repeat), worldValidate, worldPlanOverlay (outlined, persists on recompile, done when met). e2e test 4 asserts the outline survives a further recompile (mock payments part now has stack Stripe).
- Fade stops when the layer is hidden: the animate loop only touches `fadeMats`, which is rebuilt empty on every redraw; hiding the proposal redraws with no 'fading' buildings (sceneModel 'No proposal' test, WorldView setLayers({proposal:null}) test). Nothing extra needed.
- Commands: vitest on tests/shared, renderer/world, electron/world*, mainIndex*, mainIpc* with coverage: 76 files, 2321 passed, all world files 100%. tsc node+web OK. eslint 0 errors on changed files. e2e/lumopolis-sources.spec.ts: 5 passed (Tailwind 3 swap reverted).
