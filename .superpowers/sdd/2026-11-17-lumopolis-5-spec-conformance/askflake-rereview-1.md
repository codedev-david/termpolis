# ASKFLAKE re-review, fix round 1 (b14ae802..3e7fdaa6)

## Finding Verdicts

- **I1. No WebGL at all: card stays blurred** - ADDRESSED. WorldView.tsx:148 `const solid = software || !webgl`, with `webgl = webglFound && !glGone` (:146 area). Card (:1057) and legend (:988) both take `solid`. A GPU user who picks the 2D map has `webgl` true and `software` false, so keeps glass. Test: WorldView.test.tsx "with no WebGL at all ..." covers both the no-WebGL case and the picked-2D GPU case. Ran WorldView.test.tsx alone: 132 passed.
- **I2. Open building's flow dots count as `'moving'`** - ADDRESSED. threeRenderer.ts:2802 sets `flowing` instead of `moving`; `looping = flowing || (...)` at :2813 area; the return at :2907 gives `'looping'` when `moving` is false. Floor ease still sets `moving` (:2789). `flowing` is false under reduced motion, as before. Test: threeRenderer.demand.test.ts counts at most 1600/SOFTWARE_LOOP_MS+1 frames in software with a building open, 100 of 100 on a GPU, and every frame for a held key, drag, hover and flight. Ran demand test alone: 29 passed.
- **M1. Opening turn loses wall-clock speed in software** - ADDRESSED. threeRenderer.ts `controls.update(dt)`. In this three version `getAutoRotationAngle(dt)` returns `2π/60·speed·dt`, which at dt=1/60 equals the old `2π/60/60·speed`, so GPU users at 60 fps see no change. Damping ignores the argument. dt is capped at MAX_FRAME_DT 0.25, above the 0.1 s software step. Test asserts the azimuth after 1.6 s on SwiftShader and GeForce.
- **M2. Other bare `animate-pulse`** - ADDRESSED. CloneDialog.tsx, DesignStart.tsx (two), WorldAsk.tsx mic now `motion-safe:animate-pulse`. Grep of `src/renderer/src/components/World` finds no bare `animate-pulse` left. Tests pin the class token in WorldAsk, WorldHome (clone bar, design mic, Drafting status).

## New Breakage in the Fix Diff

None Critical or Important.

- Minor: `solid` is now true whenever WebGL is missing, including the brief startup window before a later focus recheck finds WebGL. The panels flip to glass when the 3D map appears. This is harmless and matches the design.
- Minor (process): `askflake-report.md` has no "Fix round 1" section (119 lines, no heading). The fix report named in the request is absent, so the implementer's test and coverage claims for this round (including 100% Lumopolis coverage) are unverified here. The two covering files pass when run alone. I did not run coverage.

## Constraint Checks

- Hardware GPU on the 3D map: no change. `software` false and `webgl` true give `solid` false; `flowing` only moves a frame between two states that both draw every frame on a GPU; `update(dt)` equals the old angle at 60 fps.
- Input-driven redraws stay at full rate: the demand test covers a held key, drag (pointerdown and each move), hover and a flight, each drawn on the next frame in software.
- ES2020: nothing new beyond ternaries and `||`.
- New user-visible text: none. Only class names changed; "Drafting your design...", "Cloning" and the mic labels are unchanged.

## Out-of-Scope Observations

- Running the full e2e on all three OSes before merge is still recommended (carried over from the first review).

## Verdict

**Fix round:** All findings addressed, no new Critical/Important breakage. Counts: Critical 0, Important 0, Minor 2 (both noted above, neither blocking).
