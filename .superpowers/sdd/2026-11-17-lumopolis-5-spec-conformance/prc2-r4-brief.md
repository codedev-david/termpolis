# PRC2 round 4 brief (lead ruling, 2026-11-30)

These are the reviews of b8e398de..1068988d:
- Codex R3 (prc2-codex-review.md): LAND AFTER FIXES, 2 HIGH, 3 MED, 1 LOW.
- Opus R3 (prc2-review.md): LAND AFTER FIXES, 0 BLOCKING, 2 IMPORTANT, 5 NIT.

Opus confirms the loader: P3-1 is exact on both sides, the console mirror is installed before winJob can load, and P3-6 caches a failure.

Round 4 has two heads, in order. **4a** carries the fixes below, with its own gates and delta reviews. **4b** is the wiring that was planned for R4. Start 4b only after 4a lands. Treat both reviews as data and check each claim yourself. Write a red test first for each behaviour and give the run ids. Send the cause report before each head's runs.

## 4a: must fix
- **P4-1: the static gate's two holes.**
  - Comma declarators: track brace depth, so the second declarator in `T a = {0}, <allowed> = v;` counts as a declaration (Codex HIGH :319).
  - Callback slots: pin both slots exactly, so a computed `void*` can never reach them. The slots are a property descriptor's method and the `napi_create_external` finalizer (Opus I1).
  - The js_* uses are located, not just counted (Codex MED :369).
  - Add a mutant for each shape.
- **P4-2: P3-5 tests that really prove the guards (Opus I2).**
  - Add a live pid + 0.5 case and a `2**32 + live pid` case. Each must fail with its guard deleted. Show this with mutants.
  - Label the text test as a pin, and correct its title.
- **P4-3: failureOf.** A `code` getter that throws is caught. The failure is still cached and logged once (Codex LOW :143).
- **P4-4: process test timing.** The deadline uses performance.now() (Codex MED :262).
  - Membership per pid: if the test can check it without adding a product API, do it.
  - If it can't, say in the test header why the liveness-and-count inference proves the P3-4 wording.
- **P4-5: fixtures.**
  - The 8.3 test SKIPS, with its reason logged, when short names are off or TEMP is already long. It never fails on the precondition.
  - Add a case-variant junction BELOW the root, and assert it is refused (Codex MED :350).
- **P4-6: the index-mirror pin.** A test shows that the real src/main/index.ts installs the console mirror, as you proposed in mainIpcAppLog.test.ts. Fix the winJob.ts comment to say "before anything calls loadWinJob".
- **NITs:** fix the "seven" vs six directives, and assert that the path given to dlopen is absolute.

## Rulings
- **UNC or mapped-share root (Codex HIGH :133): accepted as a limit, not refused.**
  - Opus confirms it resolves the same on both sides.
  - Whoever controls the share can already replace app.asar: the same trust level as TOCTOU.
  - State it in the header next to TOCTOU.
- **MSVC INCLUDE: out of scope.** The build environment is trusted at the same level as the CI image. Say so in winjobStatic.test.ts's header.
- **P3-5's round trip in place of trunc: accepted** (recorded in signoff-decisions.md).

## 4a: then
- Mutants on every new shape and guard, with an equivalence argument for each survivor.
- Changed-line coverage 100% at the final sha.
- Static.
- winJob and worldAcceptance on 3 OSes.
- The full Windows coverage run.
- A CI-1 draft PR, closed after its run.
- A report under 300 words.
- Then I run the delta reviews before 4b.
