# Caveat 2 re-review: fix round 1 (a71638c5..69685200)

Read-only review of the diff plus the current files at 69685200. Nothing was run (tests, coverage and CI are taken from the report, not verified).

## Verdicts

| # | Verdict | Evidence |
|---|---|---|
| I1 | ADDRESSED | cardFacts.ts:106 returns exactly `One way: ${from} reaches ${to}; the code shows no line from ${to} back to ${from}.` with real names from `nodeName`. Both cards still read `direction()` (cards.ts, cardText.ts). The tests assert the exact string in worldDirection (4 places), cards.test and worldCardText.test. No old wording is left (grep of src, e2e and tests for "never reaches back": none). Names reach card HTML through the existing escaped before/link/after path. |
| M1 | ADDRESSED | cardFacts.ts:158 says "other group(s) ... folded in because Lumopolis shows at most C buildings per project". Nothing claims the groups were smaller. A test asserts `not.toContain('smaller')`. |
| M2 | ADDRESSED | group.ts:125-127 `famSize`, and :142 give `start: 'file'` to a family of one file. The check `(famSize.get(r) as number) > 1` also covers a one-file small folder. group.ts:668-675 split density merges into `merged` (name families of 2 or more files) and `mergedFiles` (single files). cardFacts.ts:360-364 renders both, with was/were chosen by the total. Tests cover only.ts as a file start, a one-file folder, and merged 1 / mergedFiles 1. |
| M3 | ADDRESSED | cardFacts.ts:144-145: the median is taken over `doc.buildings` minus the building itself. A project of one building needs only 20 files. Tests: 20 and 19 for one building; 500 beside 3 shows; exact boundaries 24/23 against a median of 12; an even-count median. The 2x boundary test I asked for now exists. |
| M4 | ADDRESSED | `FloorsView` (cardFacts.ts:115). The 3D viewer passes `r3 ? 'open3d' : 'none'` (createWorldViewer.ts:316). The agent text card passes `'listed'` (cardText.ts:41). `WorldView.tsx:111` `partCard` calls `buildingCard(d, id)` with the default `'none'`, so the 2D list says nothing about a double-click. The sentence only appears when there is more than one floor. Both cards still get their sentences from the one `sizeNote` helper. |
| M5 | ADDRESSED | designPatch.ts:249 stores `twoWayStated: true` only on an explicit true. :200 resets with `e.twoWay = e.twoWayStated === true`. `markTwoWay` spreads the edge, so the flag survives compile and plan paths. validate.ts:196 keeps it only as exactly true and drops anything else. A test covers the add / pair / remove-back sequence in both directions, and the validate test covers true / absent / junk. Edge ids are unchanged. An old stored doc has no flag, so for it removal clears the twoWay as before. That is the same behaviour as before and not a regression. |
| M7 | ADDRESSED | group.ts:551-552 `bReached`, :600-609 `reached` and `inFolder` (with `folder` set for a folder process). cardFacts.ts:365-368 renders both. The counts match their wording: `reached` is the exclusive closure ("imported only from inside it"), and `inFolder` is the rest of the folder taken afterwards. main, renderer and preload skip the closure, so they record 0 and the note states only the start. That is true, but a very large main building still gets no reason beyond its start and any cap folds. Not a false claim. |
| M6 | Deferred, as ruled | No MCP description was touched. |

## The two points you asked about

### 1. Stage cache bump 6 to 7

Old worlds regroup cleanly.
- `isStageCache` (stageCache.ts:82) rejects any version other than 7, so `prior` is null (compile.ts:531).
- That makes `reused` false (:574) and takes the `groupProject` branch (:575), with every file read afresh.
- The doc is rebuilt from `g` (compile.ts:635 copies `growth: b.growth`).
- Grouping rule changes (M2 start, merge split) do not change building ids, and growth is not in the label prompt, so the label cache and layout hold. I did not find any other path that reuses an old grouping at the same version.

A doc stored with the old growth shape loads without error.
- validate.ts:503-506 now requires `mergedFiles` to be a count. An old growth lacks it, so `whole` is false and only `rec.growth` is deleted.
- Nothing is pushed to `ctx.errors`, so the world still loads.
- `sizeNote` returns '' without growth, so the card shows no size note until the next compile. This matches the report's claim.
- The only cost of the bump is one full re-read per project.

### 2. M3 and normal projects

It stays quiet on normal projects.
- With many buildings, removing the building itself from the median changes it by at most half a rank. The rule is still 20 files and 2x the median.
- Cap-folded buildings still show a note, as before the fix. That is the brief's own rule.

One nit, Minor: a project that is a single building of 20 or more files always gets the note ("N files. It started as ..."), because there is nothing to compare against. That follows the stated rule, and the note is true. It only adds a line on tiny single-building projects. If it is wanted quieter, give the one-building case a higher floor.

## New findings in the fix diff

No Critical. No Important.

- **Minor.** A single-building project of 20 or more files always gets the "Why it is this big" note (see above).
- **Minor.** `merged` and `mergedFiles` say "merged in because of dense imports". A name family joins by name, and the dense-import step then merges clusters. Each counted family is a non-root family in the building, so the sentence is as accurate as the grouping records, but "because of dense imports" is a slight simplification for a family that joined through the folder or name step. I could not confirm a false case from `clusterFree` in this scoped read, so I am not calling it a defect.
- **Minor, unchanged behaviour.** For an old stored doc, removing one design line still clears an explicit twoWay on the other line, since the old doc has no `twoWayStated`. It cannot be recovered.

## Constraint check

- Both cards use `direction()` and `sizeNote()` from cardFacts.
- Old docs load (above).
- Edge ids are unchanged.
- An explicit twoWay true is kept.
- HTML escaping: the existing `esc()` path is unchanged; the escaped-name tests are intact.
- No `.at()` in the changed code.
- No test is weakened. Every changed assertion was updated to the new wording or the new shape, and new boundary tests were added. The old "under 20 files or under twice the median says nothing" check now appears as 19 files and 23-against-12.
- 100% coverage: not verified here. The report claims 2070/2070 statements, 1461/1461 branches, 412/412 functions and 1529/1529 lines, and CI run 44662334280 is reported green.
