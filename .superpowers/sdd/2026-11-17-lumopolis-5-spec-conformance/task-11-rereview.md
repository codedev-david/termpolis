# Task 11 fix round 1 re-review (da859035)

## Finding Verdicts
- **Heat is not drawn (SceneBuilding.heat unread by threeRenderer; spec 5.11 lines 228, 247)** - ADDRESSED. threeRenderer.ts:225-226,671 now reads b.heat via heatMix: each floor's emissive colour lerps toward HEAT_COLOR (0..0.75) and emissiveIntensity scales by 1..1.8. Heat 0 gives toward 0 and glow 1, so lerp is identity and intensity is fillGlow*1: unchanged (heatMix(0) asserted in sceneModel.test.ts). Ghost (wire) keeps 0.05 intensity, so a wireframe does not glow; acceptable. Nothing else in threeRenderer.ts writes emissive on these mats (only line 750, the platform), so no later override. heatOf(600ms)=0.6 > 0 (sceneModel.ts:71).
- `WorldDrawn.hot` - present: createWorldViewer.ts redraw() sets hot from model.buildings heat>0; drawn() returns [...hot] in 3D, [] in 2D. Both drawn() unit expectations updated. 
- e2e: 'a building with live latency is drawn hot...' (world-engine.spec.ts) sets layers.live b2 latencyMs 600, expects ['b2']; it sits before the console-errors test as ruled. Report lists tests run (vitest 517, tsc, eslint, playwright 7/7); consistent with the diff.

## New Breakage in the Fix Diff
None Critical/Important.
- Minor: threeRenderer.ts:17 import dropped `type` on SceneConduit/SceneDistrict/SceneModel/SceneOrb/Vec3 (only SceneBuilding keeps it). Compiles under isolatedModules (no verbatimModuleSyntax; tsc/eslint reported clean) but is inconsistent and the type-only intent is lost; restore `type` on each.
- Minor: the e2e navigates to the base URL and reloads the harness; fine but adds a page load.

## Out-of-Scope Observations
None.

## Verdict
**Fix round:** All findings addressed, no new Critical/Important breakage.
