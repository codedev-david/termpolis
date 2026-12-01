# Task 11 review (969b2c1c..92af238f)

## Spec Compliance
Verdict: issues found. One requirement is only half met (heat is computed, not drawn).

Verified against the diff:
- conduitStyle returns {width, color, dashed}. The width formula, clamp and rate fallback match (sceneModel.ts:107-111 in the diff).
- Dashing follows Ruling P5. An edge is dashed when it touches a proposed part, or it has claims and none is observed or verified. An edge with no claims stays solid.
- liveOf ignores a wrongly shaped doc.layers.live without throwing. heatOf clamps latencyMs/1000 to 0..1, and heat is 0 with no live data.
- WorldDrawnVisual and WorldDrawn.visual exist and are exported. The object is built in one place, motionState().
- Legend: each cargo row has an inline svg[data-shape] in its colour, and the line row copy is exact.
- Reduced motion: seals, fog, ghost pulse and selection ring use a frozen t and a zero step. Fog and seals previously ignored the option.
- The new e2e test sits before 'logs no console errors', which stays last. It reads visual twice, 800 ms apart.
- Task 10 behaviour (outline, fading, fade held at FADE_MID) and Task 9 behaviour are untouched. lineShot is not in the diff.

## Judgment 1: is heat drawn?
No. SceneBuilding.heat is set in buildSceneModel (sceneModel.ts:158), but nothing in threeRenderer.ts reads it. A grep for "heat" under world/engine finds only sceneModel.ts. Nothing in the render changes colour or emissive with heat.
- Spec 5.11 line 247 says "have the renderer drive line width, colour and building heat from data". Spec line 228 says "Buildings heat with latency".
- Under the Binding requirements, a visible heat effect was expected, and none exists. It is a computed field with no consumer. Only a unit test of the field checks it.
- The "drawn" test shows only the field, so a missing effect would pass unnoticed.
- Severity: Important. Fix: tint the building material's emissive or colour toward red by heat in the draw path, expose a count or list in drawn(), and add a test. If heat is deliberately deferred to Task 16 or the live view, the controller should say so and downgrade this to Minor.

## Judgment 2: is width applied to the line geometry?
Yes.
- conduitStyle width goes into SceneConduit.width (sceneModel.ts:195 in the diff).
- threeRenderer.ts:773 builds the TubeGeometry radius from c.width * 0.55 * min(scale, MAX_LINE_SCALE), and sets rec.reach from it.
- The old keyword buckets are removed, so width now varies per edge by rate, with live rate taking precedence.
- Live is read only from doc.layers.live, so it works once data exists.

## Strengths
- Defensive live parsing is clean.
- The motion fix covers all four animations, including fog and seals, which had ignored reducedMotion.
- Pure functions (liveOf, heatOf, conduitStyle) are easy to test.
- Legend shapes mirror the packet shapes.

## Issues
- Important: heat is not drawn (see Judgment 1).
- Minor: the e2e relies on seals[0] and fogSprites[0] existing, because motionState falls back to 0. With no seals, the ring check passes trivially under reduced motion. The motion=1 branch does assert change, so it covers this.
- Minor: edgeClaims counts how, why and claims, while Ruling P5 says "claims". This is consistent with isMostlyInferred, so no change is needed. The controller should confirm the intent.
- Minor: report says electron-vite build fails locally (tailwind postcss missing). It is not caused by this task.

## Assessment
**Task quality:** Needs fixes. Draw heat in the renderer, or explicitly defer it. Everything else is approved.
