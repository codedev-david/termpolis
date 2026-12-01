# Re-review: Round 6b (d8cfc3d5..e935c1a3)

Verdict: needs fixes (minor to important). Critical 0, Important 1, Minor 3. Method: read round6-rereview.md, the diff, planOverlay.ts, layout.ts (layoutWorld), compile.ts call sites, label.ts and the tests. Tests not run; coverage judged by reading.

## 1. Requested fixes

| Item | Fixed? | Reason |
|---|---|---|
| N1 (10 ms no-model line) | Yes | label.ts:105 LABEL_NO_MODEL_MS = 1000, used at label.ts:545. Test worldLabel.test.ts:406 (500 ms refusal costs 0, with `>= 500` guard) fails on the old 10 ms. mkDeps now has a fixed `now: () => 0`, and the monotonic-default test stubs `performance.now` and deletes `deps.now`, so no test depends on real time. The boundary tests (:375, :394) use the constant and still hold. |
| N2 (uncovered `positions[b.id]` guard) | Yes | planOverlay.ts:63 guard removed; layoutWorld (layout.ts:144-165) places every building of a known district, and `c === undefined` returns first (:60), so no member can lack a position. |
| New: part built from a ring wireframe rises in place | Partly | planOverlay.ts:67-77 moveDistrict + :84-87. Works for a new one-member district whose target slab clears every district. It is refused whenever a district lies within `room` (>= 35) of the wireframe spot, which for ring spots at (far + 20) is common in a dense world (I1 below). Falls back to the layout slot, which is the d8cfc3d5 behaviour, so not a regression. |

## 2. New defects

### Important

I1. The ring gap is smaller than the clearance, so the move is refused often (planOverlay.ts:73-74 vs PLAN_RING_GAP = 20 at :36).
A ring wireframe sits at distance far + 20 from the origin, and `far` is the farthest district centre. SLOT_CLEARANCE is 35 and room(o) is at least 35. A district at the outer radius within about 28 degrees of the wireframe (far = 50; a hex layout of many districts has several) makes `room` fail, and the part appears on its layout slot, not at the wireframe. Scenario: 7+ districts, wireframe at angle 0.5 * 2pi/n next to an outer district: built Payments jumps to a free slot, which is exactly what this commit set out to stop. The tests only cover a refusal by a hand-placed d4 and the empty-world success. Fix options: search for a nearby free spot is overkill; at least document this limit in the code comment and the spec/e2e, or relax ring placement (ring gap >= SLOT_CLEARANCE + radius). Not a correctness bug; behaviour is deterministic.

### Minor

M1. The `far` ring grows after a move (planOverlay.ts:138 runs after holdPlannedSpots).
The moved district sits at about far + 20, so `far` rises by about 20 and any NEW unbuilt wireframe in the same compile goes on a ring 20 further out. Wireframes already kept keep their old spots (:128), so the ring is uneven for one compile. Deterministic, cosmetic.

M2. moveDistrict does not check other wireframes or proposed buildings (planOverlay.ts:74 checks `doc.districts` only).
A still-unbuilt ring wireframe B within the new slab (ring spacing 2R sin(pi/n) < slab, so n of about 12 or more) ends up on the moved district's platform. Rare.

M3. Order dependence with two ring wireframes built in the same compile (planOverlay.ts:74, :78).
Each move is checked against the other part's district at its pre-move layout slot (`positions[o.id]`), so a first move can be refused because of a district that is itself about to move. Result is still valid (no overlap, deterministic by Object.entries order of `matched`), just not maximal. Two moves that both succeed cannot overlap: the second checks the first's moved position. No test builds two ring wireframes in one compile.

## 3. Checks that came out clean

- Overlap with an existing district's slab: guarded by room() using the other district's real member count (size(o)); covered by the d4 test.
- Later growth: a moved district later gaining members keeps its place (layoutWorld keeps prev district centres, layout.ts:128; compile.ts:670 passes previous.layout, which is the stored post-overlay layout). stoodBefore then blocks any further move (:70), and `fresh` is undefined because the building stood before (:84). A renamed id on a later compile has no wireframe left (wireAt only holds missing parts), so no second move.
- Re-layout (previous positions empty): wireAt is undefined, so nothing moves; covered by the existing fifth case.
- Determinism across recompiles: all inputs are the previous doc and the new doc; no clock or randomness. The third compile in the new test shows the move is not repeated.
- Held-spot path: a moved building at `at` with `fits` true on the next compile is kept by the held branch.

## 4. Tests and coverage

- New overlay tests would fail on the old code (no move: d3 stays at [70,0,0], building at [72,0,1]). The e2e now asserts the part is within FOOTPRINT of its wireframe and within SLAB_REACH of its district.
- Branches in the new code are all reached: `c === undefined` (the "nowhere" case, with a fresh wireframe), `stoodBefore.has(d)` (the d2 case), `size(d) !== 1` (two-building case), the `every` true and false sides including `o.id === d`, `else if (fresh)` both sides, `deps.now ??` both sides. I found no uncovered branch. `fresh ??` is covered both ways by the existing cases.
- Gap: no test for two ring wireframes built in one compile, or for refusal by an existing district at the ring (I1).
