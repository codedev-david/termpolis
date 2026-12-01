# Task 10 review: plan versus built (changed outline, removed fade, proposal selector)

### Spec Compliance
- ❌ Issues found. One misunderstood requirement: "what changes" (outline). Everything else in the binding list is present and matches the brief: fields/props, designPatch `removePart` (unknown id skipped and counted via applyOne's reason), `LayerState.proposal`, outline shell 1.08x in the ghost colour (threeRenderer.ts ~L711), fading look with 0.15-0.45 at 0.5 Hz and 0.3 under reduced motion (animate, `FADE_MID + FADE_AMP*sin(t*PI)`), `WorldDrawn.outlined/fading`, selector order and testid, P4 threading (WorldView -> askSlot 5th arg -> WorldAsk `proposal` -> useWorldAsk 4th arg), e2e test 4 extended with test 5 still last.
- Misunderstood: `changed` is computed against the previous reconcile (reconcile.ts `seen` baseline, planOverlay `before`), not plan versus built. See Q1.
- Report check: `seen` is keyed by PLAN id in the code (reconcile.ts `seen[p.id]`, types.ts comment). Any report line saying "built id" is wrong; the code and the type comment agree with each other.
- ⚠️ Not verifiable from the diff: "the loop stops when the layer is hidden". The fade is driven by the existing animate loop (paused by the existing scene-hidden pause, per the comment near threeRenderer L118) and skipped when `fadeMats` is empty. I found no fade-specific stop. Acceptable if the existing pause covers it; the controller should confirm that.

### Q1: does "changed relative to the last reconcile" meet the spec? No. P5 itself conflicts with spec 5.4.
Spec: "Plan versus built is computed by matching proposal items to built items... what changes (wireframe outline around a solid building)". That is a state comparison: the proposal item differs from the matched built item, and it stays that way until the code catches up. The brief's own interface line says the same ("a plan part whose members, floors or tech differ"). P5 turned it into an event ("the code changed since last time"):
- A recompile with no file change clears the outline although the part still differs from the plan.
- The outline lives for one refresh. The e2e has to poll every 100 ms to catch it (lumopolis-sources.spec.ts, `intervals: [100]`), which is a flakiness signal.
- Relayout, a fresh compile with no `previous`, or a world-store reset loses the baseline, so changed is silently empty.
- The first reconcile marks nothing even when the plan clearly differs.
- Chosen design is actually "what the agent just touched", which is a different (activity) feature.
Correct behaviour: stateless. For each matched pair, `changed` holds the built id when the plan part is not satisfied by the built building: plan floors (by name) missing from the built floors, plan stack/tech not in the built stack or floor tech, or plan members not among the built members. Recompute every reconcile, with no `seen`/fingerprint baseline, and no first-reconcile exemption. The outline then persists until the code matches. If the design part declares no members/floors/tech, nothing differs and nothing is outlined. Drop `PlanReconcile.seen` and the fingerprint.

### Q2: linked design wireframes only while selected (default linked). Anything lost? Little, with two points.
- Lost: seeing the linked design and a second proposal together (one pick at a time), and the NOT_IN_DESIGN tag while "No proposal" is chosen (it hangs off `linked`). Both fit the spec's selector intent; acceptable.
- Overlap: the Planned toggle and the selector now both gate the same wireframes; a pick with Planned off shows nothing. Minor UX, no fix required.
- Gap: in a design world the design's own parts are `doc.buildings` with status proposed, gated only by `layers.planned` (sceneModel L~104), so "No proposal" does not hide them. The requirement says "No proposal hides the wireframes". Fine for the linked-folder case that is tested; confirm the intent for design worlds.
- Selected id that disappears after a refresh leaves the select value unmatched (Minor).

### Q3: in a small project a new file is its own building, so only a part gaining files/floors is outlined. Correct under P5's rule, not under the spec.
Under P5 that is exactly what the fingerprint does, and the e2e proves it with a sibling test file joining Payments. It is a consequence of the wrong baseline rule, though: a file edit (same members) is never seen, and a new file that becomes its own building is a new "extra", not a change. Under the stateless rule above, outlining depends on the plan part's declared content, independent of file churn.

### Strengths
Clean pure scene model; `removed`/`changed` are small sets; designPatch `remove` prunes stale removals; validate.ts accepts old worlds (optional `changed`, `seen`); good test spread across all listed unit files plus e2e.

### Issues
#### Critical
None.
#### Important
1. reconcile.ts (fingerprint/seen/changed), planOverlay.ts `before`, types.ts `PlanReconcile.seen`: the outline semantics conflict with spec 5.4 as described in Q1. Fix as stated; update the tests in worldReconcile.test.ts and e2e test 4 (outline should now appear when the plan part differs and stay across a recompile). Correct the P5 ruling.
#### Minor
2. `Proposal.removes` is documented as built ids but `removePart` writes design ids; overlayPlan maps them. Document both meanings.
3. Design world: "No proposal" leaves proposed-status buildings (Q2).
4. Hidden-layer fade stop unconfirmed (see ⚠️).

### Assessment
**Task quality:** Needs fixes
**Reasoning:** The code is well built and covers the rest of the brief, but the outline measures activity since the last reconcile rather than plan versus built, which contradicts the spec sentence and makes the outline transient and flaky.
