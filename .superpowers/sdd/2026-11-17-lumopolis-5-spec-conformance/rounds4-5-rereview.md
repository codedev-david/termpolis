# Re-review: Round 4 and Round 5 (c0b23bcd..cbfd3ba2)

Verdict: needs fixes. Critical 0, Important 2, Minor 5.

Method: read the diff, the rounds2-3 review, the report's Round 4/5 sections, then planOverlay.ts, layout.ts (layoutWorld, placeBuilding), compile.ts (the overlay call), worldHost.ts (Re-layout), label.ts and batching.ts. Read-only; test suites not re-run.

## 1. Earlier findings: fixed or not

| Finding | Fixed? | Note |
|---|---|---|
| I1 retry cost | Yes, with caveats (see M1, M2 below) | Timeout is no longer retried, a quick null costs 0 tokens, one log line per retry. |
| M1 type-only cap | Yes | 20,000 cap on both regexes. Still linear: a braced list stops at the next `{`/`}`, so an unclosed `import type {` scans only to the next brace. |
| M2 `export type *` | Yes | `\*(?:\s+as\s+[\w$]+)?`. `export type A = x * y from` cannot match (the alternative needs `*` right after `type`). |
| M3 round dropped | Yes | designPatch keeps `round`; viewer treats `round === undefined` as "keep the view". A real Re-layout always carries a round (host sets `(stored.round ?? 0) + 1`), so the new rule cannot hide one. |
| M4 splitGroups scope | Yes | Applied to the prose after both block cuts. The prompt now says "one marker per bracket". |
| M5 far-tier names | Yes | `buildingNamesShown(id, tier, districtOf)` follows `ownTier`; the budget is ranked among the named parts. Identical to the old behaviour at nearer tiers. |
| M7 spoken pauses | Yes | Bold-only lines paused; empty items skipped (number skipped too, matching the screen). |
| M8 card wording | Yes for the wording and for proposal edges | `edgeFromCode` now returns "Not described yet." unless the edge is in `doc.edges`. One latent hole: see M5 below. |

## 2. Round 4 (planOverlay.ts `holdPlannedSpots`, lines 37-55)

Checked and correct:
- No previous doc / previous with no link: `was` and `link` are undefined, `wireAt` empty, `prevDistrict` empty. `prevDistrict.get(before)` is undefined and never equals a district id, so nothing is held. Layout stands. OK.
- Re-layout: the host passes `previous` with `layout.positions = {}`, so `at` and `held` are undefined everywhere. Matched parts are laid out like any other, and the missing wireframes are re-placed by the existing code. OK.
- Id change with files (old id gone, new id new): `at` is undefined (the part was matched before, not in `missing`), the second branch fires through `!districtOf.has(before)` and keeps the old spot. OK.
- Part matched to a still-standing building, or a building that switches districts: keeps its own layout spot. OK. The wireframe is gone because the part is no longer in `rec.missing`, so no wireframe is left behind in any branch.
- Two parts: each wireframe has its own spot and each `matched` entry maps to one building (reconcile marks a building `used`), so two parts cannot claim the same wireframe spot.

### Important

#### I1. A part built from a wireframe that stood on the ring or in another district keeps that spot, detached from its own district
- File: src/main/world/planOverlay.ts:52 (first branch has no district test) and :53 (the second branch then holds it forever, because its district test compares the building's district with itself).
- Scenario: the design has "Payments" with no code district of that name, so the wireframe sits on the ring (`districtId === ''`, ring radius far + 20). The person builds it. The new building belongs to a code district (say `src`) whose platform is at the centre. Line 52 puts the building at the ring spot. Every later compile: `prevDistrict.get(before) === districtOf.get(bid)` is true, so it is held at the ring again (and layoutWorld's own "keep only if within radius + tolerance" rule is overridden). From far away the district group is hidden and the `src` slab stands for its members, but the slab does not cover a building 20+ units outside the district. The solid building vanishes from the districts tier exactly when it "turns solid"; the e2e only checks within one footprint of the wireframe at the building's tier, not the far view. The same happens, milder, when the wireframe stood in district A by name match and the built building lands in district B. The report lists the ring case as a deliberately tested behaviour, but nothing in §5.12 item 3 asks for a building to leave its district.
- Fix: take the wireframe spot only when it lies inside the building's own district (distance from the district centre `<= districtRadius(n) + MOVED_TOLERANCE`, the test layoutWorld already uses); otherwise fall back to the layout spot. Apply the same test to `held` so a stale off-district spot is dropped on the next compile. Add tests for a ring wireframe and a wireframe in another district.

#### I2. A held or taken spot is not reserved in the layout, so a second building can stand on it
- File: src/main/world/planOverlay.ts:52-53 with src/main/world/layout.ts:150-160 (`placeBuilding` with `taken` built from code buildings only).
- Scenario: wireframe W stands at spot S in district D. A later compile adds a new code building X to D (a file group the person added); `layoutWorld` places X avoiding code buildings only, so it can land within MIN_SIBLING_GAP (6) of S (a wireframe spot is chosen at the first clear spiral index, the same small indexes X's spiral tries first). Then the part for W is built as another new building B: line 52 moves B onto S, on top of X. The same applies to `held` in the id-change branch: the freed old spot may have been given to a new neighbour in the same compile. The two solid boxes overlap. This is rare per compile but it needs only one coincidence, and nothing resolves it afterwards (the spot is then held on every compile).
- Fix: after choosing `at` or `held`, test it against the other buildings' positions in `positions` (excluding `bid`) with the `clear` rule (export it from layout.ts, gap MIN_SIBLING_GAP); on a clash keep the layout spot. Add a unit test where a new sibling sits on the wireframe's spot.

### Minor

#### M3. The previous link is not checked against the current plan
- planOverlay.ts:38-43. `link` is the first proposal with a `reconcile`, whatever design it came from. If the person re-links the project to a different design world, plan ids that happen to equal old ids (ids come from part names) pick up the old design's wireframe spots and `was.matched` entries.
- Fix: only use `link` when `link.id === plan.projectKey` (the proposal id is set from it) or `reconcile.planAt` is for the same plan; pass `plan.projectKey` into `holdPlannedSpots`.

## 3. I1 30 s rule (label.ts:527-538, 563-582)

Token counting and retry logic are correct for the cases listed:
- raw null at >= 30 s: counted (prompt only), failed `'timeout'`, no retry. In a split batch, any timed-out half makes the whole batch `'timeout'` (line 573), so no retry. Correct.
- raw null fast (no agent, consent, quota, throw): 0 tokens, one retry, one warn line. Correct.
- reply that is prose: counted both calls, retried once. Matches the stated intent.
- Retry is bounded to one extra pass (`labelWithRetry` calls `labelBatch` once more and does not loop). Tokens of both calls are summed. The warn line fires only on the retry path.

### Minor

#### M1. Elapsed time uses the wall clock
- label.ts:527 (`deps.now ?? Date.now`), worldHost passes its `now` (Date.now in production).
- Scenario: the laptop sleeps or the clock is adjusted while a call is in flight. A call that failed quickly after waking can read as >= 30 s: no retry, and its prompt tokens count as spend. The reverse (a backward jump) makes a real timeout look quick: a second 120 s call and 0 tokens. Both only affect an edge, and a laptop that sleeps mid-label is common.
- Fix: default to a monotonic clock (`performance.now()`), keeping the injectable `now` for tests.

#### M2. A failure between about 3 s and 30 s costs 0 tokens although a model ran
- label.ts:535-538. The Claude CLI cold start is several seconds here; a rate-limit or auth error that the CLI returns after 5-25 s reached a model process but is counted as 0 tokens and retried (hitting the same limit). The retry is cheap, but the "tokens show spend" figure undercounts and the doubled call is pointless for a quota error.
- Fix (optional): have main's `llm` return a reason for "no model / quota" so labelBatch can skip the retry; otherwise note the threshold's blind spot (the report already does for 30 s+).

## 4. New problems from these commits

#### M4. After a timed-out first half the second half is still called
- label.ts:565-573 (`labelHalves` runs `a` then `b` unconditionally). A district of 3+ buildings that times out on half `a` (120 s) then spends up to another 120 s on `b` before the batch is finally marked `'timeout'`. Pre-existing shape, but the new "timeout means the model is slow" rule suggests skipping `b` when `a.failed === 'timeout'`. Fix: return early after `a` times out.

#### M5. `edgeFromCode` still says "From the code:" for a design world's own edges
- src/shared/world/cardFacts.ts:50 (`doc.edges.some(...)` is true for every edge of a design world, since designPatch pushes `addEdge` into `doc.edges`, designPatch.ts:244). A design edge whose `how` is empty (hand-written or older doc) is shown as code evidence. Latent today because designPatch always sets one `how` claim; the report lists it as open.
- Fix: gate on the doc being a code world (a design world has no `sourceRevision.head`, or a world kind flag) or on the edge's `claims` being non-empty.

## 5. Tests and evidence

- The Round 4 unit tests cover the listed branches, including the no-previous and Re-layout cases, but none places a wireframe off its building's district (I1) or puts a sibling on the wireframe's spot (I2); the e2e checks only the near-tier distance to the wireframe.
- The 30 s rule is pinned with an injected clock; there is no test with a clock that jumps backward (M1) or one that exercises `labelHalves` with a timed-out first half and a healthy second (M4).
- CI note: the headroomReminders failure on attempt 1 is a wall-clock ratio test outside Lumopolis, as the report says.
