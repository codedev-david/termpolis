# Round 6c re-review (5ddcc745), scoped to I1, M1, M2, M3

Read-only review of round6c-package.diff against round6b-rereview.md. Line numbers are post-commit planOverlay.ts (new side of the diff) and tests/electron/worldPlanOverlay.test.ts. Nothing was run.

## Verdicts

| Item | Verdict | Evidence |
|---|---|---|
| I1 ring gap smaller than clearance | FIXED | `ring = far + max(PLAN_RING_GAP, slabRoom(size(d)) over all districts)` (planOverlay.ts ~:145-146). By the triangle inequality every district o satisfies dist(wireframe, o) >= ring - |o| >= ring - far >= slabRoom(o), so a district present at ring time can never refuse the move. The mover's own district is excluded (`o.id === m.d`). The move target is now the wireframe spot itself, with the district centred on it (`positions[m.d] = m.at`), so the slab is under the part. Test: "a district at the outer edge right beside the wireframe" (nine-building d5 at [-50,0,0], ring at -88 = 50 + 38, d3 and building both land on cronAt). It would fail on the old 20 gap. |
| M1 far ring grows after a move | FIXED | `far` and `ring` are computed before `holdPlannedSpots` (planOverlay.ts ~:143-150 precedes the call at ~:156). Test: the third case in "a moved district keeps off a wireframe still waiting" asserts queue at [-105,0,0], that is 35 past d3's layout slot (70), not past its moved spot. |
| M2 other wireframes not checked | FIXED for this design's wireframes | `wires` (the missing parts that already have a spot: kept ones and ring ones) is passed in, and `roomy` requires `apart(w, m.at, WIRE_ROOM)` (17 = one-building radius + sibling gap). Test: alerts wireframe 10 from Cron's holds the move off (d3 stays [70,0,0]). Wireframes of other designs or other proposals are not in `wires`; I found no such source in the overlay, so no gap. |
| M3 order dependence with two ring wireframes | FIXED (settled jointly, not maximal) | `spotOf` (the `going.find(...)?.at ?? positions[o]` lookup) checks each mover against the other movers' NEW spots; the first failing mover is dropped, and the rest are re-checked against its layout slot. The loop terminates (the list shrinks each pass) and is deterministic (order of `matched`). Test: "two ring wireframes built in one compile" covers both succeeding when each new district sits beside the other part's wireframe, and the 20-apart case, where one stays and the other rises. |

## New findings

None Critical or Important.

- Minor 1. The settlement is greedy, so it is not maximal. If A conflicts with B, and B also conflicts with a waiting wireframe, A is dropped first (it fails first), then B is dropped for the wireframe, and A could have moved. Deterministic, result valid, no overlap, falls back to the layout slot. Not worth code.
- Minor 2. Worlds stored before this commit have ring wireframes at far + 20 (kept as-is by `before && kept.has(id)`). The I1 guarantee does not apply to those, so building one beside an outer district still falls back to the layout slot. Valid fallback, no regression; it only matters for already-stored worlds.
- Minor 3. Test-only: the "crowded" and "close" cases place wireframes by hand at 10 and 20 apart, which the ring cannot produce (ring spacing 2R sin(pi/n) is larger). They exercise the guard branches rather than a reachable state. Fine for coverage.

I could not run coverage. By reading, every new branch has a test that reaches both sides: `going.find(...)?.at ?? positions[o]` both sides, the `roomy` districts and wires clauses both ways, `stays === undefined` and the drop path, `canMove` (the "nowhere", stood-before and two-building cases already existed), `before && kept.has(id)`, and `m.before === undefined && m.districtId === ''`. The `+ 0` in `round2` has no branch. Confirm with the real coverage run.

## The two remaining cases the implementer named

1. A district that grows past the gap its ring was computed with: acceptable. The district itself stays (layout keeps a district's centre) and only its slab radius grows. If the wireframe is now within slabRoom of it, moving the part's new slab there would break "clear of sibling districts", which the spec ranks as a hard requirement, so the part falls back to its layout slot (own slab, clear of siblings, deterministic). It is a spec trade-off, not a defect. It is also rare: it needs growth of at least about (ring slack) buildings in an outer district between the wireframe and its build.
2. A district new in the same compile that lands next to a ring spot: acceptable, with a narrow scope. (a) If the new district is the mover's own, it is excluded and simply moves (the common film case). (b) If it is another new district created in the same compile as the ring, `far` already includes it, so the ring clears it. (c) Only a different new district that appears in the compile where the part is built, and lands by the layout (which does not know wireframes) within slabRoom of the spot, refuses the move. If it is itself a one-building mover, M3 settles the two together; if not, the part falls back to its layout slot. Valid and deterministic. It is not a defect, and I would not change the layout to know about wireframes in this round.

File: C:\Users\DavidEngelhart\repos\termpolis\.superpowers\sdd\2026-11-17-lumopolis-5-spec-conformance\round6c-rereview.md
