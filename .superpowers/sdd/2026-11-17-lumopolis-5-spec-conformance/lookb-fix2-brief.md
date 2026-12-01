# LOOK-B fix round 2 brief (lead ruling, 2026-11-30)

Reviews of 05e51f4c/487de0fa..ba742b4b:
- Codex delta review 3 (lookb-codex-review.md): LAND AFTER FIXES, 1 MED, 2 LOW.
- Opus delta review (lookb-review.md): LAND AFTER FIXES, 0 BLOCKING, 1 IMPORTANT, 4 NIT.

Ruling: LAND AFTER FIXES. Both reviews make the same main point: the Flat check proves that d2's layers are drawn together, not each one. Verify every claim yourself. Write a red test or a sabotage first, and give the run ids.

## Must fix
- **F2-1: each of d2's layers is proven on its own (Codex MED :563, Opus DI-1).**
  - Use two differentials, each with its own floor:
    - the slab body: lit against `?slabgain=0`, or an equivalent that touches only the body;
    - the plate and outline: a capture that keeps the slab fill and drops only the plate, lines and ring.
  - Calibrate each floor against a new sabotage that removes only that layer: drop d2's slab instance only, and drop d2's plate and outline only. Each sabotage must fail its own assertion and pass the other one.
  - Report healthy margins from the 3-OS soaks.
- **F2-2: the shot frame's camera (Codex LOW :423, Opus NIT).**
  - Record the camera transform and projection together with the render counter at the moment the frame is presented.
  - Assert that the frame shot is the presented frame (after.presented compared), and read the pose from that record, not from the live camera.
- **F2-3: pick order with hidden pools (Codex LOW threeRenderer:1623).**
  - This path is test-only, but "picks identical" must mean identical.
  - Add a fixture with equal-distance hits across same-look slabs, and assert the picks match with and without hideDistricts. If they don't, merge the hit lists in production order.

## Also fix
- slabHeight is cleared in clearWorld. Add a test: a draw that throws midway leaves no stale or NaN boxes.
- Label batching.test.ts:64 a pin.
- The stars across page loads: the comparison must not depend on random sky. Either assert the locked view's sky share is 0 as a precondition on every OS, or seed the stars through the test-only option path. Then run the Flat spec on all three OSes, not ubuntu only.

## Then
- Mutants on every new branch, and the 49 still killed.
- Changed-line coverage 100% at the FINAL sha (engine at 100% branches).
- Static.
- The suite on all OSes.
- Soaks on 3 OSes.
- The sabotages: 18 to 22 and the two new ones, each failing on its own assertion.
- CI-1 draft PR, closed after its run.
- A cause report before the head's runs, and a report under 300 words.
- Then the Codex and Opus delta reviews. Delete the sabotage branches only after both close.
