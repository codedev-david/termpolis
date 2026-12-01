# CI diagnosis: world-responsive M8 on e2e-lumopolis-macos (run 45269199376, b44d7718)

## Verdict
**Test bug (CI budget), not a product bug.** Confidence about 75%.

M8 hard-codes 5120x2880 from `VIEWPORTS`. It ignores `RUN`, so it ignores `RESPONSIVE_REDUCED=1`, which is the
macOS job's flag for "no software-rendered big screens". On the 3-vCPU macOS VM, SwiftShader draws Lumopolis
continuously at 5120x2880, so the second ask took longer than the test's 135 s wait. The answer, with the
correct locked note, appeared only after the wait ran out. Real Macs at 5K draw on the GPU, so users should not
see this. The mac job's 4K-class run was never budgeted for this.

## Evidence
- The failure is not the note. Line 1027 waits for `world-answer` or a Retry alert, and that wait timed out
  (135000 ms, "element(s) not found"). It failed the same way on the first try and on the retry.
- The 768x1024 half passed on macOS:
  - Trace (retry1): Enter at t=983.2, answer at t=989.9 (6.7 s). The note and audit passed.
  - `app-answer-locked-768x1024-default.png` was uploaded.
  - So the locked-memory path, the note and the mock agent all work on macOS.
- The 5120x2880 half: Enter at t=1002.8, timeout at t=1137.8.
  - The error-context page snapshot, taken at the failure, shows the answer panel "Answer to: How does the memory
    search work?" with "Answered without project memory (memory is locked)." and the token footer.
  - So the ask succeeded with the right reason, just after the deadline.
  - The 'locked' reason (not 'timeout') shows that the primer finished inside its own 10 s bound and returned
    'locked'. That rules out a lock-detection difference on macOS.
- The same test passed elsewhere:
  - Run 45269199376: Linux e2e-full (4) in 1.5m (its `app-answer-locked-5120x2880-default.png` is in
    playwright-traces-full-4); Windows e2e-windows (4) in 1.4m.
  - Run 45259249414: Linux passed in 1.2m. Windows shard 4 skipped it after an earlier failure, and the macOS
    Lumopolis job was cancelled. So this was M8's first real macOS run.
- Renderer: `lumopolis-shots/renderer.json` shows macOS on `SwiftShader Device (LLVM 10.0.0)` (software). The
  workflow says so itself: `.github/workflows/test.yml:789-796` uses `RESPONSIVE_REDUCED: '1'` because "the
  software-rendered 4K run would not fit the job's time". `layoutAudit.ts:315`: REDUCED = 1280x800@2x and
  1440x900@2x only.
- Ask times compared (macOS traces):
  - Unlocked asks at 1280x800@2x and 1440x900@2x: 1.3 to 1.6 s.
  - Locked at 768x1024: 6.7 s.
  - Locked at 5120x2880: more than 135 s.
- `threeRenderer.ts:2362-2378`: the loop draws every frame through the EffectComposer
  (`threeRenderer.ts:502`), whether or not anything changed. At 5120x2880 (pane 1952 px wide, uiScale above 1)
  on software GL, that holds the VM's CPUs. The main process, world host, memory host and the spawned mock agent
  all share those CPUs.
- The test has no slack. `ASK_MS = 15_000 + 3 * 10_000 + 90_000` (`world-responsive.spec.ts:1023`) is exactly
  the runner's worst case (`askRunner.ts` get 15 s, three 10 s prep steps, exec 90 s). Every step can stay inside
  its own bound and the total still pass 135 s once IPC and the React commit are added, which is what happened.
- Ruled out:
  - A product branch difference: the main ask path (`world/ipc.ts:313`, `askRunner.ts:114-197`) does not touch
    the renderer or the viewport.
  - Off-screen placement: the answer was in the DOM, and the locator failed on "not found", not on "hidden".
  - A selector difference: the same selector matched at 768x1024 seconds earlier.

## Not proven
- There is no app log artifact. So it is not known whether the main process ran close to its bounds or the
  renderer was too starved to commit the answer. Both come from the same CPU starvation.
- A local repro was not run. This Windows laptop renders on the GPU, and the test already passed here, so it
  would not reproduce the macOS VM.

## Root cause (file:line)
`e2e/world-responsive.spec.ts:996`:

```ts
const sizes = VIEWPORTS.filter((v) => v.name === '768x1024' || v.name === '5120x2880')
```

This always includes 5120x2880, even in the reduced macOS run. Line 1023 adds to it: the zero-slack `ASK_MS`.

## Proposed minimal fix (test only)
1. In a reduced run, swap the big size for the reduced run's largest size:

   ```ts
   const big = process.env.RESPONSIVE_REDUCED === '1' ? '1440x900@2x' : '5120x2880'
   const sizes = VIEWPORTS.filter((v) => v.name === '768x1024' || v.name === big)
   ```

   Linux and Windows still check 5120x2880. Update the test title and header comment ("5120x2880, or 1440x900@2x
   on the reduced macOS run"), and the shot names follow `v.name`.
2. Optional: give the test's wait slack beyond the runner's own bound, for example
   `const ASK_MS = 15_000 + 3 * 10_000 + 90_000 + 30_000`, so IPC and the commit on a loaded runner do not decide
   the result. Step 1 alone should make macOS green.

## Product follow-up (not this bug)
The 3D loop redraws every frame even when nothing moves. That costs CPU and battery on any machine. Drawing only
on demand would help there, but it is a separate performance item and not needed for this failure.
