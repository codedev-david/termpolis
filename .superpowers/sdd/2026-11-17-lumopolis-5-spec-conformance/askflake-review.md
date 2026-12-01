# ASKFLAKE review: b14ae802 (t22/askflake, base 23977fb8)

## Spec Compliance

- ❌ Issues found:
  - The fix does not reach users who have no WebGL at all. In Electron 43 that is the usual result of a blocklisted GPU or `disableHardwareAcceleration`. Their card is still blurred over a page composited in software. See I1.
  - One endless motion, the flow dots of an opened building, is still drawn every frame in software. See I2.
- ✅ Root cause, not a symptom fix: the 30 s poll is unchanged, no retry was added, and the fix is in product code.
- ✅ Diagnosis is supported. The phase probe isolates the blur:
  - Phase B (one pulse, blur on): 100% CPU, powershell starts in 2.1-2.8 s.
  - Phase C (same pulse, blur off): 2-4% CPU, 0.4-0.5 s.
  - Quiet controls before and after (A and G): 3-4% CPU.
  - The baseline 0abe6cab showed the same spread under the same instrumentation, so batch 2 (PRC/AGT) is ruled out.
  - Run 45371037343's spec time (71.9 s against 28.5 s) fits a runner that was CPU-bound.
  - The soak (45389944399, 6 copies on Windows) shows 6b passing on the first try in 1.4-3.2 s.
- ✅ Opaque card and legend only in software:
  - The card's opaque rule applies only under the `data-solid` attribute (WorldCard.tsx:103, :148).
  - The legend's override is spread only when `solid` is true (WorldLegend.tsx:213).
  - `solid` comes from `v.drawn().software`, when the viewer is made and again when its context is restored (WorldView.tsx:263, :269).
- ✅ The Thinking pulse stops under reduced motion: `motion-safe:animate-pulse` (WorldAsk.tsx:35), and the test pins that the bare class is gone (WorldAsk.test.tsx:445-446).
- ✅ Hardware-GPU users see no change. With `software` false:
  - The skip at threeRenderer.ts:253 never fires.
  - A `'looping'` frame resets `idleLeft` exactly as `'moving'` did (threeRenderer.ts:268).
  - The opening turn gives the same keep-drawing result as `controls.update()` returned before (threeRenderer.ts:2871-2872, :352).
  - The card CSS and the legend style are byte-identical without `solid`.
  - The only change a GPU user sees is the intended one: the pulse stops under reduced motion.
- ✅ Software detection cannot misfire on a real GPU:
  - `softwareRenderer` (viewMath.ts:415-417) matches only `swiftshader|llvmpipe|softpipe|lavapipe|basic render|software`. No shipping GPU name contains these.
  - A masked or missing name (`WebKit WebGL`, null) counts as a GPU, the safe default.
  - Tests cover NVIDIA, Intel, Apple M2 and Mali names (viewMath.test.ts).
- ✅ Input is never throttled. I checked each input path:
  - `wake()` sets `changed` for every wake from outside a frame (threeRenderer.ts:230).
  - A changed frame bypasses the 100 ms skip (threeRenderer.ts:253).
  - Every input wakes the loop: controls start/change/end (threeRenderer.ts:605-607), the wheel (threeRenderer.ts:617), hover (`setHovered`, threeRenderer.ts:2997), resize and panels.
  - Held keys (threeRenderer.ts:2781), flights (threeRenderer.ts:2787) and damping glides (threeRenderer.ts:2872, `turning` is false once a hand ends the turn) return `'moving'`, so they draw every frame.
  - The `drawing` guard keeps the controls' own `change` event, fired inside `controls.update()`, from counting as a change. Without it the opening turn could never be throttled.
  - Tested: threeRenderer.demand.test.ts ("a change is drawn on the next frame", "a motion that ends (a flight)").
- ✅ ES2020: the new code uses only `RegExp.test`, spread and ternaries. No `.at`, `findLast`, `replaceAll` or `Intl.Segmenter`.
- ✅ No new user-visible text. "Thinking…" is unchanged, and the new strings are comments and CSS.
- ⚠️ Cannot verify from the diff:
  - 100% Lumopolis coverage is the implementer's claim (54 files, 1287 tests). I did not re-run it.
  - The confirmation soak ran on windows-latest only. The 100 ms software loop changes frame cadence for every SwiftShader e2e on all three OSes (world-visual, world-responsive, lumopolis-openers/sources/private-repos). Recommendation: one full e2e run on Linux, macOS and Windows before this merges.

## Strengths

- The investigation is careful: phases A-G each change one variable (blur on or off, pulse, 3D loop) with quiet controls before and after. The decisive B/C pair holds the animation constant and toggles only the blur.
- The fix is aimed at the real cost, compositor blur in software, and is not a CI workaround. It keeps glass wherever a GPU draws the map.
- `software` is read again when a lost context comes back (threeRenderer.ts:184), and WorldView follows it (WorldView.tsx:263). The restore-onto-a-GPU case is tested in both layers.
- The `FrameMotion` three-state return (threeRenderer.ts:130, :352) is a clean way to tell "ends" from "loops forever". The wall clock keeps rings and packets at their speed (ring test: 1.6 s at 0.8 rad/s, threeRenderer.demand.test.ts).
- The harness extension (threeHarness.ts getContext/getExtension) covers both the unmasked name and the RENDERER fallback.

## Issues

### Critical (Must Fix)

None.

### Important (Should Fix)

**I1. With no WebGL at all, the card stays blurred over a page composited in software.**
- Where: WorldView.tsx:269 and :263; viewer created only under `if (!webgl) return` (WorldView.tsx ~533); card rendered with no WebGL guard (WorldView.tsx:314).
- What's wrong:
  - `solid` is set only from the 3D viewer, and that viewer is created only when WebGL exists.
  - The production app does not pass `--enable-unsafe-swiftshader`. I checked src/main/index.ts:102-108 and gpuPolicy.ts: only the e2e specs add it.
  - Recent Chromium has dropped the automatic SwiftShader fallback for WebGL. So in Electron 43 a blocklisted GPU, `app.disableHardwareAcceleration()` (gpuPolicy's escape hatch) or Linux `--disable-gpu` usually gives no WebGL: the 2D map shows, with the page composited in software.
  - The card can still open there (WorldView.tsx:314), still has `backdrop-filter: blur(10px)`, and the Thinking pulse still runs for every user who has not turned on reduced motion. That is the same pairing phase B measured at 100% CPU.
- Why it matters:
  - The commit message and the report name "a blocklisted GPU" as covered. For most such machines it is not.
  - The binding constraint asks that the fix cover real software-rendering users, not only CI.
- Fix: draw the panels solid when WebGL is missing, e.g. `solid={software || !webgl}`, where `webgl` is `webglFound && !glGone`, not `map2d`.
  - A GPU user who picks the 2D map keeps glass, and GPU users are not otherwise affected, because they have WebGL.
  - Add a WorldView test with `h.webgl = false` and a card open.
  - Optional check: the world-platform spec's no-GPU record (`gl: none`) confirms which machines take this path.

**I2. An opened building's flow dots are an endless motion but still count as `'moving'`, so in software they draw every frame.**
- Where: threeRenderer.ts:2802, `if (on && !reduced) moving = true // its flow dots run up the open building`.
- What's wrong:
  - The dots loop (`(t + mdt * 0.35) % 1`, threeRenderer.ts:2806) for as long as the building is open, but they are not in the `looping` set at threeRenderer.ts:304.
  - With a building opened, which is exactly when its card is up and an Ask about it is likely, a software-drawn map runs at full screen rate indefinitely.
  - Phase E measured that loop at 45-60% system CPU even with the blur off.
- Why it matters:
  - The brief requires the map's repeating animations to be drawn every 100 ms in software.
  - The commit message claims "a city whose only motion is the looping one draws a frame every 100 ms". That is false while any building is open.
- Fix: set a `flowing` flag at line 2802 instead of `moving`, and add it to `looping` (or to the return at :352).
  - The floors' ease at :2793 stays `moving`, because it ends.
  - Add a demand test: explode a building on SWIFTSHADER, let the floors settle, then expect at most `1600 / SOFTWARE_LOOP_MS + 1` frames over 1600 ms.

### Minor (Nice to Have)

**M1. The opening turn does not keep its wall-clock speed in software.**
- Where: threeRenderer.ts:2872 calls `controls.update()` with no delta.
- What's wrong:
  - three's OrbitControls then turns a fixed angle per call (node_modules/three/examples/jsm/controls/OrbitControls.js:481-491, `2π/60/60 * autoRotateSpeed`).
  - At the 100 ms pace the opening turn runs at about 1/6 of its speed.
  - This contradicts the report's "the looping motions keep their wall-clock speed". The test ("the opening turn alone loops", threeRenderer.demand.test.ts) counts frames only, so it misses this.
- Fix: `controls.update(dt)`. At 60 fps, `(2π/60·s)·dt` equals the old per-call angle, so GPU users see no change; `dt` is already capped by `frameStep`. Damping does not use the argument. Add an assertion on the camera angle in the software case.

**M2. Other endless pulses in Lumopolis are still a bare `animate-pulse`.**
- Where: WorldAsk.tsx:380 (mic while transcribing), DesignStart.tsx:84 and :92 ("Drafting your design…"), CloneDialog.tsx:119.
- The commit's own rule, "an endless pulse is a motion like any other" (WorldAsk.test.tsx:444), applies to these too.
- They are cheap now that the panels are solid in software, so this is consistency only. The fix is `motion-safe:` on each.

## Assessment

**Task quality:** Needs fixes

**Reasoning:** The diagnosis is well evidenced and the 3D-software path is fixed correctly: hardware users see no change, detection is conservative, and input-driven frames are never held back. Two gaps remain. The panels stay blurred for users with no WebGL (I1), the common case for a blocklisted GPU in current Electron. An opened building's flow dots escape the 100 ms throttle (I2). Both are small changes with clear tests.
