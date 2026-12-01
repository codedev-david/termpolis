# Opus review R1 (4e1c92f5..0e283b58 and e16cc3ce..3b67ea9b)

Read-only review. Nothing was run. Every claim was checked against the head shas.
Line numbers: `swarmMemory.ts` at 0e283b58 (1.63.3) and 3b67ea9b (main); `index.ts` and `labelContext.ts` at 3b67ea9b.

The source hunks are byte-identical on both lines. So are `tests/electron/swarmMemoryNamedId.test.ts` and `tests/renderer/relay.test.ts` (`git diff 0e283b58 3b67ea9b` on those files is empty). The only behaviour difference between the lines comes from what main's `memorySearch` already had (projectKeys and strictProject) and from main's extra callers.

## What holds

- **Exclusions.** `namedMemories` (main 2293-2307, 1.63.3 2279-2293) reads live `entries`, so deleted and undecryptable rows are absent. It skips entity stubs (unless `includeEntities`), notes at or below -3 (`SUPPRESS_THRESHOLD`, main 1036), superseded notes, held-back lessons (`isCandidate`), and Claude notes that fail `matchesProject`. Retractions are dropped by the doors' `applyCorrections` (`memoryCorrectionStore.ts:94`, `memoryCorrection.ts:153-174`). Held-back lessons are dropped again by `withoutCandidates`, there and in `visibleNotes` (index.ts:472).
- **Claude notes.** With a project, `matchesProject` keeps another project's note out; on main that also honours `projectKeys` and `strictProject`. With no project, `matchesProject` passes and the door's `visibleNotes` → `withoutUnshareableNotes` decides, as it did before. The borrowed-notes search (`claudeNotesShare.ts:39-52`) still requires a portable type from another project, so it gains nothing it could not already lend. The primer keeps its own `foreignNote` guard (contextPrimer.ts).
- **Cache.** Named rows are worked out fresh on every call and never stored. The ranked part is cached under the unchanged key, which still carries every scope option. A delete, a downvote or a supersede is seen on the next call, and nothing scoped is served to a query with different options. A query that names no id still returns the cached array itself (pinned by the test "served from the cache as it was").
- **Overlay re-sort.** Named rows carry score 1. Ranked scores are calibrated to 0..1. Both the overlay's sort and `Array.prototype.sort` are stable, so the named rows stay first and keep the order they were named in. A demoted named note drops below the others, as a demotion should.
- **Limit and dedup.** `namedMemoryIds` removes repeats. Ranked rows already named are filtered out, and the result is sliced to `limit` (main 2324-2329).
- **Regex.** It can only match an exact id that already exists in `entries`, so it cannot be used to reach any other row. A prefix (`xmem-`), a suffix joined by a hyphen, seven hex digits, upper-case hex and nine digits of time all fail.
- **Shell safety.** The id comes from `handoffIdFrom` (relay.ts:28-34), so it holds only `[a-z0-9-]`. The prompt text contains no `"`, `'`, `$`, backtick, `!`, `%` or `^`, which makes it safe in bash, PowerShell and cmd. The new test pins this (relay.test.ts).

## Findings

### IMPORTANT 1 (main only): the Lumopolis label search loses its project, kind and strictProject guarantee
`labelContext.ts:44-51` promises "top decisions of one project only (never another project's notes)". It is wired at `index.ts:2869` with `strictProject: true` and `kind: 'decision'`. Its query is `codeNameOf(members)` (labelContext.ts:82, 170): a folder or file base name taken from the repository, which is repository-controlled text.

A file or folder named like a memory id now pulls that note into the label evidence that is sent to the world agent:
- the note can be of any kind;
- it can come from any project;
- it can be a legacy note with no project key, which `strictProject` exists to exclude.

`namedMemories` applies `matchesProject` only to Claude notes (main 2303). It does not check `kind`, `agentId` or `taskId` at all. Exploiting this requires knowing a real id (a millisecond timestamp, a sequence number and 24 random bits), so the likelihood is low. Still, it is a written contract that this change breaks, and no test covers it.

**Fix:** make the by-id lookup opt-in, for example a `byId: true` that only the MCP `memory_search` door (index.ts:4878) and the IPC door (index.ts:2590) set. At minimum, skip the lookup when `opts.strictProject` is set or `opts.kind` is set. Add a test that runs a `strictProject` + `kind: 'decision'` search with a named id from another project.

### IMPORTANT 2 (both lines): the bypass sits in core `memorySearch`, so callers whose query is not a deliberate "naming" are affected too
`memoryRelated` in id mode uses `src.content` as the query (main 2604, 1.63.3 2578). Ingested transcript chunks, which include memory-tool output (the very "echo" rows the code comment describes), quote many ids. `memory_related` on such a chunk now returns every quoted note first, at score 1, whatever the project. Those rows crowd out the real vector neighbours, and the score of 1 says they are perfect matches when they are not.

The recall bench (index.ts:5148) is affected in the same way when a probe's text carries an id. The opt-in flag from IMPORTANT 1 fixes this as well.

### NIT 3: tokenising differs between the relay and the store
The store splits on `[^A-Za-z0-9-]`; `handoffIdFrom` uses `\b`. So `mem-…_x` matches in the store but not in the relay, and `-mem-…` or `mem-…-` (a hyphen joined on) never match in the store. The relay's own prompt (`handoff <id>:`) is unaffected.

### NIT 4: no cap on named ids
`namedMemoryIds` collects every id in the query, with an O(n²) `includes`. Long content used as a query (IMPORTANT 2) makes this unbounded. Stopping at `limit` ids would bound it.

### NIT 5: the score of 1 skews metrics
`topScore` in the recall metrics (index.ts:2611 and the MCP door) now reads 1 for every by-id search, which flatters the recall dashboard.

### NIT 6: the prompt says "carry on with its next step" with no fallback
If the named note is excluded (superseded, at -3 or below, retracted), `memory_search` returns ranked rows instead, such as transcript lines that quote the id or a different note. The new session is then told to act on that row's "next step". Adding "if that id is not returned, say so and stop" would cost a few words and stays shell-safe.

### NIT 7: a project that cannot be normalised hides a named id
The early `if (opts.project && !projectSlug) return []` (main 2319, 1.63.3 2300) runs before the lookup, so a named id is not found when the project cannot be normalised.

## Test gaps and likely surviving mutants
- Main's `strictProject`, `projectKeys` and `kind` scoping are never exercised with a named id, because the test file is identical on both lines. Removing `!matchesProject` for Claude notes on an alias key would survive.
- No test asserts `res[0].score === 1`. Mutating the score to a value just above the echo row's BM25 score (for example 0.9) would probably survive. Only the overlay test touches ordering by score, and it depends on what the echo row happens to score.
- Door behaviour is only simulated (`served()` = withoutCandidates + overlay). Nothing tests `visibleNotes` dropping a named Claude note when no project is given and sharing is off, or `fillVisible` or `withBorrowedNotes` with a named id. The comment on the third assertion ("the door's own share rule decides") is not checked anywhere.
- No test covers `memoryRelated` by id over content that quotes ids (IMPORTANT 2).
- No test covers tokenising at underscore or hyphen boundaries (NIT 3).

## Verdict
**LAND AFTER FIXES.** For 1.63.3, IMPORTANT 2 is enough to fix first: scope the lookup to the agent and UI doors. For main, fix IMPORTANT 1 and IMPORTANT 2 together with one opt-in flag, and add a `strictProject` + `kind` test. The NITs are optional.

## Opus R2 delta review (main 3b67ea9b..beb822e0, 1.63.x 0e283b58..474b2843) and combined head 643a47c6

Read-only review, restarted after a reboot (the first R2 reviewer wrote nothing). Nothing was run. Line numbers: `swarmMemory.ts` at 474b2843 (1.63.x) and beb822e0 (main); `index.ts` at the same shas; tests at the same shas.

### Verdict
**LAND** on both lines and for the combined head, on the code. 0 BLOCKING, 0 IMPORTANT, 5 NIT. Gate: no CI-1 has run on 643a47c6 yet (see Gate state). Tag v1.63.3 only after it is green.

### Gate state (2026-12-01 ~03:35Z)
- Draft PR #72 (wip/1633-combined -> release/1.63.x, head 643a47c6) is **CLOSED**. The only run on 643a47c6 is 46566434395 "Email on auto-triage PR", skipped. No Tests or Unit run names 643a47c6, so the combined head has no CI evidence of its own.
- 46546804687 = "Unit run RELAY r3 suite 1633 @ 474b2843": success on ubuntu, macos and windows (static skipped in that run, as the package says).
- 46566039258 / 46566028503 (red) are the r2-score diagnostic branches (1d1c7cb1 sets the named score to 0.95 by hand), so the red there is the mutant being killed, not a regression.

### BLOCKING
None.

### IMPORTANT
None.

### NIT
1. **The no-project rule goes beyond what the cause report argued.** `swarmMemory.ts:2289` (1.63.x) and `:2303` (main): a named note with no `project` is checked with `project: undefined`, so it passes any non-strict project scope. `relay-r2-cause.md` item 2 says only `passesFilter(e, { ...opts, crossProject: false })`. The ranked path would hide such a note under project X. Scenario: an agent in repo X calls memory_search with project X and the id of a no-project note written somewhere else, and that note is served first at score 1. The risk is low: the agent has to know the id, and the note belongs to no project. The rule is argued in the code comment and the commit message, and it is tested (`swarmMemoryNamedId.test.ts:293-299`). The brief asked for a change like this to be argued in the cause report first, so add one line there.
2. **Tests that pass at base are not called "pin:".** The "relay's real case" block (`swarmMemoryNamedId.test.ts:307-332` on 1.63.x, `:307-343` on main) passes at 0e283b58 and at 3b67ea9b, because round 1 looked an id up in any scope. Its titles have no "pin:", although the red commit's subject says "the relay's real case is pinned".
3. **The Windows 8.3 test can quietly test nothing.** At main `:336-337` and 1.63.x `:325-326`, `spelled = fs.existsSync(short) ? short : cwd`. On a runner volume with 8.3 names off, main's "one session spells the folder by its 8.3 short name" just runs the long spelling twice and passes. A mutant that drops `projectKeys` from the named path would then survive on that runner. Skip with a reason, or log which spelling ran.
4. **1.63.x only: a short spelling in one session and a long one in the other hide the note** (no 8.3 alias expansion; documented in hotfix-1633-known-limits.md). Scenario: the old session writes with `C:\Users\DAVIDE~1\repo` and the new one searches with the long path, so the note is hidden and the agent now says "not found". 1.63.2 never found the note at all, so this is no worse. Scoped ranked recall has the same limit.
5. **Round 1's NIT 5 still applies, now only at the two doors.** `topScore` in the recall metric (1.63.x `index.ts:4293` MCP door, and the IPC door) reads 1 for every search that names an id, which flatters the dashboard a little.

### Main versus 1.63.x (each difference checked)
- Source: the only logic difference is `|| opts.strictProject` in `namedInScope` (main `:2303`). This is justified: only main has `strictProject` (in `matchesProject`, a no-key legacy note is out under strict). The rest is comments and the `lane: 'interactive'` lines already in main's index.ts.
- Tests: the label test uses `strictProject + rerank:false + kind` on main and `project + kind` on 1.63.x (1.63.x has no label search and no strictProject). Main adds "the strict label scope leaves out a note with no key and a note with no project" (kills a mutant that drops `|| opts.strictProject`). The 8.3 relay test crosses spellings on main (`liveProjectKeyAliases`) and keeps one spelling per session on 1.63.x (no aliases). The door test diffs are identical apart from main's `lane`. All justified.

### Combined head 643a47c6
- `wip/1633-combined` = origin/release/1.63.x 9460e9e1 + 6ee4033f, ffbcad84, 459a7408, 643a47c6. All four carry `-x` trailers (the last one cites 474b2843).
- `git diff 474b2843 643a47c6` touches only HOTFIX files: README.md, docs/DOCUMENTATION.md, docs/SMOKE-TEST-CHECKLIST.md, stuckProcesses.ts, ProcessesSettings.tsx and three stuckProcesses/processesSettings tests. `git diff 9460e9e1 643a47c6` touches only RELAY files: index.ts, swarmMemory.ts, relay.ts and four tests. The sets do not overlap, so each file is byte-equal to its source head. The merge base of both is 4e1c92f5, v1.63.2 is an ancestor, and package.json and package-lock.json are already 1.63.3.
- No semantic interaction. RELAY's index.ts change is two option lines in the memory doors. HOTFIX uses `stuckProcessIpc`/`stuckProcesses.ts` and touches neither index.ts nor any shared type.
- Nothing a 1.63.x user can hit is worse than 1.63.2:
  - The Memory panel and MCP recall gain a by-id hit. Every other caller ranks exactly as 1.63.2 did.
  - The prompt now stops on a miss instead of acting on an echo row.
  - The Memory tour also goes through `memory:search`, but its fixed queries hold no ids.

### Checked and fine
- **R2-1:**
  - `namedIds` is set at exactly two sites on both heads: the `memory:search` IPC (1.63.x `index.ts:2407`, main `:2596`) and the MCP `memorySearch` handler (1.63.x `:4281`, main `:4888`).
  - `mcpServer.ts:1493` (memory_search) is the only caller of `handlers.memorySearch`. The IPC's renderer callers are Memory.tsx:102 and MemoryTour.tsx:92.
  - Labels, `memoryRelated` (both modes), entity seeding, primers (`askPrimerSearch`/correctedSearch), anticipate and the recall bench (main `:5150`) build their own options without the flag.
- **searchCacheKey** (1.63.x `:2258`) is an explicit field list, so leaving out `namedIds` is correct. `rankedSearch` never reads the flag. Named rows are built after the cache, and the no-id path still returns the cached array itself.
- **R2-2:** `namedInScope` reuses `passesFilter`, so the named path gets the same checks as a ranked row:
  - entity stubs, `agentId`, `kind`, `taskId`, and project with `projectKey`, plus `projectKeys` and strict on main;
  - `crossProject` forced off;
  - `opts` already carries the normalised slug and key, and the aliases on main.
  
  Adding agent and task goes beyond the brief, and the cause report argues it. The relay prompt passes no scope, and the door test proves the door adds no project (`mainIpcMemory.test.ts`, `asked[0].project` undefined).
- **R2-3:** `MAX_NAMED_IDS = 10` (`:2277` / `:2291`). The loop breaks before the 11th distinct id, so ids are taken first in order.
- **Prompt** (`relay.ts:44`): the added sentence has only letters, spaces, a comma and a period. It has no quote, `$`, backtick, `!`, `%`, `^`, `&`, `|`, `<`, `>` or brackets, so it is safe in bash, PowerShell and cmd. The word-for-word pins in relay.test.ts and TerminalPane.test.tsx (two sites) are updated, and `^` was added to the shell-safety loop.
- **Required tests:**
  - Label search with a foreign id: red at 3b67ea9b, since round 1 ignored kind and project for ordinary notes.
  - Related-memory ranking is unchanged with and without quoted ids: red at both bases.
  - MCP memory_search and IPC through the real index.ts handlers: red at base, because the stub store returns the named row only with `namedIds`.
  - Named score 1: `pin:`.
  - Scope, crossProject, no-project, and the 11th id ignored: red at base.
  - The red/fix split is clean: the fix commits touch only src.
- **Mutants:**
  - Removing either door flag is killed by the exact-argument forwarding tests.
  - `namedIds ?` changed to always-on is killed by the "without namedIds" and related tests.
  - Dropping `crossProject:false` is killed by the crossProject test.
  - Folding the no-project branch is killed by `:293-299` and the relay case.
  - A score below 1 is killed by the pin (confirmed by the scorediag run).
  - Cap 11, or `>` in place of `===`, is killed by the 10-of-11 test.

### Test gaps / likely surviving mutants
- The doors still sit over a stub store (stated limit). Nothing runs the real store under `visibleNotes`/`withoutUnshareableNotes`, for example a named Claude note served with no project while sharing is off. Round 1's gap is still open.
- Main's alias path for named ids is exercised only by the Windows 8.3 test, which can degenerate (NIT 3). On Linux and macOS, nothing kills a mutant that drops `projectKeys` from the named path.
- Not tested: an id repeated before 10 distinct ids are found. The code counts distinct ids, so this only matters for a rewrite.
- No guard stops a future caller from passing `namedIds: true`. The two-door scope rests on grep, not on a test. A test that lists the callers, or a lint, would hold it.
- Equivalent mutants, so no kill is needed: `{ ...opts, project: undefined }` -> `{ ...opts, crossProject: true }` in the no-project branch; the cap check moved after the push.
