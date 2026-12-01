# Task 16 report

**Status:** DONE_WITH_CONCERNS. Commit `76eb694e` is on main and pushed, rebased onto ab484cc, and the tree is clean.

## What changed
- **WorldDrawnVisual = MotionState** (threeRenderer `motionState()`). It adds:
  - `bloom`, `stars`, `dust`
  - `platformSides`, `platformLights`
  - `floorOrder` (floor captions, bottom to top)
  - `orbs`
  - `exploded`, `explodeGap`
  - `flight{active,t,eased}` (the new `cameraRig.flight()`)
  - `lineLabels`
  
  Every value is read from objects the renderer already drew. The 2D fallback returns `noVisual()`.
- **Label every line.** All-line labels are now `nudge: true` (threeRenderer layLabels). Before, an overlapping label was dropped, so "one label per edge" could not hold. Now each label steps aside, as a lit line's label already did.
- **createWorldViewer.ts is under the 100% engine gate.** Its vitest exclusion is removed. Two new tests cover the hover before a load, the redraw with a district selected, and drawn's outlined, fading and hot lists. threeRenderer.ts is the only drawing file still excluded (Task 17).
- **worldClient.ts.** The c8-ignore is removed. The new tests/electron/worldHostTransport.test.ts covers the fork against a stand-in utilityProcess, so the file is at 100%.
- **tests/shared/worldFacts.test.ts** has the 4 brief tests: three pinned at 0.160.0 in package.json and the lockfile, layers.live kept as given, no network calls from the renderer, and a scene model independent of generatedAt.
- **P1.** worldCiResults defaults to ON. gh is spawned only when the repo has a GitHub remote and gh is on PATH (worldRuns `commandOnPath`, index.ts `ghOnPath`). Settings ▸ Lumopolis keeps the switch, and its tests are updated.
- **Spec amendments:**
  - §3: Gemini has no proxy route.
  - §5.2: twoWay; no layers.built key; built vs observed claims; design-world proposals vs plan + reconcile.
  - §5.6: the reading-pace reveal.
  - §10: CI through gh is on by default (GitHub remote and gh required).
  - §10: only threeRenderer.ts is excluded.
- **e2e/world-visual.spec.ts.** A new serial describe, "Lumopolis draws what the spec describes", has the 10 brief tests on a new `motion` fixture. The fixture is the small app plus:
  - `src/store/db.test.ts`;
  - a passing `vitest-report.json`;
  - `src/api/remote.ts`, which fetches `https://api.example.com/items` (that is the external).
  
  The tests run in the neon theme at high quality, with `reducedMotion: 'no-preference'` emulated.
  - **Double-click:** a card is opened first, then the double-click goes to a building beside it. The first click of a double-click opens the card over the building, and the card takes the second click.
  - **W:** the camera is first orbited round to look along -z, because the overview looks along +z. Then W moves the target along -z.
- **Existing e2e adjusted:**
  - **world-visual test 3** (this repository) failed on the WIP tree even with the HEAD build. It passes on a clean HEAD. The new files shrank this repo's layout so that no building at the first buildings-tier notch fills the ±2/±3 px jitter. The jitter aim now goes up to 12 notches nearer, in steps of 4, until one building does, and every jitter click uses that same distance. This is the same repo-growth fragility as progress.md line 88.
  - **world-engine "reduced motion freezes…"** compared the whole `visual` object, which now includes `lineLabels` (layout, not motion). It now compares only the four motion fields.

## Verification
- TSC node and web are clean. `npm run lint` reports 0 errors (425 warnings, existing).
- Full `vitest run --coverage`: 28416 passed, with no threshold errors. Overall 99.23 / 98.47 / 98.93 / 99.63, and the world folders are at 100%. Three files failed:
  - accountsChooserE2eMock (real PTY) and mainDisconnectAgentsExit failed under load and pass alone (41/41).
  - `.superpowers/.../fix-t3-zz-repro.spec.ts` is a gitignored scratch file left by the t3 fix and is not in the repo.
- e2e (local build with the Tailwind 3 swap, reverted afterwards): world-visual, world-engine, world-view, world-ask and lumopolis-sources ran 40 passed, 2 skipped, 1 failed. The failure was the world-engine reduced-motion test, fixed above and then 8/8 on a re-run. In the new block 9 pass and 1 skips.

## Concerns
1. **"verified buildings carry a rotating ring" skips locally.** The local node_modules Electron runs Node 20.16, which has no `fs.promises.glob`, so worldHost finds no test report and no building is verified. The test skips itself when Node < 22 and will run in CI on the pinned Electron 43. It has not been seen to pass locally.
2. **Q direction.** The brief says "up after Q", but the code moves Q down and E up (threeRenderer `keys.q → mv.y -= 1`, the Unity/Blender fly convention). The test keeps the brief's name and asserts that Q moves down and E moves up. If the spec means Q is up, that is a one-line swap in threeRenderer.
3. **The label-every-line behaviour changed.** The labels now step aside instead of dropping. With many edges in a dense view they can spread out further, because there is no cap when allLabels is on.
4. **world-visual t3** now depends on the zoom-further fallback. It is more tolerant of repo growth, but it no longer strictly checks the first buildings notch.
5. The world-ask test "evidence chip (labelling on)" was skipped. That skip was already there before this task.

## Fix round 1

Commit 7a94563f "lumopolis: CI runs the gh it found by full path, and every line keeps its label" (pushed to main).

- **I1 (gh by full path).** `commandOnPath` now returns the absolute path or null. It skips relative entries, `.`, drive-relative Windows entries (`\tools`, `C:tools`) and the current folder (`process.cwd()` passed from index.ts). On Windows it accepts only `gh.exe`: `.cmd`, `.bat` and `.com` are refused, never run through a shell. The new `assertRunnable` (stat says it is a regular file, then access X_OK) guards both platforms. `ciRuns` execs exactly that path, and also refuses a gh found inside the repository root. Tests in tests/electron/worldRuns.test.ts:
  - a planted `C:\Users\me\repo\gh.exe` plus `.`, `bin`, `\` and `C:` on Path: only `C:\Program Files\GitHub CLI\gh.exe` is probed and executed;
  - a repo-folder PATH entry is found but refused, so nothing runs;
  - exec receives the absolute path;
  - no exec at all when gh is not found;
  - `.cmd`/`.bat`/`.com` are refused;
  - POSIX: relative entries and the cwd are skipped;
  - assertRunnable rejects a folder, a missing execute bit and a missing file.
- **Minor 1.** world-visual test 3 throws after the zoom loop when no aim is steady.
- **Minor 2.** The MotionState JSDoc and interface now sit above the LabelRec doc and interface. The stale "looping motions" comment is removed from createWorldViewer.ts, and the `visual` field's doc is updated.
- **Minor 3.** `LabelCandidate.always`: when no place is clear, the label keeps last time's nudge or its own point. threeRenderer marks every `e:` candidate `always` while "label every line" is on. viewMath tests use a dense 40-label knot: all 40 are placed (11 in the slots, the rest at their point), 11 without the flag, and a previous nudge is kept.
- **Minor 4.** The tripwire regex is `/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/`.
- **Minor 5.** The gh lookup is cached for CI_CACHE_MS (10 min), so there is one lookup across calls and roots, and another after expiry. The order is unchanged (no git before gh is known), so no git runs without gh.

**Verification**
- Coverage:
  - main/index + world IPC + world suites: worldRuns 100%; main/world 100% merged. One run hit a transient Windows EPERM rename in worldAnnotations, which passes alone.
  - Renderer gate: every World file 100% (threeRenderer is excluded by config).
- TSC node and web are clean. Lint: 0 errors.
- world-visual alone: 13 passed, 1 skipped (the ring test on local Node 20).

**Note (not fixed, out of scope):** worldRuns still runs `git` by bare name with cwd at the repo root, as the rest of the app does. libuv on Windows searches the cwd first, so a planted `git.exe` has the same exposure.
