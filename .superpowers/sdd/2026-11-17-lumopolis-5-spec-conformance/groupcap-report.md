# groupcap report: the building cap keeps a part another district's growth would cost

Branch `batch/groupcap`, commit **d4550376b87a6fe3a2d022b3db0818a6baf48714**, on top of c7c3cb88. Worktree: `C:\Users\DavidEngelhart\repos\termpolis-groupcap`.
Changed files: `src/main/world/group.ts` and `tests/electron/worldGroup.test.ts`. B's files were not moved, and worldAcceptance was not weakened or re-pinned.

## Root cause

Step 4 of `group.ts` caps buildings for the whole world. A min-heap pops the smallest building, by weighted size, and merges it into its densest same-district link, falling back to its nearest building in path order.
The heap is global, so the point where merging stops depends on every district.
batch/look-b adds files in the renderer district. That moves the cut-off, so src/main's 11-file `ipc` building becomes the smallest one left over the cap.
Its densest link is the codeGraph building. The merge dissolves that building's `code*` name-family part (7 of 24 members), and `src/main/codeGraph.ts` no longer dominates its building.
Growth in one district cost another district a part, even though ipc had another neighbour that could take it without losing its own.

## The rule (rule E)

- The smallest building still merges first, so main's key, heap and push are unchanged.
- In `capTarget`, a link whose target stays a recognisable part after taking the building in (`keepsPart`) beats a link whose target would not. Among equals, density decides, then path order.
- A part means a group (a name family, or a small sub-folder of 16 files or fewer that is not a seed) of at least `PART_MIN` = 3 files. It must make up at least a third of the building and outnumber every rival.
- Only the target's part counts. A target with no part always keeps.
- The path-order fallback is unchanged. Fixed (process or channel) buildings are still never link targets.
- Per-building group counts (top two plus a map) are carried through each merge, so later merges weigh the target as the earlier merges left it.

**Why this rule.** It changes only *where* a building goes, never *which* building goes or *when* merging stops. So it cannot snowball, and the building sizes stay close to main's. When a neighbour can absorb the building without losing its identity, that neighbour is chosen. With no such neighbour, the behaviour is exactly main's.

**Rejected: c7c3cb88's deferral.** It held back any merge that dissolves a part until no part-keeping merge was left. In the whole-repo world this snowballed into part-less hubs of 330, 288 and 253 files. All three e2e soaks failed the divider drag on it (45974348583, 45974352883, 45974359188).
Variants B, C, D1, D2 and Epath were also tried and dropped.

**Whole-repo largest buildings:** rule E gives 109, 106, 96, 85, 82, 80, against main's 110, 109, 106, 87.

## PENDING SIGN-OFF

Rule E departs from world-view-1 Task 4 step 4, which sends the smallest building to its densest neighbour whatever that dissolves. The departure is marked PENDING SIGN-OFF in three places:
- the `group.ts` header, step 4
- the `PART_MIN` doc comment
- the commit message body of d4550376 (line 11)

## Tests (TDD)

`tests/electron/worldGroup.test.ts`, describe "building cap keeps parts". With rule E it has 17 tests (86 in the file plus worldAcceptance's 12 makes 98).
**On main's group.ts, 8 fail:**
- exports PART_MIN
- growth in one district does not cost another district a part
- keeps-before-denser
- denser of two keepers
- exactly a third
- tie after merge
- outnumbered
- sub-folder group

The others pin behaviour that main and rule E share: densest when none keeps, no part below PART_MIN or tied, carried counts, and the shared-key process case.

- worldAcceptance "makes each part dominate its building" passes on the branch, and on branch+B (scratch worktree `termpolis-groupcap-b`, b9d27627 plus the two files).
- **All world tests:** on the branch, every world*.test.ts passes (2002 tests). On branch+B, all 63 world test files pass (1998 tests), and the shared, renderer-world and source-scan set passes too (112 files).
- **Text-reading tests** (tests that readFileSync the changed files): 106 files and 2530 tests pass.
- **Coverage:** src/main/world is at 100% statements, branches, functions and lines. The changed code is at 100%.
- typecheck is clean. lint reports 0 errors.

## Mutants (22 by hand, 20 killed, 2 argued equivalent)

Each mutant was run against worldGroup plus worldAcceptance (script `gcmut.py`; the earlier survivors were re-run against the final tests).

| # | Mutant | Verdict |
|---|---|---|
| 0 | PART_MIN 3 to 2 | killed |
| 1 | PART_MIN 3 to 4 | killed |
| 2 | partOf third `>=` to `>` | killed |
| 3 | partOf rival `>` to `>=` | killed |
| 4 | keepsPart third `>=` to `>` | killed |
| 5 | keepsPart rival `v1 > v2` to `>=` | **equivalent** |
| 6 | keepsPart drops `g === k1` | killed |
| 7 | keepsPart size drops b | killed |
| 8 | keepsPart always true | killed |
| 9 | keepsPart false for a target with no part | killed |
| 10 | capTarget ignores keeps | killed |
| 11 | capTarget prefers losing | killed |
| 12 | capTarget forgets tKeeps | killed |
| 13 | capTarget density sign flipped | killed |
| 14 | no small-folder group | killed |
| 15 | mergedTop drops t's top | killed |
| 16 | mergedTop drops t's second | killed |
| 17 | mergedTop ignores the counts from `into` | **equivalent** |
| 18 | merge keeps a stale top | killed |
| 19 | merge keeps a stale second | killed |
| 20 | merge drops the count fold | killed |
| 21 | merge drops the map handover | killed |

**5 is equivalent.** Name families key on district+dir+stem, and small sub-folders key on their dir. So two plain (non-fixed) buildings never share a group key, and the moving building adds nothing to the target's key.
When `g === k1`, the target's own top is still first. Its count is unchanged and strictly ahead of its old second, which partOf required. The from-building's groups have other keys, so a tie with them would leave the earlier-offered key, `g`, as k1. Either way `v1 > v2` and `v1 >= v2` agree whenever `g === k1`.

**17 is equivalent.** `into` counts only matter when the two buildings share a key. Keys are disjoint between plain buildings. Shared keys arise only with fixed buildings, which are never capTarget link targets, and which pop last in their district, when no plain building is left there to read their counts through keepsPart.

## Full unit suite

One run with coverage, holding `.superpowers\suite.lock` (created when absent, removed after).
- 1139 files passed, 5 failed, 7 skipped.
- 32691 tests passed, 10 failed.
- All files: 99.35 / 98.7 / 99.02 / 99.67, and no threshold error.

All 5 failing files are on the known load-only list. Each was rerun alone:
- accountsChooserE2eMock: 35 of 35 pass
- codeIngest: 27 of 27 pass
- gitSafetyHarness: 32 pass, 1 skipped
- mainDisconnectAgentsExit: 6 of 6 pass
- worldGitHttps: 6 pass, 3 skipped (the three are `runIf(inCi)` tests that only run on CI)
- gitSafetyHarness's 1 skip is a `ctx.skip` for a file system that cannot hold a folder name ending in a space

## e2e soaks (`e2e/world*.spec.ts`, copies [1, 2], ref d4550376)

| Run | OS | ref | Result |
|---|---|---|---|
| 45990353276 | ubuntu-24.04 | d4550376 | **clean**: 0 failed, 0 flaky, 0 retries |
| 45990357545 | windows-latest | d4550376 | **clean**: 0 failed, 0 flaky, 0 retries |
| 45990366053 | macos-latest | d4550376 | **not clean**: 1 failed, world-export 3c "a part of the 2D map lies outside the dialog" (twice, including the retry). 1 flaky, world-view 5 typing p95 56.8 ms against 50 |
| 45997628319 | macos-latest | d4550376 (re-soak) | **not clean**: 0 failed, world-export 3c passed. 2 flaky, world-view 5 typing p95 (50.5 and 64.8 ms) |
| 45997623651 | macos-latest | **main 68345c52** (baseline) | **failed**: world-responsive "dragging the pane divider with a line card open stays smooth", failing twice |

**The macOS results are not clean. The evidence says neither macOS problem is caused by this change:**
- **world-export 3c** compiles the 9-file `notes` fixture (PROJECT_FILES). That gives at most 9 buildings, against `DEFAULT_MAX_BUILDINGS` = 60. Rule E's only behaviour change is inside `for (live = nb; live > maxBuildings)`, which never runs there; the part counts computed before it are read only by `capTarget`. So that world is byte-for-byte main's. The test passed on the re-soak. A likely cause, not verified: the dialog's box on the second open differs from the one measured on the first open, on the small macOS window.
- **world-view 5 (typing while compiling)** compiles the 2040-file load fixture (12 areas of 170 files). I timed `compileWorld` on that fixture locally, alternating versions:
  - rule E medians: 811 and 849 ms
  - main medians: 806 and 823 ms
  - minimums: 770/776 against 788/774 ms
  - the buildings are identical: the same sha1 of the buildings JSON, `135d3cab...`, 60 buildings of 50
  
  So the compile does the same work in the same time, and the p95 misses are runner noise on the 3-core macOS runner. f294a458 on main was already working on this check's CPU budget. The single main baseline happened to pass it (p95 18.2 and 22.8 ms) but failed the divider drag outright.
- To get a clean macOS soak, the macOS world-export 3c, typing p95 and divider-drag checks need fixing first. That work is outside this task and is not attempted here.

## Leftovers

- Both node_modules junctions are removed (termpolis-groupcap, termpolis-groupcap-b). Both worktrees are kept.
- `termpolis-groupcap-b` holds uncommitted scratch copies of the two files.
- `.superpowers/` is not committed.


---

# Round 2 (commit c0e4b99490b3ed538702ca4d48892694be90a115 on batch/groupcap)

Changed files: `src/main/world/group.ts` and `src/main/world/stageCache.ts`, plus the tests `worldGroup`, `worldCompile` and `worldAcceptance`. The tests gained one new pin and nothing was weakened. B's files were not moved.

## 1. Part-less magnet: I departed from the literal ruling, please confirm

**The literal ruling cannot make either repro main-like.** "A and B compete on density; only C is demoted" is exactly Round 1's rule E, because `keepsPart` already returned true for a target with no part. Both repros pit a B link against a denser C link:
- Opus: the hub has no part (B, 1 import over 40 files) and the part would dissolve (C, 5 over 6).
- Codex: the shared 12-file building has no part (B), and each module's own part would dissolve (C).

Under "{A, B} before C" the B link wins in both, and that is the reported bug. I measured this: under the literal rule both repro tests fail, and so does the mutant "the literal ruling" below.

**Implemented (rule F):**
- While some link is A, the C links are passed over.
- A and B links compete on density, then path order.
- With no A link, every link (B and C) competes on density, as on main.

This keeps "A and B compete on density" and "if every neighbour is C, behaviour is main's", and it makes both repros main-like: a C link loses only to an A link, never to a B link. The one extension is that "every neighbour is C" is widened to "no neighbour is A". **If you want the literal rule instead, both repros fail again.** PENDING SIGN-OFF in the group.ts header (step 4), the PART_MIN doc and the capTarget doc.

**Named tests** in worldGroup "building cap keeps parts" (24 tests):

| Test | Main | Branch |
|---|---|---|
| Opus repro: "with no link that keeps its part, weighs one it would dissolve against one with no part by density (review repro)" | mixAlpha joins the part (10), the hub stays 40 | same as main |
| Codex repro: "never makes a building with no part a magnet ... (review repro)" | 60 buildings, largest 16, the shared building stays 12 | same as main |

Round 1's d4550376 fails both tests, and main passes both.

### Whole-repo comparison

Each cell gives three things:
- the largest six buildings;
- plain buildings with no part, over all plain buildings;
- the building holding `src/main/codeGraph.ts`, as its name and then its code files over its members.

| World | main | branch (rule F) |
|---|---|---|
| groupcap, src only (860 files), cap 60 | 34,30,30,28,27,27; 24/42; codeGraph 7/13 | 34,33,30,30,28,27; 17/42; **codeGraph** 7/20 |
| groupcap, src only, cap 40 | 65,56,48,48,43,42; 18/22; codeGraph 7/40 | 102,56,52,43,43,41; 13/22; exportIpc 7/102 |
| groupcap, whole repo (2607 files), cap 60 | 110,109,106,87,85,82; 30/41; compile 7/49 | 110,109,106,103,85,82; 28/41; primerLane 7/103 |
| groupcap, whole repo, cap 40 | 326,286,219,199,123,117; 16/21; worldGatewayTransport 7/219 | 326,241,216,211,167,117; 16/21; exportIpc 7/241 |
| branch+B, src only (863 files), cap 60 | 34,30,30,28,27,27; 25/42; **ipc 7/24 (the failing case)** | 43,34,34,30,30,28; 18/42; **codeGraph** 7/20 |
| branch+B, src only, cap 40 | 65,53,48,48,43,42; 18/22; codeGraph 7/40 | 100,56,52,43,43,41; 13/22; exportIpc 7/100 |
| branch+B, whole repo (2618 files), cap 60 | 116,109,106,87,85,82; 30/41; compile 7/49 | 116,109,106,103,85,82; 28/41; primerLane 7/103 |
| branch+B, whole repo, cap 40 | 331,286,219,199,123,117; 16/21; worldGatewayTransport 7/219 | 334,216,211,174,167,157; 16/21; exportIpc 7/334 |

What the table shows:
- At the default cap of 60, the largest buildings match main to within one building: 103 where main has 87, and 43 where main has 34 for src+B. The branch has no more part-less buildings than main in any world, and fewer in all but the whole repo at cap 40, where the counts are equal.
- **At cap 40, src only, one building reaches 100 to 102 files, against main's largest of 65.** This is a departure. Two parts that both stay parts absorb the area's small buildings in turn, where main's densest-link choice spreads them. At cap 40 the code graph is no part on main either (7 of 40), so the name pin does not apply there.
- At the default cap the code graph's building is named `codeGraph` on both trees, where Round 1 named it `layout`.
- For comparison, Round 1's rule E gave 109,106,96 for the whole repo at cap 60 and 117 for src at cap 40.

## 2. Stage cache

- `STAGE_CACHE_VERSION` goes from 9 to 10. The doc line says why.
- New worldCompile test: "a cache written before the building cap kept parts (version 9) is not reused for grouping".
  - It writes a cache with the same structure and a renamed grouping, marked version 9. That grouping is rebuilt, and the result equals a fresh compile.
  - As a control, the same cache marked version 10 is reused.
  - It also asserts `STAGE_CACHE_VERSION > 9`.

## 3. Names

- **The spec has no conflicting rule.** world-view-1 Task 4 and the world-view design say only "names from paths" with labelling off, and "keeps code-derived name". Neither says which member names a building, so there was no reason to stop.
- **The change:** a building that is a part (PART_MIN) is named after the first member of its own group, in front-door order. Names that would pass for the district or for a main/renderer/preload entry are skipped. Any other building is still named after its front door. Ids and anchors are unchanged. PENDING SIGN-OFF in header step 5.
- **New pin in worldAcceptance:** "names the code graph building after one of its own code files".
  - It passes on the branch, on main and on branch+B.
  - With the naming change reverted on branch+B, it fails with `b-src-main--layout "layout": expected [ 'codeFileFilter', 'codeGraph', ...(5) ] to include 'layout'`.
  - It also fails on d4550376.
- **New worldGroup tests:**
  - "names a part after a member of its group, before a busier member outside it"
  - "names a part after a member of its group that would not pass for a process entry"

## 4. Mutants

The mutants ran against worldGroup and worldAcceptance (106 tests). Each kill shows how many tests failed.

| Mutant | Result |
|---|---|
| C: the part key drops its folder | killed (1) |
| D: `<=` to `<` on FAMILY_FOLDER_MAX | killed (1) |
| H: density ignored inside a tier | killed (3) |
| `spare` forced true | killed (5) |
| `spare` never set | killed (11) |
| C links never cut | killed (11) |
| the literal ruling ({A, B} before C) | killed (3) |
| the pass stamp not advanced | killed (12) |
| #5: keepsPart rival `>` to `>=` | killed (3) |
| keepsPart: a third becomes a half | killed (11) |
| keepsPart drops the same-group check | killed (1) |
| partOf: `>= PART_MIN` to `>` | killed (12) |
| partOf: a third becomes a half | killed (1) |
| partOf: rival `>` to `>=` | killed (3) |
| offer drops the second slot | killed (6) |
| merge keeps the old top count | killed (3) |
| merge keeps the old second count | killed (1) |
| part counts skip the seed-folder check | killed (6) |
| naming ignores the part | killed (2) |
| the part name ignores the entry/district skip | killed (1), by a new test |
| mergedTop drops b's second group | killed (1), by a new test ("keeps both tied groups ...") |
| mergedTop offers b's groups before t's | equivalent |
| offer: a tie goes to the first slot | equivalent |
| capTarget's first loop drops the fixed check | equivalent |

The comment by mergedTop documents the three equivalents above, and Round 1's #17, F and J, as equivalent only because of invariants (a) and (b):
- By (a), no count grows in a merge, so the order of equal counts never decides a part.
- By (b), fixed buildings have no part whenever a plain building looks at them.

## 5. Process-building counts and time

- Fixed buildings no longer get part counts. Each plain building keeps only its top two groups, and the count pass shares one Map.
- The test "adds up a group a process building shares..." is dropped. It pinned the counts that are now gone.

Grouping time at 100k files. Each figure is a median of 5 runs; there were two alternating rounds, shown as round 1 / round 2. All runs were on this laptop.

| Shape | Cap | main | branch |
|---|---|---|---|
| chain (the cap test's shape) | 60 | 1683 / 1697 ms | 1663 / 1652 ms |
| chain | 40 | 1619 / 1791 ms | 1775 / 1775 ms |
| name families, many parts | 60 | 1981 / 1829 ms | 2084 / 2121 ms |
| name families | 40 | 1870 / 1944 ms | 1986 / 2055 ms |

- On the chain shape, the two are within noise of each other.
- On the name-family shape, where nearly every building has a part, the branch is about 5-10% slower.
- On the real repo, grouping takes 13 to 57 ms on both.

## 6. Docs

- The header's step 4 and the PART_MIN doc state the tier rule (A, B and C).
- The comment above the part counts states invariants (a) and (b). It says that mutants #5, #17, F and J, and this round's three equivalents, are equivalent only because of those invariants.
- The capTarget doc says two things:
  - An unlinked building keeps main's path-order fallback, which can dilute or dissolve a part.
  - Passing over a link can change which building is smallest next and where later merges go, but never the policy or the stopping point.
- PENDING SIGN-OFF appears in five places: header steps 4 and 5, PART_MIN, capTarget, and the commit body.

## Gates

- **Coverage:** src/main/world is at 100% statements, branches, functions and lines (the world tests plus lumopolisOpen).
- **typecheck** (node, web and test) is clean, and **lint** reports 0 errors.
- **Branch:**
  - worldGroup: 93 tests, all passing.
  - worldGroup plus worldAcceptance (13 tests): 106, all passing.
  - worldCompile plus worldAcceptance: 185, all passing.
- **Branch+B:** worldGroup, worldAcceptance and worldCompile pass, 276 tests.
- **Full suite with coverage**, held under suite.lock (created when absent, removed after):
  - 1141 files passed and 3 failed; 32704 tests passed and 6 failed.
  - All files: 99.35 / 98.7 / 99.02 / 99.67, with no threshold error.
  - The 3 failing files are on the load-only list. Each was rerun alone:
    - codeIngest: 27 of 27 pass.
    - worldGitHttps: 6 pass and 3 are skipped (the CI-only tests).
    - accountsChooserE2eMock: 35 of 35 pass.

## Soaks (c0e4b994, `e2e/world*.spec.ts`, copies [1, 2])

| Run | OS | Result |
|---|---|---|
| 46014844130 | ubuntu-24.04 | **clean**: 8 e2e jobs pass, 0 failed, 0 flaky, 0 retries |
| 46014910441 | windows-latest | **clean**: 8 e2e jobs pass, 0 failed, 0 flaky, 0 retries (the skips are platform skips) |

macOS is held, as instructed, until "A2.1 landed". After that the branch is rebased on main and soaked on all three OSes. world-export 3c and the t5 typing p95 are tracked separately and are not counted here.

## Leftovers

- Both node_modules junctions are removed, and both worktrees are kept.
- `termpolis-groupcap-b` holds uncommitted copies of this round's five files on top of b9d27627.
- The harness and bench scratch files are out of both worktrees, in the session scratchpad.




# Round 3 (density floor, names)

Commit: 143567b9ceeb7d8a0381b8e8ca97ea9bbb5ba272 on `batch/groupcap` (parent c0e4b994). Files: `src/main/world/group.ts`, `tests/electron/worldGroup.test.ts`.

## 1. Density floor

**The rule.** Rule F with a floor (PENDING SIGN-OFF in header step 4, the PART_MIN doc, the new `PART_LINK_FLOOR` doc and the capTarget doc, which says "the 3x floor"):

- capTarget first takes the densest link (weight over the neighbour's size, ties in path order), as on main.
- If that link is a part the merge would dissolve (C), it checks for a link that stays a part (A) and is at least a third as dense as it: `w_A * size_dense * PART_LINK_FLOOR >= w_dense * size_A`, with `PART_LINK_FLOOR = 3`.
- Only then are the C links passed over, and A and B links compete on density, then path order. Otherwise the densest link wins, as on main.

This is rule F restricted to near rivals. When the densest link is A or B, rule F already chose it, so the floor only changes what happens when the densest link is C. A weak link into a big family or a big hub can no longer outweigh a much denser one home.

**Overclaim fixed.** The header no longer says "a building with no part never draws in a module whose own part it would dissolve". It now says that such a building, or a big part, draws one in only through a link at least a third as dense as the module's densest. The PART_MIN and capTarget docs say the same.

**Named tests** in worldGroup "building cap keeps parts":

| Test | Uncapped | main (cap 60) | Round 2 branch | Round 3 branch |
|---|---|---|---|---|
| Opus family P, 30 files, 2 imports home | 119 | family 30, each module 16 with its own part | family 86 | family 30, modules 16 |
| Opus family P, 60 files, 2 imports home | 119 | family 60, modules 16 | family 179 | family 60, modules 16 |
| Opus family P, 60 files, 6 imports home | 119 | family 60, modules 16 | family 179 | family 60, modules 16 |
| kelp/reef (two families of 30) | 120 | 46, 30, 16... (reef is exactly its family) | 95, 86 | 46, 30, 16..., reef its family |
| Codex hub: 13 modules, 16-file service hub, adapters (107-file snowball) | 77 | largest 30, service 16 | service 107 | largest 30, service 16, feature3x0 with its domain |
| Codex platform snowball: 42-file family | 73 | platform 42 | platform 126 | platform 42 |

- Each test asserts main's sizes: the family's members exactly, the module joining its own part (m07aOne with p07Alpha), and the largest building.
- **Floor boundary**, "passes over a link it would dissolve for one that keeps its part only at a third of its density or more (9 files / 10 files)". The densest link is a part of 6 imported twice (2/6), which would dissolve. A wave building, imported once, stays a part. At 9 files it is exactly a third as dense (1/9, so 18 >= 18) and wins. At 10 files it is below the floor, and the part takes the mixed building by density.
- "exports the density floor" pins `PART_LINK_FLOOR` at 3.
- **Retuned FAMILY_FOLDER_MAX test** ("takes a sub-folder of exactly FAMILY_FOLDER_MAX files as one group"). pathGamma's second import now goes into the 16-file bay (`bay16[1]`), not into the code part. The bay link is then 2/16 against the part's 1/6, so the bay wins on density, under the floor or without it. The test still fails if the 16-file sub-folder stops being one group (mutant D).
- Round 2's two review repros, and every Round 1 and Round 2 test, still pass unchanged.

### Tables (main against branch, Round 3 harness)

Each cell gives three things:
- the largest six buildings;
- part-less plain buildings over plain buildings (an approximation, the same for both columns; single-file entry buildings are left out);
- the building holding `src/main/codeGraph.ts`, as its name and its code files over its members.

The harness's counting differs from Round 2's, so only compare within this table.

| World | main | branch (Round 3) |
|---|---|---|
| groupcap, src only (782 files), cap 60 | 34,30,30,28,27,27; 38/58; codeGraph 7/13 | 34,30,28,27,27,25; 35/58; **codeGraph 7/20** |
| groupcap, src only, cap 40 | 65,56,48,48,43,42; 32/38; codeGraph 7/40 | 82,62,52,43,43,41; 29/38; exportIpc 7/82 |
| groupcap, whole repo (2251 files), cap 60 | 110,109,106,87,85,82; 44/57; compile 7/49 | 110,109,106,85,84,82; 42/57; fileSnapshot 7/45 |
| groupcap, whole repo, cap 40 | 326,286,219,199,123,117; 30/37; worldGatewayTransport 7/219 | 216,212,211,203,198,167; 30/37; worldGatewayTransport 7/203 |
| branch+B, src only (787 files), cap 60 | 34,30,30,28,27,27; 39/58; **ipc 7/24 (the original failure)** | 34,30,28,27,27,25; 36/58; **codeGraph 7/20** |
| branch+B, src only, cap 40 | 65,53,48,48,43,42; 32/38; codeGraph 7/40 | 82,62,52,43,43,41; 29/38; exportIpc 7/82 |
| branch+B, whole repo (2262 files), cap 60 | 116,109,106,87,85,82; 44/57; compile 7/49 | 116,109,106,85,84,82; 42/57; fileSnapshot 7/45 |
| branch+B, whole repo, cap 40 | 331,286,219,199,123,117; 30/37; worldGatewayTransport 7/219 | 331,216,211,203,167,131; 30/37; worldGatewayTransport 7/203 |

What the table shows:
- **At the default cap of 60, the branch's largest buildings are at or below main's in every world** (Round 2: 103 where main had 87, and 43 where main had 34). The branch has fewer part-less buildings than main in every world but the whole repo at cap 40, where the counts are equal.
- **On branch+B the code graph's building is a part named `codeGraph`** (7 of 20). It is 7/24 `ipc` on main, which is the original failure, and worldAcceptance passes on both trees.
- **At cap 40, src only, the largest building is 82 against main's 65.** Round 2 had 100 to 102. This is still a departure. At cap 40 the code graph is no part on main either (7/40), so the name pin does not apply there.
- At cap 40 for the whole repo, the branch's largest building is 216 or 331, against main's 326 or 331.
- **Same members, different name** (cap 60, src): transcriptWatchers became claudeSessionList, sessionReflectPass became mnemeReflex, and SwarmDashboard became swarmBridgeManager. On branch+B, mcpIpc also became linkedHost.
  - Each is a part named by its own files where main's front door ranked by outside importers.
  - In the whole repo, pairingRoom became `env.d`, and three test-only parts take another test of their own group.

## 2. Names

**Changes** (header step 5, PENDING SIGN-OFF):
- A part is named after the member of its own group that comes first by its own files alone, in this order:
  - not a test;
  - reach inside the building;
  - path order with case ignored;
  - the exact path.
- Outside importers and the importer total no longer rank a part's name.
- If the part's group holds only tests and the building has a non-test file that fits, the building takes the front door's name, which is the non-test front door (R2-m1).
- A building with no part keeps main's front door, and ids and anchors are unchanged.

**Tests** (worldGroup, all failing before the change):
- "names a part from its own files only, so an import from another district into one of them renames nothing (Codex repro)", Codex :93. The name is codeAlpha before and after the edit, with the same members and id.
- "names a part the same after a case-only rename of one of its files (Codex repro)". The name is codeAlpha after `codeBeta` becomes `CodeBeta`. Tied paths give `CodeAlpha` before `codeAlpha`, so the case-insensitive comparison comes first and the exact path breaks the tie.
- "names a part the same when an unlinked file joins its folder (Codex repro)", Codex :127. The name is codeFile0 both times, with the same members and id.
- "names a part of test files only after the non-test front door (review repro)", R2-m1, three cases:
  - three tests plus non-test helpers give `guardTwo`;
  - a mixed part gives its non-test member;
  - a building of tests only keeps its test name.

**What stability this gives, and what it does not.** I stopped at what can be had without a bigger change:

- **Achieved.** A part's name depends only on the building's own members, their links inside the building, and their paths.
  - An import edit in another district, or a case-only rename, cannot rename a part whose members are unchanged.
  - An unlinked file in a neighbouring folder cannot either, as long as the folder's group stays the same.
  - In Codex :127 the folder goes from 16 to 17 files, so the group does switch, from the whole sub-folder to the codeFile family. The name holds only because codeFile0 leads both groups. That is limit 1 below.
- **Not achieved, limit 1: the part group follows the folder's file count.** A probe shows it:
  - `src/a/sub` holds ten one-word files and six `zebraA*` files, a clique of 16. It is one group, named `apple`.
  - Add one unlinked file, `unlinked.ts`. The building's 16 members and its id are unchanged, but the folder's group becomes the zebraA family, so the building is renamed `zebraAa`.
  - Why: the part key is a whole small sub-folder (FAMILY_FOLDER_MAX = 16 files or fewer) or else a name family, and it counts every file in the folder, members or not. A file added to or removed from a folder at 16/17 files can switch a building's group, and with it the part and the name, though the building's members are the same. Keying the part on members only would break invariant (a), that the part counts are step 3's family partition. Mutants #5, #17, F and J are equivalent only because of that invariant, so this is a step 3 change. Not attempted.
- **Not achieved, limit 2: a building with no part keeps main's front door.** That ranking counts importers from other districts, as the plan's step 5 has it, so an import edit elsewhere can still rename one. Making those names local too changes every non-part building's name, and that departs from the spec'd front door. Your call.

## 3. Mutants (44 by hand on the final code: 39 killed, 5 argued equivalent)

The worldGroup and worldAcceptance tests (120) were run against each mutant. group.ts was restored byte-for-byte after the run.

| Mutant | Result |
|---|---|
| F1 floor dropped (any A link spares, i.e. Round 2) | killed (7) |
| F2 floor `>=` to `>` | killed (1), the 9-file boundary case |
| F3 floor factor 2 | killed (5) |
| F4 floor factor 4 | killed (1), the 10-file boundary case |
| F5 floor ignores the A link's size | killed (5) |
| F6 floor ignores the densest link's size | killed (5) |
| F7 spare always true | killed (14) |
| F8 spare never set | killed (12) |
| F9 cut ignored on the spared pick | killed (12) |
| F10 pass counter not advanced | killed (12) |
| F12 a link with no part counts as keeping | killed (4) |
| F13 the spared pick may be a fixed building | killed (1), by a new test ("... never for a denser process building") |
| F14 gate drops "the densest is a part" | survived: equivalent (below) |
| F15 gate drops "the densest would dissolve" | survived: equivalent (below) |
| F11 the loop drops its fixed check | equivalent, by invariant (b), as in Round 2 |
| H density ignored in `densest` | killed (8) |
| C, D, #5, the keepsPart and partOf mutants, mergedTop drops b's second, offer drops its second slot, the merge keeps old counts, the seed-folder check | all killed |
| mergedTop offers b first, offer tie goes first | equivalent, by invariant (a), as in Round 2 |
| N1 naming ignores the part | killed (6) |
| N2 a test-only part always names the building | killed (1) |
| N3 a non-test part loses to the front door | killed (6) |
| N4 (`pick === undefined` dropped) | survived; the check was redundant (a part member that fits makes the front door defined), so I removed it from the code, and the mutant no longer exists (not counted) |
| N5 a building of tests only drops its part's name | killed (1), by a new case in the R2-m1 test (a test-only building whose front door is a test imported from outside keeps its part's test name) |
| N6 the part name ranks by outside importers (main's ranking) | killed (3) |
| N7 the part name ignores the entry/district skip | killed (1) |
| N8 to N14: the `leads` order (drop or flip non-test, reach, case-insensitive path, exact-path tie) | all killed (1 to 5 each) |

**F14 and F15 are equivalent.** They widen the gate that decides whether the C links are looked at at all. When the densest link is A or B, it is never cut, and it stays the densest among what is left, so passing over C links cannot change the pick. The gate only saves the loop, and the code comment says so. No test can tell them apart from the code.

**F11 is equivalent by (b).** Fixed buildings have no part while a plain building looks at them, so the loop's `partOf(o) === ''` return already skips them. The invariants comment now says this holds in Round 3 too.

## Gates

- **Coverage:** src/main/world is at 100% statements, branches, functions and lines. That run was the world tests plus lumopolisOpen: 2042 tests passed and 7 were skipped.
- **typecheck** (node, web and test) is clean, and **eslint** on the changed files reports 0 problems.
- **Text tests:** the world card, label and ask text tests ran with the world tests and all pass.
- **Branch:** worldGroup has 107 tests. With worldAcceptance (13) and worldCompile, 292 pass.
- **Branch+B** (`termpolis-groupcap-b`, this round's group.ts and worldGroup.test.ts on top of Round 2's copies): worldGroup, worldAcceptance and worldCompile pass, 292 tests. The code graph's building is a part named `codeGraph`, 7 of 20.
- **Stage cache:** it stays at version 10. Main is at 9, so the one bump this branch makes already regroups worlds compiled before it.
- **Full suite with coverage**, held under suite.lock (created when absent, removed after):
  - Test files: 1139 passed and 5 failed. Tests: 32715 passed and 9 failed.
  - All files: 99.35 / 98.7 / 99.03 / 99.67, with no threshold error.
  - Each failing file was rerun alone:
    - accountsChooserE2eMock: 35 of 35 pass.
    - codeIngest: 27 of 27 pass.
    - mainThreadHotPaths: 18 of 18 pass.
    - worldGitHttps: 6 pass and 3 are skipped (the CI-only tests).
    - scopedWatchRealFs: 6 of 6 pass. This file is not on the known load-only list, but it fails only under the full-suite load, and it does not touch the grouping.

## Soaks (143567b9; `e2e/world*.spec.ts`, copies [1, 2], then a world-visual rerun)

- **Windows** 46029103264: clean. 8 jobs, 0 failed, 0 flaky, 0 retries.
- **Ubuntu** 46029097555: one test failed, `e2e/world-visual.spec.ts:834` ("3. this repository (Termpolis) keeps its labels apart and its clicks true"), in e2e (4, 2). It failed on the first try and on retry #1. Every other test passed in every job.
  - The message was `termpolis/neon: headroomAdaptiveSteering.test, an end of "reads 1 setting", is not in view`, from the probePoint check at :714.
  - The screenshot shows two tall towers side by side in the tests district, mcpAdapterDataDir.test and headroomAdaptiveSteering.test. In the line close-up, one hides the other.
- **Ubuntu rerun** 46032103134: `e2e/world-visual.spec.ts` only, copies [1, 2, 3, 4], same sha. All 16 jobs ran to the end.
  - Test 3 runs in shard 1. Copies 1, 2 and 4 passed it. Copy 3, e2e (1, 3), failed both tries with the same message about the same building and line.
  - Every other world-visual test passed in all 16 jobs.
  - Together with the first ubuntu soak, test 3 failed in 2 of 6 ubuntu copies. A copy that fails fails again on its retry, so a retry does not mask it.
- **macOS**: held until A2.1 lands, as ruled in Round 2.

### What the ubuntu failure depends on (for sequencing with SHOT)

- **It is not a grouping change.** The two buildings have the same members on main, in Round 2 and in Round 3:
  - headroomAdaptiveSteering.test, 106 files, id `b-tests-electron--headlessexec-test`;
  - mcpAdapterDataDir.test, 32 files, id `b-tests-electron--mainagentintegrationipc-test`.
- Round 2 already gave them these names, and its ubuntu soak was clean.
- **What Round 3 changed is the tests district's other building sizes.** It has 21 buildings instead of 22, with sizes 110, 106, 85, 82, 82, 78 and so on. The district's layout therefore moves, and these two towers now stand next to each other.
- **The check fails when two things meet:**
  1. Test 3 aims at whichever building and line label it happens to pick (aimAtABuilding, then the first clickable `.lw-edge`). That pick is why some copies pass and others fail.
  2. The renderer's line close-up (`searchLineShot` / `lineShot` in `src/renderer/src/world/engine/threeRenderer.ts`) finds no camera view in which both ends of a line are unhidden when a tall neighbour stands beside one end.
- **This is the occlusion that SHOT fixes.** I left the renderer and the spec alone, as ruled. With SHOT landed first, GROUPCAP's ubuntu soak should be re-run on the rebased sha. Until then, GROUPCAP makes `world-visual.spec.ts:834` flaky on ubuntu, in about 1 copy in 3.

### Whole-repo sizes against the "85/90" in the brief

- At cap 60 the whole repo's largest buildings are 110, 109, 106, 85, 84, 82 on the branch, against 110, 109, 106, 87, 85, 82 on main.
- The brief's "whole repo 85/90" matches the fourth and fifth largest. The three above them (110, 109 and 106) have the same sizes on both trees, so Round 3 neither grows nor shrinks them.

### Leftovers

- Both node_modules junctions (termpolis-groupcap and termpolis-groupcap-b) are removed, and both worktrees are kept.
- `termpolis-groupcap-b` holds this round's group.ts and worldGroup.test.ts, uncommitted, on top of the Round 2 copies.


# Round 4 (ceiling, .d.ts, name limit)

Commit: **d3d1ea28ce65d1db83e6fefe3f68f97fcdd02c8e** on `batch/groupcap` (parent 143567b9). Files: `src/main/world/group.ts`, `tests/electron/worldGroup.test.ts`.

## 1. Ceiling (Codex MAJORs a and b)

**The rule** (PENDING SIGN-OFF in header step 4 and the capTarget doc):

- Step 4 runs the plan's own cap first, on copies of every piece of merge state, passing no link over (the run `planCap: true` returns). Its largest building is the **ceiling**. The state is then restored and the real run follows.
- In the real run, capTarget passes a link over only into a building that stays at or under the ceiling with the merged building in: `bSize[r] + bSize[b] <= ceiling`. Otherwise the plan's pick stands for that merge.
- **Whole-run guard.** If the real run still ends with a building above the ceiling, the plan's run stands for the whole map. Step 5 reads only the union-find result, so swapping that result is the whole fallback.
- So by construction, **no building on the branch is larger than the largest the plan's rule makes on the same input.** The plan's rule is main's step 4: `planCap` gives exactly main's grouping (planDiff 0 on 3,000 seeds, below).
- Order independence is kept: both runs are the same deterministic heap loop, and the guard compares sizes only.

**Why it is stricter than the ruled `max(ceiling, own + module)`.** I built the ruled form first and measured it:

- With the receiver allowed to grow to its pre-pass-over size plus the module, 5 of 1,000 seeded random projects ended above main's largest (worst +11 files), and Codex (a)'s 36-file platform came out at 43.
- With the strict per-redirect check alone (`<= ceiling`), 3 of 1,000 still ended above: seed 48 (64 against 61), 507 (62 against 51), 752 (57 against 54). A pass over that is under the ceiling itself still changes the sizes later merges see, and main's own rule can then grow a building past main's largest.
- With the strict check plus the whole-run guard: 0 of 3,000.

**Property test** (worldGroup "building cap ceiling ..."): seeded random projects of one to four districts with 6 to 65 groups each (name families, small sub-folders, loose files with tests and `.d.ts`, a tenth of the groups 15 to 54 files), linked inside at a random density and across, more often into a few hubs.

- The suite runs 400 seeds by default (`WORLD_GROUP_SEEDS` raises it). It fails if any seed's largest building is above `planCap`'s, and asserts that passes over still change the map on more than 1 in 20 seeds.
- Offline, against main's real group.ts (copied in as a module for the run, then removed) at cap 60, 3,000 seeds: **over 0, worst 0, planDiff 0** (`planCap` equals main on every seed), and the branch's map differs from main's on 473 of 3,000 (15.8%).
- **Timing**: 3,000 projects grouped in 46.9 s on the branch against 43.4 s on main, +8%. That is the second cap run; the guard's own cost is one pass over the sizes.

**Tests** (worldGroup):

| Test | Uncapped | main (cap 60) | Round 3 | Round 4 |
|---|---|---|---|---|
| Codex (a), 36-file platform, ten modules | 70 | largest 36 | 106 | 36 |
| Codex (a), 37-file platform | 70 | 37 | 37 | 37 |
| Codex (a), 42-file platform | 70 | 42 | 112 | 42 |
| Codex (b), 16-file service, 28-file adapters | 77 | 28 | 107 | 28 |
| Chain of modules into a 42-file platform | 70 | 42 | 42 | 42 |

- The Round 3 column is Round 3's group.ts run on these tests (36, 42 and Codex b fail there; 37 and the chain already passed). Each test asserts the plan's and the branch's largest, that both end with 60 buildings, and that reversing and reverse-sorting the files and every file's imports gives the same grouping.
- "passes over a link only into a building no larger than the plan would make its largest": with nothing else on the map, the plan's largest is 10 files and wave taking the mixed building would make 11, so the plan's pick stands. A building of 10 files elsewhere keeps that; one of 11 makes the room, and wave takes it (the boundary, `<=`).
- "keeps a pass over that fits under the ceiling while another district falls back to the plan": two districts in one map, one pass over fits (11 at a ceiling of 11), the other would make 13 and takes the plan's pick.
- "starts the passes over from the state the plan's run started from": seeds 1, 5, 11 and 30, where no pass over applies, give the plan's map. (Added after mutant C12 survived: sharing the name-stem maps between the two runs changes 420 of 1,500 seeds, and no fixture saw it.)
- "caps by the plan alone with planCap" and "falls back to the plan's whole map ..." (seeds 48, 507 and 752 equal the `planCap` grouping).
- **12 older small-fixture tests** in "building cap keeps parts" now carry a ballast district (`src/z`, a 24-file clique) and one more cap. In those fixtures the pass over's receiver was the map's largest building, which the ceiling now forbids; the ballast gives the room, so each test still checks what it checked. No assertion was changed.

## 2. R3-m1: type declarations

- `DECLARATION = /\.d\.[cm]?ts$/` joins TEST_NAME in front-door and part-name ranking: a `.d.ts` is never a front door or a part's name while a non-test, non-declaration member fits.
- Test: the mneme tests plus `env.d`, guardTwo and hostThree name the building `guardTwo` (it was `env.d` with the fix reverted); tests plus `aaa.d` alone keep a test's name; `.d.mts` and `.d.cts` (imported as `.d.mjs`, `.d.cjs`) rank the same (added after mutant D3 survived). In the whole repo, pairingRoom is named pairingRoom again.

## 3. R3-m2: wording

- Header step 5 now carries "Known limit (ruled for 2.0, groupcap review R3-m2)": a part's group, and so its name, depends on how many files its folder holds (FAMILY_FOLDER_MAX), so one unlinked file added to a folder of 16 can move the name (apple to zebraAa). The same tree always gives the same name, and a recompile that keeps untouched buildings (touchedBuildings, fromPrevious) keeps the old one.
- The commit subject no longer says an unlinked file "renames no part".

## 4. Four trees (cap 60, and cap 40 for reference)

Largest six; the building holding `src/main/codeGraph.ts` (name, code files over members). Same inputs as Round 3.

| Tree | Files | Cap | main | Round 3 | Round 4 | R4 = | ms (median of 15) main / R3 / R4 |
|---|---|---|---|---|---|---|---|
| groupcap src | 782 | 60 | 34 30 30 28 27 27; codeGraph 7/13 | 34 30 28 27 27 25; codeGraph 7/20 | 34 30 28 27 27 25; codeGraph 7/20 | R3 | 23.4 / 24.3 / 24.9 |
| groupcap src | 782 | 40 | 65 56 48 48 43 42; codeGraph 7/40 | **82** 62 52 43 43 41; exportIpc 7/82 | 65 56 48 48 43 42; codeGraph 7/40 | main | |
| groupcap whole | 2251 | 60 | 110 109 106 87 85 82; compile 7/49 | 110 109 106 85 84 82; fileSnapshot 7/45 | 110 109 106 85 84 82; fileSnapshot 7/45 | R3 | 48.1 / 53.2 / 56.9 |
| groupcap whole | 2251 | 40 | 326 286 219 199 123 117 | 216 212 211 203 198 167 | 216 212 211 203 198 167 | R3 | |
| branch+B src | 787 | 60 | 34 30 30 28 27 27; ipc 7/24 | 34 30 28 27 27 25; codeGraph 7/20 | 34 30 28 27 27 25; codeGraph 7/20 | R3 | 17.6 / 16.7 / 17.8 |
| branch+B src | 787 | 40 | 65 53 48 48 43 42; codeGraph 7/40 | **82** 62 52 43 43 41; exportIpc 7/82 | 65 53 48 48 43 42; codeGraph 7/40 | main | |
| branch+B whole | 2262 | 60 | 116 109 106 87 85 82; compile 7/49 | 116 109 106 85 84 82; fileSnapshot 7/45 | 116 109 106 85 84 82; fileSnapshot 7/45 | R3 | 39.6 / 40.9 / 49.0 |
| branch+B whole | 2262 | 40 | 331 286 219 199 123 117 | 331 216 211 203 167 131 | 331 216 211 203 167 131 | R3 | |

- "R4 =" is which tree's buildings (by members) Round 4 equals exactly.
- **At cap 60 Round 4 is Round 3 on all four trees**: no pass over Round 3 made there went above main's largest, so the ceiling takes none back. The largest building is never above main's.
- **At cap 40 the ceiling does what Codex asked on the src trees**: Round 3 grew exportIpc to 82 files against main's largest 65; Round 4 falls back to main's map there (the whole-run guard). On the whole trees Round 3 was already under main's largest (216 against 326, 331 against 331), so Round 4 keeps Round 3's map.
- **Timing**: the whole repo groups in 56.9 ms against main's 48.1 (+18%, median of 15 in one process); the src trees within 1.2 ms. Over 3,000 random projects the cost is +8%. The extra is the plan's run on copied state (the links map is cloned once per run).
- The four-tree run used the Round 4 code before two refactors that do not change any result (the guard picks the union-find result only, since step 5 reads nothing else; Links.clone lost a dead branch). The 119 worldGroup tests and the property test pass on the committed code.

## 5. Mutants

Each mutant run against worldGroup + worldAcceptance + worldCompile (303 tests at the time); all restored after (cmp).

| Mutant | Result |
|---|---|
| C1 per-redirect `<=` to `<` | killed (2) |
| C2 per-redirect check dropped | killed (1) |
| C3 the ruled form, `<= max(ceiling, own + module)` | killed (1) |
| C4 whole-run guard dropped | killed (2) |
| C5 guard ignores planCap | killed (2) |
| C6 guard `>` to `>=` | killed (16) |
| C7 guard always takes the plan | killed (17) |
| C8 ceiling one larger | killed (1) |
| C9 plan run passes links over too | **equivalent**: the plan run is then the real run, and the guard falls back to it when it goes over; 0 of 1,500 random seeds differ. The `plan` flag only keeps the plan's run main's (planCap is then not main), which the 3,000-seed planDiff 0 shows; no small fixture separates it, so it stays as documented intent. |
| C10 state not restored before the real run | killed (41) |
| C11 links not cloned (shared with the plan run) | killed (22) |
| C12 name-stem maps shared, not copied | survived, then **killed** by the new "starts from the state the plan's run started from" test (420 of 1,500 seeds differ) |
| C13 Links.clone shares maps | killed (3) |
| D1 DECLARATION dropped | killed (1) |
| D2 DECLARATION matches every .ts | killed (3) |
| D3 DECLARATION only `.d.ts` | survived, then **killed** by the `.d.mts`/`.d.cts` case |

## 6. Gates

- **Coverage** (all world tests plus lumopolisOpen, `--coverage.include=src/main/world/**`): src/main/world at **100%** statements, branches, functions and lines.
  - The first run showed 1 branch short, in the new `Links.clone`: its `if (m)` was always true, because forEach skips array holes. I dropped the dead branch (an undefined slot would copy to an empty map, which reads the same). group.ts is now at 965/965 statements, 506/506 branches, 153/153 functions and 764/764 lines.
- **Typecheck**: node, web and test projects are clean.
- **Lint**: eslint is clean on group.ts and worldGroup.test.ts. Prettier was not run.
- **Tests**: worldGroup has 119 tests; worldGroup + worldAcceptance + worldCompile pass 303/303 (before the last two tests were added).
- **Full suite** under suite.lock (taken 23:17, released 23:33): 32,698 passed, 32 failed, in 10 files. Every failing file passes when rerun alone:
  - accountsChooserE2eMock: 35 of 35.
  - codeIngest: 27 of 27.
  - debUpdateRunner: 13 passed, 4 skipped. Not on the known list; a load-only failure, unrelated to grouping.
  - gitHookE2E: 19 of 19.
  - gitSafetyHarness: 32 passed, 1 skipped.
  - mainDisconnectAgentsExit: 6 of 6.
  - mainThreadHotPaths: 18 of 18.
  - worldGitHttps: 6 passed, 3 skipped (the CI-only tests).
  - worldGitLogin: 27 of 27. Not on the known list; a load-only failure, unrelated to grouping.
  - worldScenarios: 14 of 14.
- In the earlier world-only coverage run, worldGitSource ("an AbortSignal resolves only after the child has exited") and worldGitHttps also failed under load. Rerun alone, they pass 88/88 and 6+3 skipped.

## 7. Soak

- **Windows** 46105694914 (d3d1ea28, `e2e/world*.spec.ts`, copies [1, 2], windows-latest): **clean**. 8 jobs, 0 failed, 0 flaky, 0 retries.
- **Ubuntu**: not run, as ruled (no ubuntu world-visual soak until SHOT lands). At cap 60 Round 4's buildings equal Round 3's on the whole repo, so the known `world-visual.spec.ts:834` occlusion flake from Round 3 should still reproduce until SHOT lands.
- **macOS**: held until A2.1, as ruled.

## Leftovers

- The node_modules junction in termpolis-groupcap is removed, and the worktree is kept. termpolis-groupcap-b had no junction left, and is unchanged this round.
- Scratch harnesses (zzProp, zzFour, zzMut and the main/R3 copies of group.ts) stayed in the session scratchpad. None is in the commit, and src/main/world has no zz files.

# Round 5 (ceiling only, no fallback)

Commit: **7ae62999** on `batch/groupcap` (since replaced by round 6). The whole-map fallback was removed; the plan-run ceiling and the per-link check stayed.

- Gate a: worst +22% over the plan's largest (seed 507 of 3,000); no pass-over took a receiver above the ceiling. Gate b: no breach in 12,000 one-file edits; the mean was 1.47 buildings an edit and the max 11, both the same as main's. Gate c passed.
- Codex's round 4 ballastFile14 repro: 1 building changed.
- Four trees at cap 60: R5 = R3 = R4, with 12-14 buildings moved against main.
- Mutants: all killed except C9, which is equivalent.
- Windows soak **46118935648**: success, with every shard passed (15/15, 23/23 and 24/24), 0 failed, 0 flaky and 0 retries.
- Full suite: 11 failures in 7 files, all from load. The alone-reruns were stopped once the R6 ruling made this design moot. secureFile.integration was among them, which is new to the known list.
- **Codex Round 5: HOLD.** Adding src/z/ballastFile10.ts raised the ceiling from 10 to 11 and unlocked 29 pass-overs, so 59 of 60 buildings changed (main: 1), and removing it did the same (gate b). A later ordinary merge grew an 11-file receiver to 15 (+36%, gate a).

# Round 6 (step 4 back to the plan's rule)

Commit: **54751ba92dbe004da570d2194a9629c52c75f907** on `batch/groupcap`, rebased onto d0610c66 (SHOT). It was first 73e979c7 on 572f6c2c. One commit on top of the six earlier rounds; against main the branch is 6 files, +250/-7.

## 1. What changed

- **group.ts is main's file plus four lines.** The pass-over code, part counts, plan-run ceiling and the `planCap`/`trace` options are gone, and PART_MIN and PART_LINK_FLOOR are no longer exported. What remains:
  - `DECLARATION = /\.d\.[cm]?ts$/`, ranked with tests in step 5 (R3-m1);
  - the step 5 header wording for it;
  - the step 4 header note: pass-over grouping is deferred until after 2.0 (groupcap R6).
- The world-view-1 plan (step 4 of the groupProject task) carries the same deferral note.
- **Identical to main? No, for names only.** Step 4 matches main for every input. A building whose front door main picks as a .d.ts/.d.mts/.d.cts file is named after a code member instead. So STAGE_CACHE_VERSION stays at 10, and its comment and the worldCompile test name now give that reason.
- worldAcceptance's "names the code graph building after one of its own code files" stays. It passes on main's rule: the code graph building is "codeGraph", 13 files.

## 2. Tests (worldGroup, "building cap stability and names (groupcap)")

- **Churn guard (gate b, on main's rule)**: 400 seeded projects × 4 one-file edits (WORLD_GROUP_SEEDS raises it). No edit may change more than 15 buildings (a quarter of the cap; rounds 4 and 5 reached 51 and 59), and the mean must stay at or below 2 (round 5 measured 1.47 on main's rule).
- **ballastFile14 (Codex round 4)**: 14 -> 15; 1 building changed each way, with no new id.
- **ballastFile10 (Codex round 5, probe ceiling.test.ts:46 rebuilt)**: 10 -> 11; 1 building changed each way, with no new id.
- **Wave hub (Codex round 5, probe :68)**: stays at 11 files (round 5 grew it to 15).
- **R3-m1 naming**: .d.ts, .d.mts and .d.cts rank after code; with only tests and a declaration, path order decides.
- TDD check: on main's group.ts only the R3-m1 test fails. On round 5's group.ts, the ballastFile14, ballastFile10, wave hub and R3-m1 tests fail.
- worldGroup: 74 passed.

## 3. Mutants (DECLARATION)

| Mutant | Result |
|---|---|
| drop `\|\| DECLARATION.test(...)` | killed (R3-m1 test) |
| `/\.d\.ts$/` (no .d.mts/.d.cts) | killed |
| no `$` anchor | survives: it differs only on a name like `x.d.tsx`, which is no declaration form TypeScript uses. Equivalent in practice. |

## 4. Acceptance on main + B (b9d27627 rebased onto 572f6c2c, and again onto d0610c66, in the scratch worktree termpolis-gcb6, now removed)

**"makes each part dominate its building" FAILS on main + B under main's step 4**, on 572f6c2c and on d0610c66 alike. It fails the same way with round 6's group.ts (the .d.ts ranking changes no membership here).

- Part `src/main/codeGraph.ts` lands in **b-src-main--ipc "ipc"**: 7 of 24 files are its own; the largest other group is src/main/workflow/workflow (3). It needs 7 × 3 ≥ 24.
- **Why:** B adds five files to src/renderer/src/world/engine (holoMarks, holoPalette, holoShaders, holoSlab, holoStage). Main's step 3 leaves engine as two clusters of 11: index and the threeRenderer side. On main, the cap's last merge takes that 11-file threeRenderer cluster into index, giving one 22-file engine building.
- With B, the threeRenderer cluster holds 16 files and is no longer smallest. The same merge slot goes to the next smallest building: the 11-file ipc/workflow building in src/main (it ties the 11-file index cluster and wins on path order). It merges into the 13-file codeGraph building, giving 24 files named "ipc".
- Only 3 buildings differ from main: codeGraph 13 + ipc 11 become ipc 24, and engine 22 becomes engine index 11 + threeRenderer 16.
- **What B would need** (any one):
  1. Keep engine one step-3 cluster: link the holo files and the index side densely enough that the two engine clusters merge in step 3 (cross-edge density above MERGE_DENSITY). That needs one fewer cap merge, and main's other merges, codeGraph's included, stay as they are.
  2. Leave the threeRenderer cluster at no more than 10 files, so it stays the smallest and the cap merges it into index as on main. This means putting the holo code in fewer files, or folding it into existing threeRenderer-side files.
  3. Lower the project's building count by one anywhere else.
- Moving the holo files to an engine/holo/ sub-folder does NOT help: that is a new 5-file family. It merges first into the threeRenderer cluster (16), and the same slot falls to ipc.
- A pass-over rule would fix it in group.ts, but that is the post-2.0 work.

## 5. Gates

- **Typecheck** (`npm run typecheck`: node, web, test): clean. **Lint** on the changed files: clean.
- **Coverage**, src/main/world: **100%** statements, branches, functions and lines with every world test plus lumopolisOpen.
  - The world-only run listed lumopolisOpen.ts at 0, since its test is not a world* file. Run with its own test, it is full.
  - 6 load timeouts in 5 real-git files: worldGitHttps, worldGitLogin, worldGitTree.process, worldHost and worldScenarios. Alone they pass: 6 (+3 skipped), 27, 2, 122 and 14.
- **worldGroup** 74/74. **worldAcceptance + worldCompile**: 185/185.
- **Full suite** (under suite.lock, on 73e979c7): 32,848 tests, 26 failures in 10 files, all from load.
  - Alone they pass: secureFile.integration 11, codeIngest 27, debUpdateRunner 13 (+4 skipped), gitHookE2E 19, memoryPrimerHook 37, worldGitHttps 6 (+3 skipped), worldGitLogin 27, worldScenarios 14, and mainThreadHotPaths 18 on the second run.
  - gitSafetyHarness still failed alone, twice: 2-3 of 33, filter clean / diff.external / diff driver. Each case ran 125-159 s, so the machine was loaded. It is on the known load-only list, and this change touches no git code.
- **After the rebase onto d0610c66**: worldAcceptance + worldCompile + worldGroup 259/259; typecheck clean.

## 6. Soaks

- On 73e979c7:
  - Windows **46126964626** (world*.spec.ts, copies 1 and 2): success; every shard passed (15, 23 and 24 tests), 0 failed, 0 flaky, 0 retries.
  - Ubuntu world-visual **46128709903** (ubuntu-24.04): success; 15/15 in both copies, 0 flaky, 0 retries.
  - The first Ubuntu run, 46126975806, used ubuntu-latest (26.04), where Playwright has no chromium. Every shard failed at setup; that is not a test result.
- On 54751ba9 (after SHOT):
  - Ubuntu 24.04 world-visual **46132198669**: success; 15/15 in both copies, 0 flaky, 0 retries.
  - Windows **46132196302**: success but NOT clean. 1 flaky: SHOT's "dragging the pane divider with a line card open stays smooth" (world-responsive.spec.ts:1470). Its worst resize took 23.3 ms against the 16 ms budget on the first try and 8.3 ms on the retry (software, 60 buildings). That is a frame-time budget on SHOT's resize path, and grouping is unchanged in membership from main, so this is SHOT timing noise, not GROUPCAP.
  - Windows rerun **46135534740**: success and clean; every shard passed (23, 24 and 15 tests, both copies), 0 failed, 0 flaky, 0 retries.

## Leftovers

- termpolis-gcb6 (the main+B scratch worktree) is removed: its junction was taken out first, and main's node_modules is intact. The termpolis-groupcap junction is removed at the end; that worktree is kept.
- R6 has no zz files in any worktree.
