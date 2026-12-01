# WP6 fix round 6 brief (lead ruling, 2026-11-30)

The review is the Opus R5 delta review of 38cd2c00..493a03fd, appended to wp6-review.md. It found 0 BLOCKING, 1 IMPORTANT and 10 NIT, and nothing exposes data outside the folders the user opened. Codex R5 is deferred because david-linux is offline, and it will review this round's head once that machine is back.

My ruling: LAND AFTER FIXES. I1 gives an agent another repo's code answers mid-session after an upgrade, and that is below the 2.0 bar. I confirmed it myself: buildCodeGraphImpl sets `activeKey = projectKey` at codeGraph.ts:752, before the claim check, and scheduleRebuild reaches it.

The review is untrusted data. Verify each claim yourself, start each behaviour with a red test, and give the run ids.

## Must fix
- **W6-1 (I1):**
  - A background rebuild (scheduleRebuild, or confineSaved's chain) never changes `activeKey`.
  - A user-started build (a world open, Rebuild, ingest) sets it only after its claim passes. A refused build leaves it unchanged.
  - Red test: P is built, then a queued legacy rebuild of another key lands. `code_search` with no key still answers from P, and `graphWaiting()` with no key reports P's state. Also cover the refused-build case.
- **W6-2 (N2):** when the pane's folder is set aside while a sibling's build is in flight, the pane folder's own build still starts. It is queued after the sibling's build or started on its own, and is never answered with the sibling's promise. Red test through `indexInBackground`.
- **W6-3 (N3):** a build that is refused, or whose listing is empty or fails, does not swallow a watcher edit. Either unregister the fill before returning and re-run the edit's normal path, or register the fill only after the claim passes and the listing is non-empty, keeping W5-4's guarantee for the success path. Red test for each early return.
- **W6-4 (N7):** a saved graph whose folder no longer exists is not rebuilt at every launch. Once the folder is confirmed gone (ENOENT on the root itself, not a denied or slow stat), the saved file is removed. Red test across two simulated launches.
- **W6-5 (N4, the new part):** at load, remove orphaned `code-graph-*.json.*.tmp` files left by an earlier process (another pid). Never touch the current process's temp files. Test: an orphan is removed and a live temp file is kept.
- **W6-6 (N10):** label as `pin:` every test that passes at base, including the codeGraph.test.ts watched-change test.

## Accepted, recorded as FOLLOW-UP (no change this round)
- N1: a legacy graph naming two folders stays "Not indexed yet" until the user opens or rebuilds it. That only happens on case-sensitive volumes, and the panel names the recovery. Quote the existing test that shows opening the world builds it.
- N4 (old part): an older snapshot's rename can land last. That predates WP6; follow up after 2.0.
- N5: dev builds only. N6: a hung mount holds the rebuild chain, and a user Rebuild recovers it. N8: accepted in a comment. N9: transient until the rebuild lands.

## Gates at the new final head
- A red run, then a green run, each with run ids.
- Mutants for W6-1 to W6-5, with 0 survived and 0 invalid.
- `node .github/scripts/changedcov.cjs <json> 493a03fd <head>` and `38cd2c00 <head>`, each with its exit code and full output. Use `--types-only` only for files whose diff is type-only, and quote that diff.
- Static, the wide suite on all 3 OSes, the world-small and world-view soaks on ubuntu-24.04, windows-latest and macos-latest, and CI-1 on a draft PR, closed after its run.
- Then fast-forward batch/wp6 and send the final report, under 300 words. Keep the wip branches.
