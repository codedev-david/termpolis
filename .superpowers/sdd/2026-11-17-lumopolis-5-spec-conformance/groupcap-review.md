# groupcap review, Round 1

Branch `batch/groupcap` at d4550376 against origin/main 68345c52. I reviewed it in a fresh detached worktree (`termpolis-gcrev`). For the B case I used a second worktree on origin/batch/look-b (b9d27627) with the branch's `group.ts` and `worldGroup.test.ts` copied in. Both are removed now, and nothing was committed.

**Verdict: HOLD.**
- The code is correct, deterministic and terminates.
- The rule is a real improvement over main for the B case.
- But on branch+B the code graph's building is named **"layout"**. It also keeps its part by a single file, so the problem the branch exists to fix is fixed in the test's numbers but not in what the user sees.
- Several mutants survive in the new tests.

Fix M1 (or at least put it in the sign-off and pin it) and the test gaps, then land.

## What I ran

- `npx vitest run tests/electron/worldGroup.test.ts tests/electron/worldAcceptance.test.ts --reporter=dot`: **98 passed** (2 files).
- **Comparison harness** (temporary test): builds the code graph, captures the snapshot and boundaries that `compileWorld` hands `groupProject`, then runs main's `group.ts` (`git show origin/main:...`) and the branch's on the same input, at caps 60/40/80/30. I ran it on four inputs:
  - this repo's `src/`
  - look-b's `src/`
  - this repo's `git ls-files` (whole repo)
  - look-b's `git ls-files`
- **Whole-repo largest buildings at cap 60:**
  - main: 110, 109, 106, 87, 85, 82
  - branch: 109, 106, 96, 85, 82, 80
  - This **confirms the report's numbers**. 47 of 60 buildings are identical; 13 differ.
- **Buildings with a part** (by an independent re-implementation of the part metric):
  - whole repo @60: 28 to 32
  - src @60: 34 to 40
  - look-b src @60: 33 to 41
- **Order and platform independence:** reversing `snap.files` and the boundary list gives byte-identical output (`orderStable: true` on all four inputs).
- **Synthetic timing** (20k to 100k files, 1 to 4 districts): outputs are identical to main's. Grouping is about 15 to 25% slower:
  - 20k files: 429 ms to 521/627 ms
  - 100k files: 1356 ms to 1575/1525 ms

## Correctness (no blocking issue)

- **Deterministic.** capTarget's comparison is a strict lexicographic order: (keeps, density by cross-multiplication, `bMin`). `bMin` is unique, so the result does not depend on the `near.forEach` order.
  - The part maps' iteration order comes from `bFiles` order, which comes from `files` sorted with the default code-unit `sort()`. No locale is involved.
  - Map order only affects which key wins a tie. `partOf` and `keepsPart` both require a strict `>` over the second group, so a tied key is never acted on.
- **Terminates.** The loop, the heap key and the `perDistrict` guard are unchanged. capTarget returns a building on every path main did.
- **mergedTop's top-two bookkeeping is exact for the values.**
  - Every key of `from` is offered with its merged count.
  - A key of `into` that is not offered is dominated: it is at most `into`'s second, which is at most a count already offered.
  - Keys can be wrong only on ties, which are filtered out as above.
- **Equivalent mutants #5 and #17: I agree.** Both rest on two invariants:
  - **(a)** Two plain buildings never share a part key. Step-3 families are atomic in `clusterFree` (group.ts:489-495), and `bParts` uses the same partition: dir plus stem, or a small non-seed folder.
  - **(b)** A fixed building only pops once its district has no plain building left.
    - Fixed keys sit above every plain key.
    - A plain item is dropped only when `perDistrict < 2`, that is when it is alone in its district.
    - So `keepsPart(b, o)` always sees two plain buildings, and the counts of fixed buildings are never read.
  - My mutants F and J below survive for the same reason.
  - Neither invariant is written down near the code. A later change that lets a fixed building be a link target, or lets a plain building skip the heap, would silently make the `into` handling and `v1 > v2` matter. See m5.

## Major

### M1. On branch+B the code graph's building is named "layout" and keeps its part by one file

**Where:** group.ts:980-1006 (capTarget) and the naming step.

**Repro.** Use origin/batch/look-b b9d27627 plus the branch's two files, then run `npx vitest run tests/electron/worldAcceptance.test.ts`. It passes 12/12, and the log shows:

```
"src/main/codeGraph.ts -> b-src-main--layout \"layout\" 7/20"
```

- On main without B it is `"codeGraph" 7/13`.
- On main+B it is `"ipc" 7/24`, which fails the test.

**Why it happens:**
1. Rule E's own choice sends the 7-file `src/main/repoFileList.ts` / `world/{evidencePath,folderSafety,folderWalk,group,layout,stageCache}` building into the code-graph building. The densest link was `world/cargoTypes.ts` at 4/7, but the code-graph building keeps its part at 4/13, a density 1.86 times lower.
2. That keep is decided by `7*3 >= 20`, with one file to spare.
3. The front door of the merged building is then `layout.ts`.

**Why it matters:**
- The acceptance file's stated bar is "recognisable by name with labelling off" (spec 5.3). Only `names the parts distinctly` guards it, and it cannot catch this.
- The report says the rule "keeps src/main's ipc files out of the code graph's building". That is true, but it does not mention that the building is now called layout.
- The next 1-file growth of that building dissolves the part again, and the acceptance check fails as before.

**Asks:**
- (a) Put this in the PENDING SIGN-OFF note, so David signs off on the whole picture.
- (b) Either pin the code graph's building name in worldAcceptance (for example, its name starts with `code`), as a test or as a recorded known failure, or follow up so a building with a part is named from that part's front door.

## Minor

### m1. No density bound: one stray import into a big part-less building beats many imports into a part

**Where:** group.ts:987.

- `keepsPart` returns true for any target without a part (group.ts:959), and the keep class is compared before density. So one import into a 40-file part-less hub wins over five imports into a 6-file part building.
- **Repro** (temporary test, in the same shapes as the new describe):
  - part: `src/a/{codeAlpha,codeBeta,codeGamma,guardTwo,hostThree,watchOne}`, a clique
  - hub: 40 bare `src/a/qa..` files, a clique
  - small: `src/a/{mixAlpha,nodeBeta,pathGamma,ruleDelta}`, a clique, with 5 imports into the part and 1 into the hub
  - Run with `maxBuildings: 2`.
  - main gives `mixAlpha 10, qaAA 40`. The branch gives `codeAlpha 6, mixAlpha 44`: the hub absorbs the 4 files and is renamed after them.
- **On this repo the departures are mild.** I logged every merge where the branch's target differs from the densest one: the densest was at most **4.76×** denser (whole repo: 27 departures, look-b src: 12). The 33× of the repro never occurs.
- **Is a bound clearly better? No.**
  - I tried "a keeper counts only if its density is at least 1/FLOOR of the densest".
  - FLOOR 4 and 3 keep all 98 tests green, including acceptance on branch+B (where the building is still "layout"), and fix the repro.
  - But FLOOR 4 makes the whole-repo largest building **133** instead of 109.
  - So "change only the destination, unbounded" is a defensible minimal fix. Pin the repro's behaviour with a test, and mention it in the sign-off, so the trade-off is chosen on purpose.

### m2. Surviving mutants: the new tests do not pin everything

I ran each mutant against worldGroup plus worldAcceptance and reverted it afterwards.

| Mutant | Where | Result |
|---|---|---|
| A: `(keeps ? 1 : -1)` to `(keeps ? 1 : 0)` | :987 | killed (2) |
| B: small-folder group counts the seed folder too | :924 | killed (6) |
| **C: part key drops the folder (`${fileStem[i]}`)** | :928 | **SURVIVED** |
| **D: small folder `<= FAMILY_FOLDER_MAX` to `<`** | :924 | **SURVIVED** |
| E: partOf third `*3` to `*2` | :954 | killed (2) |
| F: mergedTop offers t's top unguarded | :949 | survived, equivalent by (a)/(b) |
| G: keepsPart checks "any top" instead of `g === k1` | :962 | killed (1) |
| **H: density ignored among keepers (`: 0`, path order decides)** | :987 | **killed only by worldAcceptance** |
| I: target with no part keeps only if b has none | :959 | killed (4) |
| J: no part maps for process buildings (`b < firstPlain`) | :918 | survived, equivalent by (a)/(b) |

What each gap needs:
- **C:** a test with two same-stem groups in different folders of one district, for example `src/a/codeX*` and `src/a/sub/codeY*` with the sub-folder over 16 files.
- **D:** a test with a sub-folder of exactly 16 files.
- **H:** in "takes the denser of two links that both keep their parts" (worldGroup.test.ts:1091), the denser keeper (`qa..`, 1/7) is also first in path order (`qa < ra`). Swap the prefixes, so the denser one comes later, and the unit test kills H by itself.

### m3. The process-building test pins nothing the rule needs

**Where:** worldGroup.test.ts:1243, and the per-building maps at group.ts:918.

- "adds up a group a process building shares with the plain building it joins" still passes with mutant J, which builds no part maps for process buildings at all.
- By (b), the part counts of a fixed building are never read. So the maps built for process buildings, which can be large, are wasted work, part of the ~15-25% slowdown.
- **Suggestion:** skip fixed buildings in `bParts`, or note why they are kept. Then reword the test, or drop it.

### m4. The header and the PART_MIN doc say only part-holding neighbours are preferred

**Where:** group.ts:19-23 and :104-109.

- "A neighbour that stays a recognisable part ... is preferred over a denser one that would not." Part-less neighbours are also preferred over a denser part-dissolving one (group.ts:959), and that is where m1 comes from.
- `keepsPart`'s own comment is correct: "no part, or a part whose group still...". Say the same in the header and in PART_MIN.

### m5. Write the two invariants next to mergedTop/keepsPart

**Where:** group.ts:941-962.

Add one comment stating (a) and (b) from the Correctness section, and that #5, #17, F and J are equivalent only because of them.

### m6. The src-only map's largest buildings grow under the branch

These are the acceptance world's numbers, worth one line in the sign-off:
- src at cap 60: 34 to **43**. The new largest is "SwarmDashboard", 15 Accounts files among 43.
- src at cap 40: 65 to 88. look-b src at cap 40: 65 to 95 ("exportIpc").
- At cap 60 on the whole repo it improves: 110 to 109.

Part-less buildings absorb what part buildings refuse (m1). It is not a snowball like c7c3cb88's, but the trend is visible at lower caps.

## Report claims checked

- Whole-repo sizes: **confirmed**.
- 98 tests pass: **confirmed**.
- #5 and #17 are equivalent: **confirmed**, with the invariants above.
- "Changes only the destination; order and stopping point unchanged": **confirmed** by reading the code, heap key and loop. The outputs are identical to main on synthetic inputs where no part decides.
- "keeps src/main's ipc files out of the code graph's building": **true**, but see M1 about the name and the one-file margin.

# groupcap review, Round 2

Branch `batch/groupcap` at c0e4b994, re-reviewed from d4550376, against origin/main 68345c52. Setup as before: a detached worktree `termpolis-gcrev` with a node_modules junction, and `termpolis-gcrev-lookb` on origin/batch/look-b with the branch's files copied in. Both are removed now and nothing was committed.

What I ran:
- worldGroup, worldAcceptance and worldCompile: 278/278 pass.
- Mutants C, D, H and the literal-ruling mutant ("C is passed over whenever any link is not C"): killed 1, 1, 3 and 3, which matches the report.
- I captured groupProject's real inputs (snapshot and boundaries) from compileWorld for four trees: groupcap src, look-b src, groupcap whole repo and look-b whole repo. On each I ran main, Round 1 (E) and Round 2 (F). Reversing the file and boundary order gives identical output on all four.
- An instrumented copy of F logged every merge where F's target differs from the densest link.
- Synthetic magnet tests at cap 60, described below.

**Verdict: HOLD.** The fix is small. The naming, cache, mutant and Round 1 items are fine. But rule F has no density floor on the A link that licenses passing over a C link. At cap 60 that brings back both kinds of magnet: a part magnet bounded only by 3x its group, and Codex's part-less magnet whenever a module also has any weak A link. The header's guarantee, "a building with no part never draws in a module whose own part it would dissolve", is false. On this repo's worlds the effect at cap 60 is modest. Add a floor (R2-M1), then land.

## R2-M1 (Major). Rule F's A tier has no density floor, so a weak A link brings back both magnets

**Where:** group.ts:1010-1025 (capTarget). `spare` is set by any A link, however weak, and then every C link is cut.

**Repro.** Temporary test, using the worldGroup shapes, at `maxBuildings: 60`:
- P: a clique of G files `src/a/kelpAa..`, one name family.
- 59 parts Q_k: a clique of `p{k}Alpha/Beta/Gamma` plus 6 `u{k}xOne` (9 files, a part at 3 of 9).
- 59 modules M_k: a 7-file clique `m{k}aOne..m{k}gOne`. `m{k}aOne` imports w files of its own Q_k, and `m{k}bOne` imports `kelpAa` once.

Merging M_k into Q_k gives 3 of 16, which dissolves Q_k's part (C). Merging into P keeps P a part until P passes 3G (A). So F sends every M to P, even though the link to its own Q is 6.7x to 120x denser.

| Case | main | Round 1 (E) | Round 2 (F) |
|---|---|---|---|
| G=30, w=2 | largest 30 (kelp), then 16s | 86 | **86 "kelpAa"** (30 kelp + 56 m) |
| G=60, w=2 | 60, then 16s | 179 | **179** |
| G=60, w=6 (own link 6/9 against 1/60) | 60, then 16s | 179 | **179** |
| Two families, kelp and reef (30 each); each M has 3 links to its Q, 1 to kelp, 1 to reef | 46, 30, 16s | 95, 86 | **95 "m00aOne" with no part (kelp 30, m 56, p/u 9), and 86 "reefAa"** |

- **The last row is Codex's part-less magnet again.** Kelp's part dissolves on an early merge (main does the same, giving 46). After that its building has no part (B). Each later module has a weak link to reef (A), which cuts its dense link to its own part (C), and the part-less building wins on density over reef. Rule F only fixed the variant where no A link is present.
- **The A magnet is bounded only by 3G,** so a large name family (for example tests/electron's world* files) can reach about 3x its own size.

**On the real worlds the effect at cap 60 is modest.**
- The departure log at cap 60 found 11 to 20 departures per world. The A link that won, or the A link whose presence cut the C link, was at most **3.78x** less dense than the densest link (src: `directTyping.ts` 9 goes to `groqKeyStore` 17 at w1, where the densest was `consoleListHelper` 18 at w4).
- Largest buildings at cap 60: whole repo main 87 / F 103 ("primerLane", which holds codeGraph); src main 34 / F 43.

**A floor fixes every synthetic case.** I tried this: an A link sets `spare` only if `w_A * size_dense * FLOOR >= w_dense * size_A`, where "dense" is the densest non-fixed link (scratch copy `groupFF.ts`).

| Floor | Synthetic (all four rows) | groupcap src at cap 60 | look-b src at cap 60 | whole repo at cap 60 |
|---|---|---|---|---|
| none (F) | 86 / 179 / 179 / 95+86 | 43; codeGraph "codeGraph" 20 | 43; "codeGraph" 20 | 103 (codeGraph in primerLane 103) |
| 4 | **main's sizes** | 42; "codeGraph" 13 | 42; **"codeGraph" 20** | 90 (codeGraph in fileSnapshot 45) |
| 3 | **main's sizes** | 34; "codeGraph" 13 | 34; **"codeGraph" 20** | 85 (fileSnapshot 45) |

- With either floor, worldGroup plus worldAcceptance give 105/106 pass. The one failure is "takes a sub-folder of exactly FAMILY_FOLDER_MAX files as one group" (worldGroup.test.ts:1167). That test makes its 16-file A keeper (one link over 20 files) win over a much denser C link, so its weights would need retuning. It exists to kill mutant D (the folder-size boundary), not to pin density.
- On look-b, the code graph's building keeps both its name and its part with either floor, which is the M1 case.
- Round 1 m1 rejected a floor because FLOOR 4 grew the whole repo's largest building to 133. Under F the effect reverses: a floor brings the largest building down to 85-90, near main's 87.

**Ask:**
- Add the floor; 3 or 4 both work, and 4 is the gentler.
- Pin the two magnet shapes above as tests: the part magnet with G=30, and the two-family part-less case.
- Retune the FAMILY_FOLDER_MAX test.
- Update the header, PART_MIN and capTarget docs. Until the floor is in, the line "a building with no part never draws in a module whose own part it would dissolve" overclaims.
- If David prefers no floor, record the 3G bound and the two-family case in the PENDING SIGN-OFF note so the trade-off is chosen on purpose.

## R2-m1 (Minor). A part made only of test files is named after a test file

**Where:** group.ts:1155-1158 (`inPart`) and header step 5.

- **On the whole repo at cap 60, three buildings with the same members as on main are renamed:**
  - `_primerScenarios` becomes "mnemeAdapt.test" (tests/electron/mneme*, 42 of 85).
  - `_modelFixture` becomes "memoryAbBenchmark.test".
  - "headlessExec.test" becomes "headroomAdaptiveSteering.test".
- **Why:** `inPart` filters only by `fits`, and the rank sorts non-test files first only within the group. So a part that holds only tests takes a test name over the non-test front door. Header step 5 says the front door is "the non-test member reaching most...", and the part rule quietly lifts that preference.
- **Ask:** pick one, as part of the step-5 sign-off.
  - Prefer `pick` when `inPart` is a test file and `pick` is not.
  - Or state in step 5 that a test-only part is named after a test.

## R2-m2 (Minor, note only). Names can now change at the one-third line, and ids no longer echo names

- **Renames at the threshold.** A touched building that crosses the PART_MIN third line switches between its part's name and its front door's name. Main already renamed a building when its front door changed, so this adds one more trigger. It only reaches a touched building: an untouched one keeps its previous labels by id (compile.ts:515-530, `fromPrevious`).
- **Ids and names diverge.** The id still comes from the front door, for example `b-src-renderer-src--swarmdashboard` named "SwarmRestartOffers", and `b-tests-electron--primerscenarios` named "mnemeAdapt.test". This is by design: the ids stay stable (K5). No code or test assumes the id slug matches the name. worldAcceptance.test.ts:209 checks only names that match a district or entry.
- **Code read.** `frontDoor` has no early return, and `named` is set on every call (:1158). Entry buildings skip `frontDoor` and take `bProc`. Services are below `firstPlain`, so they have no counts. Nothing is stale.

## Stage cache: covered

- `STAGE_CACHE_VERSION` 10 rejects the whole cache through `isStageCache` (stageCache.ts:95-103). That drops the files, structureHash, grouping and tests together, so `reused` (compile.ts:1064) is false and groupProject runs. The new worldCompile test pins this.
- **Downstream of grouping:**
  - The label cache is keyed by a sha of the prompt (label.ts:1091), which carries the buildings' contents, so a regrouped building misses it.
  - The previous doc's labels, layout and annotations are reused by id, with members compared, and idRenames runs for same-member id changes. A building whose members did not change keeps its previous name after the upgrade. That is the intended stability, not staleness.
- No other version constant guards a grouping output.

## Round 1 items

| Item | Status |
|---|---|
| M1: code graph named "layout" on branch+B | **Closed.** look-b src at cap 60 gives "codeGraph" 7/20, and the new acceptance pin fails with the naming change reverted (report). The part margin is still one file (7x3=21 against 20), but the pin now catches a regression. |
| m1: no density bound | **Superseded by F, then re-opened in a new form as R2-M1.** The Opus repro is main-like (worldGroup.test.ts:1115). |
| m2: surviving mutants C, D, H | **Closed.** I re-ran them: killed 1, 1 and 3. |
| m3: part maps for process buildings | **Closed.** Counts are built only for `firstPlain..nb` (:948). |
| m4: header and PART_MIN doc | **Closed** for the A/B/C wording, but see R2-M1 for the overclaim. |
| m5: invariants by mergedTop | **Closed** (:964-965). |
| m6: src largest grows | **Disclosed** in the report table (src at cap 60: 43 against 34; at cap 40: 102 against 65). |
| Codex: part-less magnet | **Fixed for the repro, but it returns when any A link exists** (R2-M1, two-family row). |
| Codex: cache version | **Closed.** |

# Round 3 (143567b9, parent c0e4b994)

**Verdict: LAND AFTER FIXES.** The fixes are small: R3-m1 is a one-line naming fix plus a test, and R3-m2 is doc and commit-message wording. R2-M1 and R2-m1 are fixed, the five surviving mutants are equivalent, and the naming limit is acceptable for 2.0 as a documented known limit. The landing order stays as ruled: SHOT first, then GROUPCAP rebased and soaked clean on ubuntu.

The diff I read is c0e4b994..143567b9. It touches only `src/main/world/group.ts` (the `densest` helper, the floor gate in `capTarget`, the `leads` order and the `named` rule) and worldGroup.test.ts.

## Comparison harness (the four trees)

**Setup**
- Inputs are groupProject's captured arguments, rerun with main (68345c52), Round 2 (c0e4b994) and Round 3.
- My Round 2 groupcap src-only capture held my two harness copies (784 files). I re-captured it clean from `git ls-files src` at 143567b9 (782 files). The other three captures were clean.

**Result.** Round 3 reproduces the implementer's table cell for cell. Top six sizes:

| World, cap | main | Round 2 | Round 3 | Code graph's building (main, then R3) |
|---|---|---|---|---|
| groupcap src, 60 | 34,30,30,28,27,27 | 43,34,30,30,28,27 | 34,30,28,27,27,25 | codeGraph 13, then **codeGraph 20** |
| groupcap src, 40 | 65,56,48,48,43,42 | 102,... | 82,62,52,43,43,41 | codeGraph 40, then exportIpc 82 |
| look-b src, 60 | same as groupcap | 43,... | 34,30,28,27,27,25 | **ipc 24 (the original failure)**, then **codeGraph 20** |
| look-b src, 40 | 65,53,48,48,43,42 | 100,... | 82,62,52,43,43,41 | codeGraph 40, then exportIpc 82 |
| whole repo, 60 | 110,109,106,87,85,82 | 110,109,106,103,85,82 | **110,109,106,85,84,82** | compile 49, then fileSnapshot 45 |
| whole repo, 40 | 326,286,219,199,123,117 | 326,241,216,... | 216,212,211,203,198,167 | worldGatewayTransport 219, then 203 |
| look-b whole, 60 | 116,109,106,87,85,82 | 116,...,103 | 116,109,106,85,84,82 | compile 49, then fileSnapshot 45 |

- **Order stability holds on all four.** Reversing the file list and the import-map order gives the same ids, names and members at cap 60.
- **Cap 40 is a stress setting, not a shipped one.** At cap 40 src-only the largest building is still 82 against main's 65, about 1.26x. Nothing in `src` passes `maxBuildings`, so production always runs at DEFAULT_MAX_BUILDINGS = 60, where every world is at or below main.

## R2-M1 (magnets): fixed

The magnet repros were rerun against Round 3:

| Case | main | Round 2 | Round 3 |
|---|---|---|---|
| family G=30, own weight 2 | 30, modules 16 | 86 | **30, modules 16** |
| G=60, own weight 2 | 60 | 179 | **60** |
| G=60, own weight 6 | 60 | 179 | **60** |
| kelp/reef, two families | 46 / 30 | 95 / 86 | **46 / 30** (the 46 is now named kelpAa, main calls it m00aOne) |

**Bounded growth from small families.** I added small-family probes with own weight 1:
- Round 3 still grows a small family past main: G=9 gives 23, G=12 gives 33 and G=16 gives 30, where main has 16 for each.
- That is the floor working as approved. A module leaves its own part only for a family link at least a third as dense, and keepsPart stops the family at three times its group.
- So the growth is bounded below 3x the family's group, the bound signoff-decisions.md approved. It is not a snowball.

**Departures.** Round 2's worst departure ratio was 3.78x. The floor now caps it at 3x by construction.

## R2-m1 (test-named parts): fixed, with one new case (R3-m1)

**Fixed.** In the whole repo at cap 60, `_primerScenarios` (85) and `_modelFixture` (82) are back. Against Round 2 they had been mnemeAdapt.test and memoryAbBenchmark.test. `_agentIntegrationManagerFixture` and `lateGoldenCases` were restored the same way. No test-named building holds a non-test member in any of the four worlds.

**Name changes against main** (same members, same ids):
- Test-only buildings: headlessExec.test becomes headroomAdaptiveSteering.test, mainAgentIntegrationIpc.test becomes mcpAdapterDataDir.test, and watchGuard.test becomes workflowAdapterPrepare.test. The rule names a part from its own group, so these follow the ruling.
- src: transcriptWatchers, sessionReflectPass and SwarmDashboard become claudeSessionList, mnemeReflex and swarmBridgeManager, plus mcpIpc becomes linkedHost on look-b.

**R3-m1 (Minor, fix before landing): a declaration file names the relay building "env.d".**
- `b-relay` (17 members) is `relay/src/{index,pairingRoom,quota,rateLimitKey,wire}.ts`, `relay/vitest.config.ts`, and eleven files of `relay/test/`: ten tests and `env.d.ts`.
- Its part is the small folder `relay/test/`. That folder's only non-test file is `env.d.ts`, so `leads` (non-test first) picks it, and the building is named `env.d`. Main names it pairingRoom.
- This is R2-m1's case with a type declaration instead of a helper. It shows in the Termpolis world that world-visual test 3 opens with no model labels.
- **Fix:** count declaration files with tests when ranking names (group.ts:1169):

  ```ts
  plain[i] = TEST_NAME.test(files[i]) || /\.d\.[cm]?ts$/.test(files[i]) ? 0 : 1
  ```

  I ran that variant on all four captures. It changes exactly one name in each whole-repo world, `env.d` back to pairingRoom, with ids and members unchanged, and changes nothing in either src world.
- **Test to add:** a part of tests plus a `.d.ts` takes the non-test front door.

## Tests

worldGroup, worldAcceptance and worldCompile pass on 143567b9: 292 tests.

## The five surviving mutants: all equivalent

**Method**
- I applied each mutant to a copy of 143567b9's group.ts.
- I diffed every building's id, name, process and members against the original:
  - on 3,000 random synthetic projects (20 to 180 files across nine folders, name families with case clashes such as `code`/`Code`, tests, `.d.ts` files, three entries, random local imports, caps 2 to 26);
  - on the four real captures at caps 10, 20, 30, 40, 50, 60, 80 and 120.
- **Control:** two non-equivalent mutants of my own, to show the generator reaches these paths.
  - X3 checks `pick === undefined` instead of `plain[pick] === 0`.
  - X6 leaves the densest C link in the spared pick.
  - They differ on 370 and 390 runs, and the suite kills them (1 and 13 failures).

| Mutant | Differing runs (of 3,032) | Ruling |
|---|---|---|
| F14: gate drops "the densest is a part" | 0 | **Equivalent.** A densest link with no part is never cut (the cut loop skips part-less links). `densest` is the maximum of a strict total order (cross-multiplied density, then the unique `bMin`), so skipping other links cannot unseat it. |
| F15: gate drops "would dissolve" | 0 | **Equivalent.** Same argument: a densest link that keeps its part is never cut. |
| F11: the cut loop drops `fixed(o)` | 0 | **Equivalent**, by a slightly stronger reason than the report gives. Fixed buildings sit below `firstPlain`, so they have no counts. One gains counts only through the path-order fallback when no plain building is left in its district's chain (`step`, :1053-1058). Links and chains are per district (:893, :906), so after that no plain building ever looks at it. Without that, F11 could set `spare` from a fixed link and make the spared `densest` return -1. |
| MB: mergedTop offers b's counts first | 0 | **Equivalent** by invariant (a), as in Round 2. |
| OT: an offer tie goes first | 0 | **Equivalent** by invariant (a), as in Round 2. |

The implementer's mutant table also kills F1 to F13, N1 to N14 and the floor boundaries (9 against 10 files), and I found no gap among the paths the generator reaches.

## Naming stability: a known limit for 2.0, not a blocker

**Reproduced.** In `src/a/sub` (ten one-word files plus six `zebraA*`, a 16-file clique, beside 20 files in `src/a`):
- one unlinked `src/a/sub/unlinked.ts` renames `b-src-a-sub` from apple to zebraAa;
- the building keeps its 16 members and its id;
- main keeps apple.

**Why it is acceptable for 2.0**
1. **Ids, members, layout and annotations do not move.** Only the code-derived name does.
2. **An incremental recompile keeps the old name.** It runs with a previous doc and a changed list. A building whose id and members are unchanged, and none of whose members changed, is untouched (`touchedBuildings`, compile.ts:466-475), and an untouched building keeps the previous doc's name (`fromPrevious`, :516-528). So the rename shows only on a full labelling: a first map, a world with no previous doc, or a stage-cache bump.
3. **It is deterministic.** The same tree always gives the same name, so nothing flickers between opens.
4. **Main renames in the same way.** Main's front door ranks by importers from outside the building, so an edit in another district renames a building there, through the same full-labelling path. Round 3 removes that trigger for parts and adds a narrower one: a folder crossing 16/17 files, which on main already changes the step-3 families themselves.
5. **The real fix is a step-3 change.** It means keying parts on members rather than on the folder's count, which reopens invariant (a), the one the equivalence rulings rest on. That is too large to do safely now.

**R3-m2 (Minor, wording; fix before landing): the limit has to be stated, not overclaimed.**
- **The header (step 5)** says the part name "reads only the building's own files". In fact `partKey` reads the folder's file count (`inDir`, :940), members or not. Add: "The part's group follows its folder's file count (FAMILY_FOLDER_MAX), so a file added to or removed from a folder at 16 or 17 files can switch the group, and with it the name, of a building whose members are unchanged (known limit)."
- **The commit subject** claims "an unlinked file beside it renames no part whose members are unchanged". The probe contradicts that. GROUPCAP will be rebased onto SHOT anyway, so reword it then.
- **Record it** as a 2.0 known limit next to the GROUPCAP step-5 ruling in signoff-decisions.md.

## Round 2 items

| Item | Status |
|---|---|
| R2-M1: magnets | **Closed.** Main's sizes in every repro and real world at cap 60. Small-family growth stays under the approved 3x bound. |
| R2-m1: test-named parts | **Closed.** One new variant, the declaration file (R3-m1). |
| R2-m2: renames at the one-third line, ids and names diverge | Unchanged, and disclosed. It only reaches touched buildings. |
| Ubuntu world-visual:834 | Not counted against GROUPCAP, per the ruling. It is SHOT's occlusion: the two towers have the same members on main, Round 2 and Round 3. Re-soak after the rebase onto SHOT. |

## Before landing

1. **R3-m1:** `.d.ts` files rank with tests in `plain`, plus a worldGroup test.
2. **R3-m2:** the header limit sentence, the commit subject reworded at the rebase, and the known-limit line in signoff-decisions.md.
3. **Rebase onto SHOT**, then a clean ubuntu world-visual soak and the usual 3-OS soak on the rebased sha.

I need no further Opus round for 1 and 2. A diff check by the coordinator is enough.

---

# Round 4 (d3d1ea28, parent 143567b9), 2026-11-28

**Verdict: LAND AFTER FIXES**, as long as the ceiling is ruled to be what it is: a bound on the map's largest building. It does not bound how far one hub grows. If the ruling is meant to close Codex's R3 MAJORs for every hub, the verdict is HOLD. The one bound per hub I could build turns the feature off on the real trees (see "A bound per hub" below).

## What I ran

- **The code.** I read the group.ts diff in full. The state copy and restore are complete: every array, map and the Links that `runCap` writes is copied or reassigned. `bEntry`, `pinned` and `bDist` are never written. `cut` and `pass` only stamp. `UnionFind.attach(b, t)` keeps live buildings as roots.
- **Tests.**
  - worldGroup, worldAcceptance and worldCompile: 304/304 pass.
  - The property test with `WORLD_GROUP_SEEDS=3000`: passes in 222 s.
  - debUpdateRunner and worldGitLogin run alone: 40 pass, 4 skipped.
- **The four trees** (main, R3 and R4 at caps 60 and 40, plus the plan run):

  | Tree | Cap 60 | Cap 40 | Order stable (reversed input) | Plan run equals main's map |
  |---|---|---|---|---|
  | src | R4 = R3 | R4 = main | yes | yes |
  | look-b src | R4 = R3 | R4 = main | yes | yes |
  | whole repo | R4 = R3 | R4 = R3 (largest 216 vs main's 326) | yes | yes |
  | look-b whole | R4 = R3 | R4 = R3 | yes | yes |

  At cap 40 on src, R3's 82-file exportIpc magnet is gone. "Plan run equals main" compares members: names differ by design (step 5, `.d.ts`). This matches the implementer's table.
- **Harnesses** (scratchpad, gone with the worktree):
  - a one-file-addition stability probe: 400 seeds × 4 additions, plus 3 boundary seeds × 40;
  - Codex's fixtures with and without one unrelated large building;
  - two mutants: passes off, and the ballast removed;
  - a candidate bound per hub, PB.

## Finding R4-M1: the ceiling caps the largest building, not a hub's growth, and the claims about Codex overstate it

The ceiling is the plan's largest building anywhere on the map. A hub can still take in passed-over modules until it matches the largest building in any district. Codex's fixtures pass only because nothing in them is larger than the hub. Results at cap 60 (hub size / largest building):

| Fixture | main | R3 | R4 |
|---|---|---|---|
| Codex (a), 36-file platform, as committed | 36 / 36 | 106 / 106 | **36 / 36** |
| Same, plus an unrelated 60-file building in another folder | 36 / 60 | 118 / 118 | 36 / 60 (the fallback fires) |
| Same, plus an unrelated 120-file building | 36 / 120 | 118 / 120 | **118 / 120** |
| Codex (b), 16-file service, as committed | 16 / 28 | 107 / 107 | **23** / 28 |
| Same, plus an unrelated 120-file building | 16 / 120 | 119 / 120 | **119** / 120 |

The 120-file case is realistic. On this repo at cap 60 the largest building is docWorlds, 110 files on the whole repo (src's largest is 34). So on a whole-repo map, any hub may grow to 110.

The header states the guarantee correctly ("no building is larger than the plan's largest on the same input"). So does the coordinator's own ruling (signoff line 144: "branch max <= main max"). The tests pin it on purpose ("A building of 11 files elsewhere makes the room"). Three claims overstate it:

- The commit subject: "Codex's 36-, 37- and 42-file platforms and 16-file service keep main's sizes". The service is 23 in Codex's own fixture, not 16. The platforms keep main's sizes only when no larger building exists.
- The test name "keeps thirteen modules out of a 16-file service". It asserts only the largest building (28). The service takes in modules up to 23.
- The report's table header "Round 4 = 28" for (b). That is the largest building, not the service.

**Fix:**
- Reword the commit subject at the rebase.
- Rename the (b) test, or pin the service at 23.
- In the header's ceiling paragraph and the signoff entry, add one sentence: a hub can grow to the size of the plan's largest building wherever that building is (Codex (a) 36→118 with an unrelated 120-file building).

## A bound per hub (the alternative I measured)

PB is a variant that caps each receiver at the size of the plan building its own files end up in. The limit takes the larger value on each merge, and the same fallback applies if any final building exceeds its limit. Results:

- It holds every Codex case, ballast or not: hub 36 and service 16.
- It equals main's map on all four real trees at both caps.
- It differs from the plan on only 5 of 400 random seeds. R4 differs on 64 of 400 (members compared; the implementer's 473 of 1,000 includes name changes).

So on real inputs the feature's whole effect comes from growing a receiver past its plan size, and that growth is exactly what Codex flagged. The two cannot be separated. The coordinator's choice is only how much growth to allow:

1. **The global ceiling (R4).** Real repo maps at cap 60 are R3's. Round 3 measured them as bounded: magnet codeGraph 13→20; small families under 3x. The backstop catches pathological runaways only when they would set a new map-wide maximum.
2. **A bound per hub.** This is the same as dropping the step-4 pass-over and keeping main's step 4.

## The coordinator's questions

### 1. The fallback

**Order independence: yes.** Both runs and the comparison are pure functions of the sorted snapshot. Reversing files and import order changed nothing: 150 random seeds gave 0 differences, and all four real trees at both caps matched. The Codex fixtures also check two orders.

**Flips between recompiles: rare, and they touch about 7 buildings, not the whole map.** "Touched" below means buildings relabelled, counted the way `touchedBuildings` counts them: a building that holds a changed file, or whose id or members changed.

| Sample | Map source changed (passed ↔ plan) | Guard itself flipped | Relabelled per addition, R4 | main | R3 |
|---|---|---|---|---|---|
| 400 random seeds × 4 one-file additions | 15 of 1,600 | 1 | mean 2.6, p90 5, max 10 | mean 2.6, max 9 | mean 2.6, max 10 |
| Only the 15 changes of map source | | | 4.9 | 4.9 | |
| The 3 boundary seeds (48, 507, 752) × 40 additions | 5 of 120 | | 8.8 on those 5 (max 13) | 3.4 (max 6) | |

On the boundary seeds the guard state is sticky: 115 of 120 stayed in fallback. On the other 115 additions, R4 relabelled the same as main (2.4).

The passed and plan maps differ by only 6 to 8 buildings on those seeds, so "the whole map reverts" moves those few buildings plus their cascade. Worst case seen: 13 of 60 buildings renamed in one recompile, against main's 6 for the same edit.

That is acceptable for naming stability. It is rare (about 1 in 1,600 random edits flipped the guard), bounded by the passed/plan difference, and a recompile that does not flip behaves like main.

**touchedBuildings / fromPrevious: no special interaction.** A flip shows up as changed members, so those buildings are touched and relabelled. Every building whose id and members survive keeps its name through `fromPrevious`, as before. Nothing caches which run was used, so no stale state carries between recompiles. STAGE_CACHE_VERSION stays at R3's 10 (main 9), which is right because R3 never shipped.

### 2. The ballast fixtures: not weakened, but they show R4-M1

- **Disable the pass-over** (mutant: `if (false) return r` at the ceiling check). All 12 ballast tests fail: 14 cases, counting the parametrised ones. With the 3 ceiling tests that also fail, 17 tests fail in all. Every one still exercises the pass-over, and no assertion changed.
- **Remove the ballast instead** (pass-over left on). The same 14 cases fail. Every pass-over scenario in the R1–R3 suite, on its own, makes the receiver the largest building on the map, so the ceiling blocks it. The suite works only because an unrelated 24-file building in district z raises the ceiling.

The ballast comment says this honestly ("so ... the ceiling never decides where a building goes"). It is fine as a fixture device. It is also the clearest evidence for R4-M1: the feature acts exactly when a larger building exists elsewhere, and then Codex's growth is allowed too.

Nit: "keeps a pass over that fits under the ceiling while another district falls back to the plan". District c is held by the check on each link, not by the whole-map fallback. Say "takes the plan's pick" instead.

### 3. The equivalent mutant C9: sound, and provably so

During the plan run `ceiling` is still 0 (it is assigned only after `runCap` returns). So `bSize[r] + bSize[b] <= ceiling` is always false, because sizes are at least 1. A plan run allowed to pass links over therefore never does. C9 is equivalent by construction, not just on 1,500 seeds.

So `!plan &&` is redundant: it saves only the cut loop. It also cannot loosen the ceiling, since the plan run's largest stays the pure plan's largest. Keep it for clarity, with a one-line comment that the zero ceiling already forbids passes in the plan run, so the next reader does not treat it as load-bearing. PB's `lim` behaves the same way: undefined during the plan run, so the check fails.

### 4. Does it keep R1–R3's goal? At the production cap, exactly R3's

- At cap 60 (DEFAULT_MAX_BUILDINGS, and nothing in src passes another cap), R4 equals R3 on all four trees. Whatever part gain R3 had is kept: the implementer counts 38/58 vs 35/58 on src and 44/57 vs 42/57 on the whole repo.
- My rough count with r2an.py sees no change in part-less buildings on any tree (5/5 and 18/18 at cap 60). So the gain on this repo is small whichever count you use.
- Cap 40 is a stress setting. There src falls back to main and the whole repo keeps R3's map.
- On random projects the pass-over still changes the map on 64 of 400 seeds. The property test requires more than 1 in 20.

### 5. debUpdateRunner and worldGitLogin: load-only, yes

- The diff touches only group.ts and worldGroup.test.ts.
- Neither test imports anything under world/group, or anything that imports it. Their imports are child_process, fs, noNewPrivs, gitSafety and world/gitSource.
- Both spawn real processes, so they are timing-sensitive under a loaded full suite.
- Alone they pass: 40 pass, 4 skipped.

## Smaller items

- **R4-m1:** `planCap` is an option used only by tests, on the exported `GroupOptions`. That is acceptable. Mark it `@internal`, or say "tests only" in its doc comment as it already roughly does.
- **R4-m2:** the C9 comment (see question 3).
- **Cost:** the cap runs twice and the state is copied once. My timings were noisy (whole repo, cap 60: 44–70 ms for R4 vs 62–117 ms for main in the same process). The implementer's +18% is plausible and fine.
- **R3-m1 is done.** `DECLARATION = /\.d\.[cm]?ts$/` is added to `plain`, which drives both the front door and part naming.
- **R3-m2 is done.** The header has the limit sentence, and signoff-decisions.md has the known-limit line.

## My recommended sign-off ruling

**Approve the strict ceiling plus fallback (R4) over the ruled form `max(ceiling, own + module)`.** Reasons:

- It meets the ruling's own test exactly: 0 of 3,000 seeds above the plan's largest, against 5 of 1,000 for the ruled form.
- It gives the same maps as R3 on the real trees at cap 60.
- Its only new cost is a rare, bounded relabel (question 1).

**Record what it does not do:** it is a map-wide backstop, and a hub may still grow to the largest building's size. Accepting that means accepting Codex's R3 pattern for hubs smaller than the map's largest building. On this repo that pattern is mild (Round 3's magnet table). The alternative is a bound per hub, which equals dropping the pass-over.

If the coordinator would rather not carry the pass-over with that caveat, the honest alternative is to revert step 4 to main's rule and keep the rest of GROUPCAP (PART_MIN naming, `.d.ts`, the step-5 rules). That costs the small part gain counted in question 4.

## Before landing

1. **R4-M1 wording:**
   - the commit subject at the rebase;
   - rename the (b) test, or pin the service at 23;
   - add the hub sentence to the header's ceiling paragraph and to the signoff entry.
2. **R4-m2:** the C9 comment. Optionally R4-m1 and the test-name nit.
3. **Rebase onto SHOT**, as before, then the ubuntu world-visual soak and the 3-OS soak on the rebased sha.

These are wording and comment changes only. If the ruling is the global ceiling, a diff check by the coordinator is enough and no further Opus round is needed.
