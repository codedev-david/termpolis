# Re-review of b0ecc269 (fixes for the 7 Minors of caveat-5-review.md)

Scope: the 7 Minors, plus whether the fix introduced anything new. Read only; nothing was run (no e2e, no CI query).
Line numbers are the files at HEAD (b0ecc269).

## Verdict: Approved

Critical 0, Important 0, Minor 1 (an observation, not caused by this commit and not blocking).

## The 7 findings

| # | Verdict | Evidence |
|---|---|---|
| 1 Focus steal | ADDRESSED | `e2e/world-view.spec.ts:392` wraps `eapp.focus`, `show()` and `focus()` in `if (process.env.CI)`. The comment above it (about 382-386) now says the window-behind theory was disproven and the Spotlight indexing was the cause. Focus before and after is still printed. The only other `process.env.CI` in the file is this one, so nothing else changed. |
| 2 world-export test 0 budget | ADDRESSED | `e2e/world-export.spec.ts:141` sets `test.setTimeout(PROOF ? 300_000 : 180_000)` inside test 0. The stale 90 s comment is gone from the describe level (136 keeps the 120 s/240 s default for the other tests). `expectPaneOpens` is 60 s (`e2e/helpers/world.ts:27`), so 60+30+30+30 = 150 s fits in 180 s. |
| 3 Quoted folder | ADDRESSED | `e2e/world-platform.spec.ts` beforeAll builds `other` ("Other Project", from PROJECT_FILES, own `git init` and `git add`, same spaced base). Test 8 runs `cd / && lumopolis '${other}'` and expects `OTHER_NAME`. An ignored argument, or a reopen of the last world, now shows "My Project" and fails. The plain `lumopolis` case still expects PROJECT_NAME, so it still tells the cwd path from the argument. |
| 4 Linux merge job | ADDRESSED | The `e2e-lumopolis-linux-shots` job is gone. `.github/workflows/test.yml:565-574`: each shard uploads `lumopolis-shots-linux-shard<N>` with `overwrite: true` and `if-no-files-found: ignore`. A re-run of one shard replaces only its own artifact, and nothing deletes the other shards' artifacts. Both of review scenario A and B are gone. The implementer's claim that `upload-artifact/merge` has no `overwrite` input is consistent with dropping the job. I did not look up the action's inputs. A bonus: `overwrite: true` was also added to the macOS shots and traces uploads (794-806). |
| 5 "Four rows" wording | ADDRESSED | `caveat-5-report.md:229` and `:242` now say 4 rows on macOS and 5 on Linux with the close x alone on the fifth, and `:254` records it. |
| 6 2D branches in CI | ADDRESSED | See the checks below. |
| 7 Spotlight sudo | ADDRESSED | `.github/workflows/test.yml` macOS "Turn off Spotlight indexing" step now runs `sudo -n mdutil -a -i off \|\| true` (about line 780), so a password prompt fails at once instead of hanging. |

## Checks on what the fix introduced

**CI-only gating: correct.**
- The 2D step is a workflow step (`test.yml:542-551`, `if: matrix.shard == 1`, `timeout-minutes: 6`) that sets `TERMPOLIS_E2E_WORLD_2D=1`. A developer running `npx playwright test` never sets it, so `FORCED_2D` is false (`world-platform.spec.ts:39`) and `launchWorldApp` keeps the SwiftShader switches (`noWebGL` is opt-in, default false; no other caller passes it; `export-page/helpers.ts` has its own unrelated `noWebGL`).
- The focus steal is gated on `CI` (Minor 1). The renderer.json and shots directory only change under the env var.
- `--output=test-results/world-2d` keeps Playwright from clearing the suite's `test-results/` (the 2D shots go to the separate `lumopolis-shots-2d/`, which the shard's upload step now includes).

**The 2D run cannot skip its way to green.**
- `world-platform.spec.ts:257-258`: `mode` comes from whether `[data-testid="world-fallback"]` exists, then `if (FORCED_2D) expect(mode, ...).toBe('2d')`. If WebGL is still on, test 1 fails.
- The suite is `describe.serial`, so a failed test 1 skips everything after it and the job is red. A skipped test 1 is not possible: its only `test.skip`s are in tests 3-8, which depend on `mode` or on `FORCED_2D` (test 8, shell command, covered by the WebGL run).
- If the 2D list does not render at all, `canvas().or(fallback())` (line 256, 120 s) times out and fails. Neither can the 2D list be missed on the way: lines 260-265 then assert the flat-map rect and the list item for every building, and a click on the first one must open its card.
- The step has no `continue-on-error` and no `|| true`. It is a blocking step in the e2e-full job. It runs only if the main suite step succeeded (default `success()`), which is fine: a red job is red either way.

**No assertion loosened.**
- The 2D list check changed from `[data-kind="building"][data-id]` count 1 to two checks: `svg rect[data-kind="building"][data-id]` count 1 and `li[data-kind="building"][data-id]` count 1, each with a message. I checked `src/renderer/src/world/engine/fallback2d.ts:39` (a `<rect>` per building on the flat map) and `:54` (an `<li>` per building in the list): both selectors match the real markup. The old selector would have matched two elements (rect and li) and failed on a pass; the new one is stricter and correct. The click now targets the `li`, as before in effect.
- Test 8's quoted case went from "expects My Project" to "expects Other Project": stricter.
- Test 0's timeout only grew, and only for test 0; every wait inside it keeps its 30 s or 60 s. Test 1's `expect` timeouts are unchanged.

**Removed job: nothing depends on it.** A search of `.github/workflows/*.yml` and the source tree for `e2e-lumopolis-linux-shots` and `lumopolis-shots-linux` finds only test.yml's comment and the per-shard artifact name, plus the SDD notes. No `needs:` anywhere lists the removed job (release.yml included), and no step downloads the merged `lumopolis-shots-linux` artifact.

## Minor (observation, not new)

1. `test.yml:554-556`: the `playwright-traces-full-${{ matrix.shard }}` upload has no `overwrite: true`, and neither do the other traces uploads in e2e-windows, e2e-smoke and e2e-export-page. A "Re-run failed jobs" of a shard whose first attempt already uploaded traces hits the same name conflict that Minor 4 described. Only artifact upload would fail (after the tests passed), but that turns the re-run red. This predates the commit; it is the same fix (`overwrite: true`) the commit applied to the macOS uploads and the Linux shots. Consider adding it as a follow-up.

## Not verified here

- The report's CI result (run 45003775391, 2D step 4 passed, 6 skipped in 8.3 s) and the local result that `--disable-gpu --disable-software-rasterizer` removes WebGL while `--disable-3d-apis` did not. I only read the code. The in-test assertion at line 258 is what guards this claim in every CI run.
- The upload-artifact `merge` action's inputs.
