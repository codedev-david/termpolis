# WP-LOOK package D (Tasks 6–9): review

Range: `git diff 33167cc5 0ef378b7` (branch head `0ef378b767222ee268b658ecf35b4f68c9d65714`).
Against: plan Tasks 6–9 (`docs/superpowers/plans/2026-11-24-wp-look-holotable.md`), spec §9 items 1–4, spec rule #12 (every mark maps to real data).

## Verdict: changes needed

**0 Critical, 1 Important, 8 Minor.**

Tasks 6, 7 and 8 meet the plan and spec. The one Important finding is in Task 9: the load-time upgrade can rename a model's correct "TCP" label to "Message port", which puts a false mark on a part. The fix is small. The Minor findings can ship as follow-ups.

## What I verified (beyond reading the code)

- **Mutation checks** in a scratch worktree at `0ef378b7`. Each mutation was reverted afterwards.
  - Dropping `&& !isTestSource(bd.file)` (compile.ts:612): 4 Task 7 tests fail.
  - Dropping `&& !isIgnored(f)` in linkTests (compile.ts:414): the "test kept in a tooling folder" test fails.
  - Dropping the all-kind-word guard in `upgradeLabel` (kindWords.ts:37): the mixed-label Task 9 test fails.
  - Result: the key fixes are pinned by tests.
- **fallbackFloors fuzz.** I ran a scratch probe (not committed) over 400 random member lists (1–3000 files, mixed folder depths and stems), plus sizes 0, 1, 12, 13, 24, 25, 2000, a single giant folder, all-flat files, and shuffled input.
  - Every output had ≤ 12 floors and every floor ≤ `ceil(n/12)*2` once n > 12.
  - Coverage was exact and disjoint, no floor was named "other", and the result was deterministic for the same input.
  - The cap holds by construction: with k ≥ 13 floors, the smallest neighbouring pair holds ≤ 2n/k < n/6 ≤ cap.
  - Output depends on input order, but `group.ts` sorts the files before it builds `members`, so members always arrive sorted.
- **Task 6 consistency.** `isIgnored` is applied consistently in:
  - the snapshot listing and the reads/cap (fileSnapshot.ts:132, 215);
  - grouping input (compile.ts:966);
  - linkTests (:414) and filesNotes (:864);
  - incremental `changed` (tooling files are never members, so they never mark a building touched).
  - Windows paths are normalised to `/` before the check (fileSnapshot.ts `safeRelative`).
- **Task 7.**
  - Reserved-host logic: case and a trailing dot are handled, subdomains are matched, and look-alikes (`example.com.au`, `myexample.com`, `test.com`) stay.
  - The filter is per boundary, so a host called from both source and tests keeps its orb and its source conduit.
  - When test-only hosts disappear, the remaining orb keeps its id (tested). If an id does change, `idRenames` pairs orbs by `orbKey` with `keep: true`, so saved notes follow.
- **Task 8 legacy migration.** `isLegacyOtherFloors` matches only the exact old code-made shape, and a model's floors are kept on an untouched building (tested). Floors carry no ids, so re-flooring causes no id churn.
- **Code rules.**
  - No renderer file changed, so the ES2020 rule does not apply.
  - No new `*Sync` identifiers in main.
  - The coverage claims (100% on kindWords/label/compile/worldStore) are plausible given the test diff. I did not re-run coverage.

## Findings

### Important

**I-1. A model's own "TCP" is renamed to "Message port" on every load. That is a false mark on a real TCP part.**
`src/main/world/kindWords.ts:35-39` (`upgradeLabel`), applied by `src/main/world/worldStore.ts:249` on every load.

- **Cause:** the guard is "every word in the label is an old kind word". `TCP` and `HTTP server` are both in `OLD_KIND_WORDS`, and the model may write any cited `techLabel` (`label.ts:636`).
- **Failure scenario:**
  1. A model labels a real socket server (the headroom proxy, or a `net.createServer` relay) with `techLabel: "TCP"` or `"HTTP server · TCP"`, citing its file.
  2. It is saved. On the next and every later load, `upgradeSavedWords` rewrites it to `"Message port"` / `"HTTP server · Message port"`.
  3. It also adds the Message port glossary entry ("Messages passed over a channel between two parts of the app").
- **Why it matters:**
  - The part now claims an in-app message channel it does not have. That breaks rule #12.
  - It is not a one-off migration: the doc on disk keeps "TCP" until it is saved again, and every load repeats the rewrite.
  - The test at worldCompile.test.ts (the "a model's own TCP is kept" case) covers only `TCP server`, which fails the all-kind-word guard. It does not cover a model label made only of kind words.
- **Suggested fix:** require port evidence, as the plan's "port-only" wording intended.
  - Either rename a building's TCP only when at least one edge touching it has a code label with a `port ` item (the same `edgeItems` test `upgradeTech` already uses), or the building has no edges with a non-port code item.
  - Or do the rename at compile time in `labelAll`, where `b.boundaries` is known (rename only when the building's boundaries include `port`), and leave load alone.
  - Add a test: a model `techLabel: 'TCP'` on a building with an `http-listen`-only edge stays `TCP`.

### Minor

**M-1. Any top-level dot-folder is hidden, including real code. The doc says nothing about it.**
`src/main/world/group.ts:141-147` (`isToolingPath`, `isIgnored`).

- This matches spec §9.1 and the plan exactly ("the first path segment starts with `.`"), so it is not a deviation.
- **Failure scenario:** real code under a top-level dot-folder vanishes from the world with no trace, for example:
  - `.vitepress/theme/*.vue`, `.storybook/preview.tsx` or `.github/actions/my-action/src/*.ts` (a JS action);
  - `.devcontainer` scripts;
  - a dotfiles repo where everything lives under `.config/`.
- Unlike files past the map cap, no `filesNotes`-style note records the left-out count. That is in tension with rule #12 (the world should not silently hide a real folder).
- **Suggested fix:** add a "left out N files under tooling folders (.github, …)" note on the world (the filesNotes path already exists). Optionally, narrow the rule to a closed list (`.superpowers .claude .github/workflows .husky .vscode .idea .devcontainer …`) and keep unknown dot-folders. Raise the closed-list option with David as a spec question.

**M-2. Nested repos under tooling dot-folders still use up the nested-listing budget.**
`src/main/repoFileList.ts:347-351`.

- The world's `isIgnored` filter runs after `collect`. So files of a nested repo under, for example, `.claude/worktrees` (if one is not skipped) or `.superpowers/x/` consume `ctx.left`, and can set `nestedCapped` and the "some nested files were left out" note, although none of them could ever be parts.
- **Suggested fix:** pass the world's tooling predicate into the walk (or skip tooling roots in the world's listing call) so the budget goes to files that can be parts.

**M-3. Test detection is case-sensitive and JS/TS-only.**
`src/main/world/compile.ts:574` (`TEST_DIRS`), `:588` (`isTestSource`), `TEST_FILE`.

- **Failure scenario:** hosts called only from these files still become orbs:
  - `Tests/Integration/api.ts` or `E2E/login.ts`;
  - a Go `client_test.go`, or a Python `test_client.py` outside a `tests/` folder.
- **Suggested fix:**
  - Lower-case the segments before the `TEST_DIRS` lookup.
  - Add `_test.go`, `test_*.py`, `*_test.py` and `*Test.java`/`*Tests.cs`-style name patterns to an `isTestSource`-only check. Leave linkTests' `TEST_FILE` alone, since its report matching is JS-specific.

**M-4. Fallback floors can repeat a name.**
`src/main/world/label.ts:282` (`floorName`: a single file is named by its stem only), `:327` (`mergeFloors` names `first – last`).

- **Failure scenario:** a building of 20 `m01/index.ts` … `m20/index.ts` files gives 8 floors named `index – index` and 4 named `index` (seen in the fuzz probe). The renderer orders and labels floors by their text, so the stack reads as twelve identical floors.
- **Suggested fix:** when two floors would share a name, name a single file with its folder (`m03/index`), and name a merge by its first and last unit names with folder context. Add a test on the duplicate-stem shape.

**M-5. Merged floor names follow lexical order, so they can mislead.**
`src/main/world/label.ts:327`.

- **Failure scenario:** names such as `y29 – y3` or `fooBar-286 – fooBar-3` read like a range that contains everything between, but the floor holds only those two files.
- **Suggested fix:** for a two-unit merge use `a + b` (or `a, b`), and keep `first – last` for runs of three or more.

**M-6. The glossary TCP entry can be dropped while proposals still use TCP.**
`src/main/world/kindWords.ts:71` (`used`): it looks at `doc.buildings` and `doc.edges` only, not `doc.layers.plan`.

- **Failure scenario:**
  1. A saved world has a plan proposal whose building or edge carries `tech: ['TCP']`.
  2. The upgrade drops the old TCP definition, and the upgraded world is saved.
  3. On the next load, `validateWorld`'s `checkTech` flags "TCP not in glossary" for those proposal items, and they are dropped (with a `.bad` backup) until a compile re-overlays the plan. Proposals are also never renamed.
- **Suggested fix:** include `layers.plan` items in `used()`, and apply `upgradeLabel`/`upgradeTech` to them too. Add a test with a TCP proposal that round-trips through save and load.

**M-7. Edge TCP is never renamed on a model-labelled port line.**
`src/main/world/kindWords.ts:42-47` (`upgradeTech`).

- `edgeItems` returns null for a model's label. So an edge whose `tech: ['TCP']` came from a port boundary but whose label the model rewrote keeps "TCP", and the old definition with it, for as long as the edge is untouched.
- This is the conservative side of I-1, so it is acceptable, but it leaves a false "network connection" chip on an in-app channel.
- **Suggested fix:** after I-1, use the same port evidence (the edge's endpoints and their boundaries at compile time) instead of the label text.

**M-8. Saved worlds read through the newer-version and shadow paths are not upgraded.**
`src/main/world/worldStore.ts:232-236`.

- A world written by a newer Termpolis is shown read-only, and the in-memory shadow copy is returned without `upgradeSavedWords`.
- This is harmless in practice, since a newer writer would not write TCP for a port. But it makes the "every saved world it loads" comment in kindWords.ts:1-5 inaccurate.
- **Suggested fix:** correct the comment, or apply the upgrade on those paths as well (it is pure and returns the same object when nothing changes).

## Tests: do they pin behaviour?

They do.

- Every fix I mutated broke a named test.
- The Task 8 tests pin exact floor names for the brainIpc shape, the cap for n ∈ {13, 25, 100, 2000}, and the legacy detector's negative cases.
- The Task 7 tests pin reserved hosts and look-alikes in both directions, and orb-id stability.

Gaps, tied to the findings above:

- No model label made only of kind words (I-1).
- No proposal-held TCP (M-6).
- No duplicate-stem floors (M-4).
- No upper-case test folder (M-3).

---

# Round 2: fix round 1 (`git diff 73b76e54 d8310534`)

The fix commits are `cd878b7a` (I-1, M-6, M-7, M-8), `67be841c` (M-3), `6442b069` (M-4, M-5) and `d8310534` (M-1, M-2). They sit on the rebased Task 6–9 commits.

## Verdict: approve

**0 Critical, 0 Important, 3 Minor.**

All eight round-1 findings are addressed. The Minor findings below are leftovers that can ship as follow-ups.

## What I verified

- **Suites:** I ran the touched suites in a scratch worktree at `d8310534`: worldCompile, worldStore, worldLabel, repoFileList, worldHost, worldReadCap, worldCardText, renderer worldNotes, worldValidate and exportSanitize. Result: 10 files, 845 passed.
- **Mutation checks:** I removed each fix in turn. Every removal broke a named test, and each was reverted afterwards.

  | Fix removed | Tests that fail |
  |---|---|
  | The port-line evidence (`portEnds`) in `upgradeItems` | 5 (worldCompile and worldStore) |
  | The compile-time `portLabel` in `labelAll` | 1 |
  | The `skipNested` check in `repoFileList` | 1 |
  | The "only beside another note" guard in `filesNotice` | 1 |

- **Floor fuzz:** I bundled `fallbackFloors` with esbuild and ran it under node.
  - The inputs were 600 random member lists of 1–3000 files, mixing duplicate stems, `.css`/`.ts`/`.test.ts` siblings and nested folders.
  - Duplicate floor names: 0.
  - Invariant breaks: 0. Every list had ≤ 12 floors, no floor over `ceil(n/12)*2` files, every file on exactly one floor, no "other" floor, and the same output on a rerun.
  - The case from round 1, `m01/index.ts` … `m20/index.ts`, now gives `m01/index, m02/index | … | m20/index`.

## Round-1 findings

- **I-1: resolved.**
  - On load, a part's TCP is renamed only when a line the code wrote and saw in the code (`port …` item plus the "Seen in code" claim) reaches it. A line is renamed only when it is such a line itself.
  - At compile, an untouched part or line is renamed by its own boundaries (`portWords`): every word must be an older word for one of its crossings, and `port` must be among them.
  - A model's `TCP` on a part with no port stays, at load and at compile; I confirmed both cases with a probe.
  - **Can a model's TCP still be renamed?** Yes, in one case, recorded as R2-1: when the part or line really has a detected message port and every word maps to one of its crossings. The result is then a true mark, so rule #12 holds.
- **M-6: resolved.**
  - `usesWord` now also checks `layers.plan`, and proposals go through the same upgrade (a design's lines never carry "Seen in code", so their TCP is kept).
  - The compile drops the old definition before `overlayPlan`, but `overlayPlan` fills a missing proposal term from the plan glossary or with `''`. So a proposal's TCP cannot fail `checkTech` after a compile.
  - There is a load → save → load test.
- **M-7: resolved.** An untouched port line a model described gets its chip renamed by `e.via` kinds, and the model's own label is kept.
- **M-8: resolved.** The newer-world view and the shadow copy are both passed through `upgradeSavedWords`, and the kindWords header comment now matches.
- **M-3: resolved, with a leftover (R2-2).**
  - Test folders are matched in any case, and `spec/` is added.
  - Test file names are matched in any case, plus Go and Python test names, and Java, Kotlin and C# classes ending in a capital `Test` or `Tests`.
  - Source with look-alike names stays: `Latest.cs`, `Contest.java`, `contest_net.py`, `Protest.kt`, `inspector/` and `specs.ts` are all source.
- **M-4: resolved.** `distinctNames` adds folders until the names differ and falls back to the whole path. The fuzz found no duplicates.
- **M-5: resolved for two-unit merges** (`a, b`). Runs of three or more keep `first – last`, which is what I suggested; see R2-3 for one leftover.
- **M-1: resolved.**
  - `toolingFolders` counts only top-level dot-folders that held source files, and leaves out folders ignored anyway (`toolingFolder` checks `!isIgnoredPath`).
  - It comes from the listing in a folder map and from `snap.files` in a world built from the code index.
  - `validateWorld` keeps it only as a whole number ≥ 0 (`badCount`), and `sanitizeWorld` keeps it in exports.
  - The pane names it only next to another files note, a deliberate choice that matches spec §9.1 ("the world's rule, not a cut"). It stays available as data.
- **M-2: resolved.**
  - `listRepo` asks `skipNested` (the world passes `isIgnored`) before it starts git on a nested repo, so tooling and dependency-folder nested repos spend none of the shared cap.
  - Only the world's own `gitListFiles` passes it, so memory ingest and the file tree are unchanged.
- **Renderer `worldNotes.ts`: no regression.**
  - The change only adds a part to the note and uses no syntax newer than ES2020.
  - A provisional world still says only that it is provisional.
  - `savedByNewer` alone does not count as a files note.
  - `isFilesNotice` still recognises a combined note, since the combined note starts with an existing prefix.
  - The existing notice tests are unchanged and pass.

## Minor findings

**R2-1. A model's TCP is renamed when the part or line really carries a message port.**
`src/main/world/kindWords.ts` (`portWords`; and `upgradeItems`, which does the load-time rename), `src/main/world/compile.ts:527,534`.

- **Scenario:** a part with both a `port` and an `http-listen` boundary, labelled by the model `"HTTP server · TCP"` (it means its socket), becomes `"HTTP server · Message port"`. A port-only part the model called `"TCP"` becomes `"Message port"`. The model's TCP glossary entry stays, now unused.
- **Why it is only Minor:** the new word is a fact the code saw, and this label cannot be told apart from what the old compiler wrote, so this is the best that can be done without knowing who wrote the label.
- **Suggested fix:**
  - Accept it and say so in the `portWords` doc comment.
  - Or, if this needs to be exact, keep a `techLabelBy: 'code' | 'model'` marker on new worlds, so that future renames never have to guess.

**R2-2. The class-name test rule hides real hosts in source named `*Test` or `*Tests`, and some common test layouts are still missed.**
`src/main/world/compile.ts` (`TEST_NAMES`, `/[^/]Tests?\.(?:java|kt|cs)$/`).

- **Hides real hosts:** `SpeedTest.kt` (a speed-test app that calls its real server), `BackTest.java` (a trading backtester) and `ABTest.cs` are real source. A host only they call loses its orb, which is the rule #12 direction (a hidden real host).
  - Most JVM tests already sit under `src/test/…`, which the `test` folder rule catches. So this name rule adds little there and risks the most.
- **Still missed:** these remain source and keep their test hosts as orbs:
  - Django `tests.py`, pytest `conftest.py` and Go `testdata/`;
  - Ruby `_spec.rb` outside `spec/`;
  - `__mocks__/`;
  - C# test projects named `Foo.Tests/`.
- **Suggested fix:**
  - Drop the JVM/C# class-name rule, or keep it only for `*Tests.cs` and `*Test.java` under a folder that also contains `test`.
  - Add a project-folder rule (`*.Tests/` and `*.UnitTests/`), plus `tests.py`, `conftest.py`, `testdata`, `__mocks__` and `_spec.rb`.

**R2-3. Runs of three or more still read as ranges in lexical order.**
`src/main/world/label.ts` (`runName`).

- **Scenario:** members are sorted lexically, so 30 files `src/y0.ts` … `src/y29.ts` give a first floor named `y0 – y11` that holds only y0, y1, y10 and y11. y2 to y9 sit on later floors (`y2, y20`, `y29, y3`, …).
- **Suggested fix:**
  - Name a run of three or more by its first unit plus a count (`y0 … +3`).
  - Or sort units in natural order (numeric-aware `localeCompare`) before merging, so `first – last` is a true range.

## Observations (not counted)

- **Whole-path names show their extension unevenly.** Three root files `index.ts`, `index.css` and `index.test.ts` give `index.ts | index.css | index.test`: only the two that clash fall back to their whole path.
- **A tooling folder holding only a nested repository counts for none.** That repository is now skipped and never listed. An undercount is the honest direction, so this is fine.
- **The two paths can differ by a folder.** The code-index path counts from indexed files, which skip `SKIP_DIRS` such as `.vs`. The listing path would count a git-tracked `.vs/` with source in it.
