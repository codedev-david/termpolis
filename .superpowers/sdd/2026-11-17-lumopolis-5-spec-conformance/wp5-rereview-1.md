# WP5 re-review, fix round 1 (cbc2e84d..33737dc9)

Read-only review. Checked the diff against the coordinator's rulings. Ran three test files (projectKeyCanonical, worldAdoption, bookmarks): 62 pass. The full suite was not re-run.

## Per-finding table

| Id | Status | Evidence |
|---|---|---|
| I3 (M1, M3) | Fixed | `learnCaseRule`, `caseKeptRoots` and `foldsCaseFor` removed. `canonicalProjectPath` folds on `foldsCase(platform)` (projectKey.ts:67). Call sites removed in index.ts (prepare, expandAskRoot) and swarmMemory.ts (write, search, list). The gap is noted in caseFolding.ts:4. Tests: projectKeyCanonical "macOS always folds case". |
| I1 | Fixed | `liveProjectKeyAliases` (projectKey.ts:129) and `lowerSpellingIsAnother` (113): an async stat of the lowercased spelling. A different dev+ino that is a directory drops the lowered keys. The same dev+ino, a file, or nothing keeps them. An unreadable own folder drops them. The same function feeds memory search and list (swarmMemory.ts), the primer `ownKeys` (contextPrimer.ts:366, 408, 438) and world prepare (index.ts). Adoption of a lowered key needs a recent-list line under that key whose source key, case-exact on Linux, equals this root's key (worldAdoption.ts:50). That is the root match, taken from the recent list. An unreadable list adopts nothing lowered. `aliases` feeds the annotation adoption. F-R2: the Linux keys differ; test in worldSources. Tests that fail without the fix: projectKeyCanonical (fake fs for each case), worldAdoption "lowered key", and the Linux real-disk swarmMemoryScope case. |
| I2 | Fixed | `copyClaims` (idMigration.ts:146) and `copyRenamed` (annotations.ts:267). The old ids keep their claims, and nothing is written when nothing is new. compile.ts:673 no longer swallows errors, so a failed copy rejects before the renamed doc is saved. Test: worldCompile rejects, and the retry computes the same map. |
| I4 | Fixed | compile.ts:328 returns `name: ascii`. `domainToUnicode` is no longer imported. Tests: G10 punycode names, and the `xn--pple-43d.com` look-alike case. |
| I5 | Fixed | `world:get` attaches `aliasKeys` (ipc.ts), never saved. `loadBookmarks(projectKey, aliasKeys)` (bookmarks.ts:46) copies in order, dedupes by name, caps at 20, never deletes the old lists, and never overwrites an existing canonical list, even `[]`. A bookmark with a missing item id restores the view without a card (existing WorldView test). Tests: bookmarks (copy, order, dedupe, cap, blocked storage) and worldIpc. |
| M2 | Fixed | group.ts:848 `budget -= n`, counting imports examined and stopping mid-node, deterministic. The barrel test would exceed 20M examinations before the budget. It is a time-bounded test, not a counter. |
| M4, M5, M6 | Deferred, as ruled | Not in this round. |

## New findings

### Critical
None.

### Important
None.

### Minor

**N1. The adoption retry window is one open.** Where: worldAdoption.ts:50-53.
- Trigger: a Linux folder whose only link to its pre-WP5 data is a lowered key. The first open moves the recent-list line to the new key (the existing behaviour at the end of `adoptWorldAliases`). If the first open's annotation copy failed, the second open no longer sees a line under the lowered key, so `ours` is false and the lowered annotations and bookmarks are never retried.
- Data stays on disk under the old key (copy, not move), but is not attached.
- Fix: accept a lowered key as ours also when the new key's own recent-list line exists and the old key's file is present, or retry the annotation copy before the line is moved. Low likelihood, so this need not block the round.

**N2. The primer has no test for the live alias.** Where: contextPrimer.ts:366, 408, 438.
- Only the memory-search path (swarmMemoryScope, Linux-only, skipped here) and the unit tests of `liveProjectKeyAliases` cover the sibling case.
- The primer `ownKeys` change, which awaits the alias list after the search, has no test where `~/app`'s note is foreign to `~/App`.
- Fix: add a primer test with an injected `projectPath` and a stubbed alias.

**N3. Stranded old-id claims.** Where: annotations.ts `copyRenamed`.
- Under the copy ruling, the claims under an old id such as `b-root` stay.
- If a later grouping gives a different building that id, it shows the stale claims. This is the same case as deferred M4 and is accepted. Noted only because it is now a direct consequence of the I2 fix.

**N4. The M2 test cannot fail on its own.** Where: worldGroup.test.ts, the M2 case.
- The time assertion (under 10 s) would also pass with the old pop-counting budget, because the old budget tripped on this input too.
- Fix, if wanted: export the examined-imports counter or assert on a smaller budget.

Out of scope, one line: the registry line for a shared pre-WP5 lowered key is claimed by whichever sibling opens first. That is the earlier behaviour, and the later compile repairs it.

## Verdict

**Approved.** Critical 0, Important 0, Minor 4 (N1 to N4, none blocking).

All of I1 to I5 and M2 meet the rulings, and a failing test backs I1 through I5. I2 and I5 copy and never delete. I1 fails closed: any doubt (an unreadable folder or list) drops the lowered key. Constraints hold: no *Sync, ES2020-safe renderer code, and no new user-facing wording.
