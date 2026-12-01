# Task 14 re-review, fix round 1 (195f0bc8..8128dfb8)

## Finding Verdicts
- **I1 stale stage cache** - ADDRESSED. worldHost.ts: `checked` set; the scheduler passes `reread = [...cur.snap.files]` until a run has saved and kept its stages, deletes `checked` before compiling and re-adds it only after `save` and `keepStages`. A failed run therefore leaves the next one doing a full hash-checked read, and `carried` merges the failed list. compile.ts folds `differs` into `changed`. Tests (a) and (b) exist in worldHost.test.ts; the four suites pass here (227 tests).
- **I2 version stamp** - ADDRESSED. `STAGE_CACHE_VERSION` in stageCache.ts, `isStageCache` requires `v.version === ...`; tests for no or old version and for a full compile.
- **Minor 3** - ADDRESSED. gitSource.ts adds `git remote set-url origin <bare>` after the clone, with `safetyFlags` and `--git-dir work/.git`, via the same `deps.execFile` (no shell). It is only added when `bare !== url`. `stripUrlUserinfo` touches https only, so `ssh://git@host` keeps its user. Real-repo config test present.
- **Minor 4** - ADDRESSED. index.ts: `worldSettings.ready().then(tellWorldHostSettings)`, test present.
- **Minor 5** - ADDRESSED. `regroupLines` tracks used indices; two tests.
- **Minor 7** - ADDRESSED (report corrected).
- **Minor 9** - ADDRESSED (comment in ipc.ts, test in worldIpcSources).
- **Status pass scoped** - ADDRESSED. compile.ts: `statusOf` reuses the previous status and claims only for untouched buildings, and only when the grouping is reused, a previous doc exists, `changed` is set and the test-results hash matches. A changed member, a changed member set or a new building falls through to a fresh status. Imports and test links are covered by `structureHash`. Person-evidence claims are dropped, as the report says.

## New Breakage
- Critical/Important: none.
- Races: `checked`, `carried` and the compile all run inside `serial(key)`, and the RPC pass uses the same gate, so no interleaving. An `init` replaces the state, so a restart gets an empty `checked` (the intended full read).
- First read: it really happens (once per key per init), and after a success the later runs are incremental. Incrementality is kept.
- Settings-file test fix (`rm` of world-settings.json before the import in `beforeAll`): sound.
- Minor: compile.ts `if (prior && entry !== prior.files[f]) differs.add(f)` also fires when `entry` is null and the file has no cache entry (a huge or unreadable file). Such a file is re-read each incremental run anyway, and now its building is also re-labelled and re-statused each run. The label cache is hash-keyed, so it usually costs no model call. Fix if wanted: skip when `entry === null && prior.files[f] === undefined`.
- Minor: after a failed scheduler run, `carried` also feeds an RPC-less future run only; the RPC pass does not clear it (harmless: it only widens the next relabel).

## Out-of-Scope Observations
None.

## Verdict
**Fix round:** All findings addressed, no new Critical/Important breakage.
