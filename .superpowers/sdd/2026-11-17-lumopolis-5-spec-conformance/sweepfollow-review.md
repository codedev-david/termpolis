# Review: batch/sweepfollow (3bfb9ef2 + 06419179) against main 68345c52

Reviewer: adversarial pass after the Codex review. Read: the full diff, both commit messages, codeGraph.ts at 06419179
(build, fill, reindexPaths, persist), the index.ts callers (memory:ingest-code, buildGraphFor / code-graph:build,
indexInBackground, the world snapshot, watchRepoForGraphAndWorld), discoverRepoFiles, sweepPause.ts, typingQuiet.ts and
the changed tests. Line numbers are codeGraph.ts at 06419179 unless another file is named.

## Verdict: land after fixes

The two Codex majors are fixed as described for every interleaving that starts after a build has registered: a stale
read no longer beats a watcher edit or brings back a deleted file, and out-of-order rebuilds publish the newest. The
batch apply in reindexPaths is truly synchronous (states, removes, indexes, edges, no await between), and a swap is
synchronous too (graphs.set, rebuildEdges), so the watcher cannot interleave with it. I found no deadlock and no leaked
build record: `under.delete(rec)` runs in a `finally`, and `builds`, `persisting`, `lastGen`, `liveGen` stay bounded by
project count. There is no blocker. I found one important correctness hole the fix leaves open (I1). Two of the new
guards have no test that kills their mutant (I2, M1). Fix I1, add the two tests, and it can land.

## Findings

### I1 (important): an edit the watcher applies while a rebuild is still listing is lost on the swap
`codeGraph.ts:423` awaits `deps.listFiles()` before the build registers at `:441-442`. Until then `writeStates` and
`markEdited` do not see the build. discoverRepoFiles runs git through the proc host and may walk nested repos (timeout
60 s). That is not an instant.

Failure: a rebuild starts listing. Meanwhile the watcher's reindexPaths indexes `src/created.ts`, a file that did not
exist when git listed. It writes only into the live graph. The listing comes back without the file. The aside graph is
filled without it and swapped in at `:454`, then persisted at `:456`. The new file is gone from the graph and from disk
until it is saved again. A `git checkout` of another branch is the realistic trigger: the watcher batch and a full build
(terminal opened, code-graph:build, world indexInBackground) overlap, and every file that exists only on the new branch
can vanish. Edited and deleted files are fine in this window, because the build reads them after the edit.

Proved: probe P2 below fails on 06419179 (`expected [] to have a length of 1`). This was already lost before the branch
(clearState after the listing). It is not a regression, but it is the same class of bug that Codex major 1 was about,
and the BuildRec comment (`:102-105`) and the commit's "a build no longer writes ... over an edit the watcher made"
read as if the class were closed.

Fix: register the BuildRec before `listFiles`. Decide `aside` and allocate the target up front. On a failed or wiped
listing, unregister and drop the record. `gen` can stay assigned after the listing, or move up front: either is
consistent, as long as the `liveGen` comparison stays.

### I2 (important, test gap): reindexPaths reading `writeStates` after its awaits is not pinned
At `:557` the batch takes `writeStates(key)` after the reads. The comment at `:555` says why: "one may have started or
ended during the awaits above". No test fails if that line moves above the loop. Mutant M3 (hoisting it to the top of
reindexPathsImpl) passes all 36 tests of codeGraphAside + codeGraphSweepGate, and all 58 with codeGraph.test.ts.

What the mutant breaks: a watcher batch waits on a read, and a rebuild registers meanwhile. `markEdited` (computed late)
marks the file in the new build, so the build skips it. But the hoisted `states` (computed early) never wrote the file
into the build's aside graph. After the swap the file is missing. Probe P1 kills it. Add P1, or an equivalent, to
codeGraphAside.test.ts.

### M1 (minor, test gap): the first-build publish check is not killed by the "two first builds" tests
Mutant M4 replaces `graphs.get(projectKey) === rec.target` at `:451` with `true`. All 20 codeGraphAside tests pass,
because a superseded first build does no `graphs.set` (`aside` is false), so the live graph looks right. What the mutant
breaks is `liveGen`: it drops back to the first build's gen (`:453`), which lets an older rebuild in.

The sequence: first build A (gen 1), rebuilds B (gen 2) and C (gen 3). C goes live, then A finishes (liveGen goes back
to 1), then B finishes and publishes over C. Probe P4 kills it. The commit lists "Two first builds in both orders" as
covering this claim, and they do not.

### M2 (minor, narrow regression): an empty listing during a first build wipes that build's whole result
The wipe guard at `:427` checks only `st.symbolsById.size > 0`. Say a first build is under way but has not indexed a
symbol yet: its first files are non-code, `.md` or config, and it is held at its first sweepPause boundary. A second
build whose listing comes back `[]` (transient git failure) passes the guard. It goes aside because `under.size > 0`,
fills nothing, publishes an empty graph (gen 2 > 0), and persists it. The first build then finishes and is dropped
(`graphs.get !== rec.target`), so its whole listing is thrown away.

Before the branch the same race left a partial graph. Now it leaves an empty one, on disk too. Probe P3 fails on
06419179 (`expected +0 to be 40`).

Fix: make the guard `files.length === 0 && (st.symbolsById.size > 0 || st.fileImports.size > 0 || under.size > 0)`,
the same "there is a graph or one is coming" predicate the `aside` decision at `:436` uses.

### M3 (minor): a transient read failure in a watcher batch now outlives a concurrent build
`:541-553`: a read that throws (EBUSY or EPERM from an editor's atomic save on Windows, or AV holding the file) gives
`ex = null`. The file is removed from every state and marked edited (`:564`), so a build under way skips it, and after
the swap the file is absent until it is saved again. Before the branch, a concurrent build re-read it and restored it.
It is narrow, and it is the price of the delete fix. One way to reduce it: mark only when the read succeeded or failed
with ENOENT, and leave other errors to the build.

### M4 (minor, cost): overlapping builds each hold a whole graph copy and run to completion even when they will be dropped
code-graph:build has no dedup. indexInBackground dedups only against itself. memory:ingest-code and the watcher's full
re-sweep can overlap with either. Each overlapping rebuild now holds a full aside graph: the 3bfb9ef2 message counts one
extra copy, but there is one per overlapping build. A build that will be dropped (older gen, or a superseded first
build filling an orphaned graph) still reads and parses every file on main, held by sweepPause.

No leak: each copy goes when its build ends. Cheap mitigation: at each yield boundary in fillGraph, stop when
`(liveGen.get(key) ?? 0) > rec.gen`, or when `!rec.aside && graphs.get(key) !== rec.target`. That needs fillGraph to
know the key.

### M5 (minor, hardening): the per-project persist chain has no rejection handler
`:608` chains `.then(() => writeGraphFile(at, key))` with no `onRejected`. Today writeGraphFile cannot reject: the
stringify, write and rename are in the try, `rm` has its own catch, and stateFor, path.join and graphFileFor cannot
throw. So the queue cannot stall on a failure today. If a future edit puts a throwing line above the try, one rejection
poisons the chain for that project for good, and every later persist and every awaiting reindexPaths and build rejects.
`void run.then(...)` (`:610`) would then also raise an unhandled rejection. Use `.then(w, w)` or a
`.catch(() => {})` on the stored tail.

A hung `writeFile` (say a stalled OneDrive or network userData) now holds every later persist of the project, and with
it the watch gate, which waits on the re-index. The old code also awaited persist inside the re-index, so this is no
regression.

No coalescing: an edit storm queues one full `JSON.stringify` per batch, synchronous on main. On David's 42 MB graph
each one is a noticeable block. A pending-but-not-started write could be reused instead.

### On-disk vs live after quiet
Every live mutation in production (reindexPaths at `:568`, a publish at `:456`) is followed by a persist enqueued after
it. writeGraphFile snapshots the live graph when its turn comes (`:615`, `:625`), so the last write in the queue holds
the last live graph. After things go quiet the file equals the live graph, unless that last write failed (best effort,
as before). A dropped build changes nothing live and correctly persists nothing.

### Callers (index.ts)
- MCP code tools and code-graph:* queries: during a rebuild they now read the last whole graph plus the watcher's edits
  (the batch is written to both). This is what N2 promises. A first build is still partial, as documented.
- World snapshot (index.ts ~2933): the `snap.files.length > 0 && !graphSweeping(key)` gate is unchanged. `sweeping` is
  incremented before the listing, so it covers the whole build, and the new comment is accurate.
- code-graph:build and memory:ingest-code: a dropped build returns `statsOf(stateFor(key))` (`:452`), the live graph,
  which is newer. The return value is sensible. `activeKey` is set as before.
- Watcher: reindexWatchedChange gets `() => sweepPause()`, and both full re-sweeps (the empty set and the fallback) and
  the incremental pass ask it. The tests pin all three, plus the static index.ts call.
- Pre-existing, out of scope: the watcher's readers (index.ts:2966 and reindexRepoGraph `:384`) use a plain
  `fs.promises.readFile`, while buildGraphFor confines reads for clone roots (`confinedReader`). If a cloned repo is ever
  watched, a committed symlink can lead a watcher re-read out of the clone. Worth a separate look.

### Comments and commit claims
- Accurate: BuildRec and generation comments, graphSweeping, the index.ts snapshot comment, sweepPause.ts ("the first
  15 go ahead unasked": `++sinceYield >= 16` checks before the 16th file; the order rationale; the 2.0 note about the
  ingest's old order), the typingQuiet.ts header, and the reindexPaths doc.
- Overstated: "Mutants, each one killed" in 06419179, and "The changed lines of codeGraph.ts are covered 100%". Both may
  hold for the listed mutants, but full line and branch coverage did not catch M3 or M4 above. Coverage is not mutation
  adequacy here.
- Incomplete: BuildRec's "files an edit wrote or removed while it ran" leaves out the listing phase (I1), and the
  commit's framing of major 1 as closed should note that window.

## Mutant results (worktree at 06419179, targeted files only)

| # | Mutant | Tests run | Result |
|---|--------|-----------|--------|
| M1 | drop the post-await `if (rec.edited.has(file)) continue` (`:494`) | codeGraphAside | KILLED: 3 tests red (rebuild newer edit, rebuild delete, first-build edit) |
| M2 | generation check `aside ? gen > liveGen : ...` becomes `aside ? true : ...` (`:451`) | codeGraphAside | KILLED: "two rebuilds that finish out of order" red |
| M3 | `const states = writeStates(key)` hoisted above the read loop in reindexPathsImpl | codeGraphAside + codeGraphSweepGate (36), + codeGraph.test.ts (58) | SURVIVED. Killed by probe P1 |
| M4 | first-build publish check `graphs.get(key) === rec.target` becomes `true` (`:451`) | codeGraphAside (20) | SURVIVED. Killed by probe P4 |

Baseline before the mutants: codeGraphAside + codeGraphSweepGate + sweepPause, 43/43 green. Every mutant was reverted
with `git checkout --`, and the worktree was removed: the junction first, then `git worktree remove --force`.

## Probes (scratch test, not committed; P1 and P4 are worth adding to codeGraphAside.test.ts)

The helpers are the same as in codeGraphAside.test.ts (`files`, `src`, `gate`, `heldPause`, `build`, KEY `probe`).

```ts
it('P1: a rebuild that starts while a watcher batch waits on its read keeps the batch', async () => {
  const list = files(40); await build(list, 'v1')
  const g = gate<string>()
  const pass = reindexPaths(['/repo/src/created.ts'], () => g.wait(), KEY)
  await g.started
  const held = heldPause(); const rb = build(list, 'v2', held.pause); await held.reached
  g.open('export function createdFn() { return 1 }\n'); await pass
  held.release(); await rb
  expect(codeSymbols('createdFn', 10, KEY)).toHaveLength(1)   // passes on 06419179; fails under M3
})

it('P2: a file the watcher indexes while a rebuild is still listing survives the swap', async () => {
  const list = files(40); await build(list, 'v1')
  const listing = gate<string[]>()
  const rb = buildCodeGraph({ listFiles: () => listing.wait(), readFile: async (f) => src(f, 'v2') }, KEY)
  await listing.started
  await reindexPaths(['/repo/src/created.ts'], async () => 'export function createdFn() { return 1 }\n', KEY)
  listing.open(list); await rb
  expect(codeSymbols('createdFn', 10, KEY)).toHaveLength(1)   // FAILS on 06419179 (I1)
})

it('P3: an empty listing during a first build that has no symbol yet does not wipe it', async () => {
  const list = [...Array.from({ length: 20 }, (_, i) => `/repo/doc${i}.md`), ...files(40)]
  const held = heldPause(); const ra = build(list, 'v1', held.pause); await held.reached
  await buildCodeGraph({ listFiles: async () => [], readFile: async () => '' }, KEY)
  held.release(); await ra
  expect(codeGraphStats(KEY).files).toBe(40)                  // FAILS on 06419179 (M2): 0
})

it('P4: a superseded first build finishing does not let an older rebuild back in', async () => {
  const a = heldPause(), b = heldPause(), c = heldPause()
  const ra = build(files(40, 'a'), 'v1', a.pause), rb = build(files(40, 'b'), 'v1', b.pause), rc = build(files(40, 'c'), 'v1', c.pause)
  await Promise.all([a.reached, b.reached, c.reached])
  c.release(); await rc; a.release(); await ra; b.release(); await rb
  expect(codeSymbols('', 100, KEY).every((s) => s.name.startsWith('c'))).toBe(true)  // passes; fails under M4
})
```


---

# Round 2: b8ecec16 (diff 06419179..b8ecec16)

Reviewer: Opus (adversarial). I worked in a throwaway worktree at b8ecec16, with main's node_modules junctioned in. I ran targeted files only: codeGraphAside, codeGraphSweepGate, codeGraphSnapshot, sweepPause, codeGraph, codeGraphPerRepo and codeGraphYield. The baseline also ran codeGraphMcp and codeGraphSnapshotNotes, and all 104 tests passed. I added a probe file with P1 to P10, kept in the session scratchpad as `zzProbe2.test.ts` and never committed. The worktree is removed (the junction came off first).

## Verdict: **land**

- **No blockers.** Nothing on this branch is important.
- **Round 1 closed.** The redesign closes I1, I2, P2 and P3.
- **No deadlock, no stuck lock.** Nothing can deadlock, and a throw in a build or in a batch releases both locks.
- **Mutants.** I ran nine. The branch's own tests kill eight. The ninth is the I2 hoist. It is **not** an equivalent mutant (see R2-M1), but the shipped code is on the correct side of it.
- **One important finding, pre-existing.** R2-I1 is an unconfined reader on the watcher path. It is already on main 68345c52, and this branch neither adds it nor makes it worse. It belongs in a follow-up and should not hold this branch.

## Round-1 findings

| Round 1 | Status at b8ecec16 | Evidence |
|---|---|---|
| I1: an edit made while a build lists is lost on the swap (P2) | **Closed.** The build record is registered under graphLock before listing (codeGraph.ts:458-463), and the lock is free while the build lists (:465). | P2 passes. Mutants `registerAfterList` and `holdDuringList` are each killed by 2 branch tests. |
| I2: a batch picks its write targets before its reads | **Closed in the code.** writeStates now comes after the reads (:597). The claim that the hoist is equivalent is wrong (R2-M1). | `hoist` survives every branch test. My P5 kills it. |
| P3: an empty listing during a first build wipes it | **Closed.** Builds queue, so the second build sees the first build's graph and goes aside, and the empty-listing guard keeps that graph. | P3 passes. `emptyWipes` is killed by 4 tests, the pre-existing per-repo wipe guard among them. |
| P4: an older build publishes over a newer one | **Closed by construction** (buildQueue, :445): the last build asked for lists last and publishes last. | P4 passes (adapted to serial pauses). `noQueue` is killed by 3 branch tests. |
| M1-M5 | **Closed or moot.** The generations are gone. The persist tail is `run.then(noop, noop)`, so a rejecting write no longer jams the queue. A branch test covers that. | — |

## Answers to the coordinator's questions

**(1) Deadlock, starvation and waiting forever.**

- **Lock order.** A build takes buildQueue, then graphLock. A batch takes only graphLock. sweepPause, persistCodeGraph and listFiles take neither lock. No caller waits on a build while it holds graphLock. There is no cycle, so it cannot deadlock.
- **acquire never rejects.** On every path into runBuild's `finally`, `hold.release` comes from the latest acquire. That includes the return after an empty or failed listing, which re-acquires first, and a throw from fillGraph between boundaries. Nothing between a boundary's release and its re-acquire can throw. Releasing twice is harmless: the promise is already resolved, and the `locks.get(key) === tail` check never deletes a later holder.
- **A throw while the lock is held.** Two probes cover it:
  - P6: a build whose content throws inside fillGraph.
  - P7: a batch whose parse throws.

  Both release the lock. A later batch and a later build both run, and `_codeGraphBuildsForTests` is 0.
- **Starvation.**
  - A batch cannot starve. acquire is first in, first out. A batch queued while a build reads gets the lock at the build's next boundary, because its acquire comes before the build's re-acquire. That costs it at most 15 files and their parsing.
  - A build cannot starve either. watchGuard allows at most one batch in flight per root, and a build re-queues only behind the batches already waiting.
- **What still couples them (R2-m2).** A read that never returns now holds the other side forever:
  - P9: a batch read that hangs holds every build of the project. memory:ingest-code's `await buildCodeGraph` never answers.
  - P8: a listing that hangs holds every later build of the project. Batches still go through.

  Before this branch, a hung build or batch blocked only itself. listFiles has a limit (safeGitAsync, LIST_TIMEOUT_MS = 60 s). fs.promises.readFile on a dead network share has none.

**(2) Is the I2 hoist an equivalent mutant? No.**

- **Why the claim fails.** The commit says "no build registers or ends while a batch holds the lock". That holds for `builds`. But writeStates also reads `graphs`, through stateFor.
- **What replaces `graphs`.** initCodeGraph swaps out `graphs` without the lock (`graphs.clear()`, codeGraph.ts:232). It is reachable at runtime from the brain-import IPC (`try { initCodeGraph(ud) }`, index.ts:3270).
- **The failure.** Suppose an import lands while a batch waits on a read. With the hoist, the batch writes into the orphaned old live state, and its edit never reaches the live graph. The shipped order writes into the reloaded state.
- **Proof.** Probe **P5** passes on b8ecec16 and fails under the hoist. No branch test catches the hoist (R2-M1).

**(3) A failed read removes the file without marking it. Is that safe? Yes.**

The build reads and applies only while it holds graphLock, and a file's read and apply happen in the same hold, because the lock is released only between files at a boundary. So no build read of the file can be in flight while the batch removes it. There are two cases:

- **The build has not reached the file yet.** It reads the file itself. A transient EBUSY or EPERM heals, and a real delete fails the build's read too, so the file stays gone. The branch test covers this, and P10 also checks that f30 comes back.
- **The build has already read the file.** The file is gone from both graphs until it is saved again. P10 confirms f3 is missing after the swap. That is the cost the comment at :591-596 names. It is strictly better than 06419179, which marked the file, so the build skipped it even when it had not reached it yet.

Mutant `markFailed`, which marks failed reads too, is killed by the branch test "a read that fails in a batch while a rebuild is held".

**(4) The watcher's plain reader against confinedReader.** It is a real gap, but it is already on main (R2-I1, below).

## New findings

### R2-I1 (important, PRE-EXISTING on main; a follow-up, not a blocker here): a cloned repository can be indexed through a committed symlink

**Where.** `buildGraphFor` (index.ts:2758-2761) confines reads for a clone root: `isCloneRoot(worldUserData, root) ? confinedReader(root, read) : read`. Three other paths into the **same graph key** do not:

- memory:ingest-code's own build (index.ts:2741) reads with plain `fsPromises.readFile`.
- The watcher, `watchRepoForGraphAndWorld` (index.ts:2967), reads with `(f) => fsPromises.readFile(f, 'utf8')`.
- `reindexRepoGraph` (codeGraph.ts:408-413) ignores the injected reader and uses `fs.promises.readFile`. It is the watcher's full-sweep fallback, taken on an empty change set or after any throw, so even a confined watcher reader would not cover it.

discoverRepoFiles keeps any tracked or untracked path that `fsp.stat` reports as a file (codeIngest.ts:191), and stat follows symlinks. So a committed symlink `src/x.ts` that points to a file outside the clone is listed, then read through the link.

**How it is reached.**

- Build it's watch cannot reach a clone: forbidden() refuses anything inside userData, and clones live in `<userData>/world/repos`.
- memory:ingest-code can. useAutoCodeIndex calls it when a terminal's cwd is inside a clone, and so does "Index this repo" in the Memory panel; gitFindRoot then returns the clone root. The build runs unconfined, and the clone is then watched with the unconfined watcher.
- After that, a watcher batch that is empty or fails falls back to reindexRepoGraph. That swaps an unconfined full graph over the one Lumopolis built with confinedReader.

**Effect.** Symbol names, signatures and imports from a file outside the clone get into that project's graph. From there they reach the MCP code tools (code_search, code_explore and the rest) and the world map. The semantic ingest (runCodeIngest) on the same path probably embeds the content into memory too. I did not check that path.

**Status.** The same lines are on main 68345c52; `confinedReader` came in with 84c4de81, for buildGraphFor only. This branch only adds `() => sweepPause()` to the watcher call.

**Follow-up fix.**

- Add one `graphReaderFor(root)` in index.ts, confined whenever isCloneRoot is true. Use it in ingest-code, buildGraphFor and the watcher.
- Give `reindexWatchedChange` → `reindexRepoGraph` a `readFile` parameter, so the fallback reuses the caller's reader.
- Consider confining ingest-code for clone roots as well.

### R2-M1 (minor): the commit message's claim that the I2 hoist is equivalent is false, and no test pins the order

- **Problem.** See answer (2). The shipped code is right, but nothing protects it. A later tidy-up that moves `const states = writeStates(key)` up (:597) passes all 104 tests.
- **Fix.** Add P5 as a test: a batch waits on a read, initCodeGraph runs on an empty folder, and the batch's symbol is found. Or add a comment at :597 saying the targets are picked after the reads because initCodeGraph can replace `graphs` without the lock.
- **Related, already on main.** initCodeGraph during a running first build orphans `rec.target`. That build's work is lost and the imported graph stays. That is acceptable for an import, which is rare, but it is worth a line in the same comment.

### R2-m2 (minor): a hung read now blocks the other side

See answer (1), P8 and P9. The graphLock comment (codeGraph.ts:110-123) names only the cost of waiting "at most 16 files" and should say this as well. An optional hardening is a timeout on the watcher's reader.

### R2-m3 (minor): `activeKey` is now set when a queued build starts, not when it is asked for

- **Where.** runBuild:454. It used to be set at the top of buildCodeGraphImpl.
- **Who reads it.** The queries that pass no key: code-graph:search, callers and impact (index.ts:2782-2786), and MCP codeSearch, codeCallers and codeImpact (index.ts:5014-5017).
- **The failure.** A rebuild of A waits behind A's running build, and the user then asks for B. When A's queued build starts, activeKey flips back to A, so those queries answer from A although B was asked for last.
- **Fix.** Set `activeKey = projectKey` in buildCodeGraphImpl before the queue acquire, as before.
- **Size.** Small: reindexRepoGraph fallbacks already flip activeKey on main.

### R2-m4 (minor, already on main): the watcher batch ignores maxGraphFileChars

- **Problem.** fillGraph skips files over the cap (codeGraph.ts:516-518), but reindexPathsImpl indexes them. Now that a batch's file is marked edited, an oversized file saved during a build stays in the swapped graph instead of being dropped by it.
- **Fix.** Apply the same cap in the batch, and count `skippedLarge`.

## Tests the branch changed

- **Sweep gate.** The test now waits on the pause itself instead of on 10 setImmediates. That is right, and it removes a timing assumption.
- **Snapshot.** The case with a queued second build fits the new semantics: it checks that graphSweeping counts a build waiting its turn.
- **Aside.** The new tests drive the real interleavings with gates, not timers, apart from `settle()`. All of them matter: each lock mutant below is killed by at least one of them.

## Mutants (round 2)

Each mutant is a one- or two-line change. I checked `git diff --stat` before each run and reverted with `git checkout`.

| Mutant | Change | Result |
|---|---|---|
| hoist | `writeStates(key)` moved above the batch's reads | **Survives all 104 branch tests.** Killed by probe P5 (initCodeGraph mid-batch). |
| noReacquireAfterList | the build reads without taking graphLock back after listing | Killed by 1 test ("the same before its first yield boundary"). |
| boundaryKeepsLock | the build holds graphLock across its boundaries | Killed by 4 tests, by timeout: a batch waits out the whole build. |
| batchNoLock | reindexPaths takes no lock | Killed by 5 tests. |
| markFailed | failed reads are marked edited too | Killed by 1 test. |
| noQueue | builds are not queued | Killed by 3 tests. |
| holdDuringList | graphLock is held while the build lists | Killed by 2 tests. |
| emptyWipes | the `files.length === 0 && aside` guard is dropped | Killed by 4 tests, the pre-existing per-repo wipe guard among them. |
| registerAfterList | the build record is registered after listing | Killed by 2 tests. |

## Probes (round 2)

- **P1 fails on b8ecec16, and that is expected, not a bug.** P1 is round 1's "rebuild while a batch waits", with a fixed listing that leaves out the new file. The rebuild now lists only after the batch has applied, so a real listing includes the file. The branch test "a rebuild asked for while a batch waits on its read ..." models this correctly, with a listing that includes it.
- **P2, P3, P4 (adapted) and P5 to P10 all pass** on b8ecec16.
  - P8 and P9 assert the coupling in R2-m2.
  - P10 asserts the documented cost of an unmarked failed read.


# Round 3: 765edbe5 (diff b8ecec16..765edbe5: d8794c4c, 765edbe5)

Reviewer: Opus (adversarial). I worked in a throwaway worktree at 765edbe5, with main's node_modules junctioned in, and ran targeted files only.

- **Baseline.** These all pass:
  - codeGraphAside, codeGraphSweepGate, codeGraphCloneConfine, codeGraphSnapshot, codeGraph, codeGraphPerRepo and codeGraphYield (129 tests);
  - codeIngest, codeIngestListing, repoFileList, worldFolderSafety, codeGraphSnapshotNotes and codeGraphMcp (95 tests, 1 skipped);
  - mainIpcMemory, run alone (374 tests).
- **The clone tests really run here.** The symlink and junction tests in codeGraphCloneConfine ran, none of them skipped.
- **Probes.** I added a probe file with Q1-Q4, T1-T4 and C1-C3, kept in the session scratchpad as `zzProbe3.test.ts` and never committed. The worktree is removed (the junction came off first).

## Verdict: **land**

- **No blockers, no important findings.** Every Round 2 minor and every Codex r3 finding is closed, and R2-I1 is closed for every graph and code-memory sweep of a clone root spelled the way Lumopolis spells it.
- **Five minors and two nits.** None should hold the branch. R3-m1 and R3-m2 are cheap and worth a follow-up.
- **Mutants.** I ran 22. The branch's own tests kill 21. The survivor, `discReadPlain`, is the discovery read the implementer calls equivalent, and it is (question 4).

## Round 2 and Codex r3 findings

| Finding | Status at 765edbe5 | Evidence |
|---|---|---|
| R2-I1: unconfined reads on the watcher, ingest-code and reindexRepoGraph paths | **Closed for the canonical clone spelling.** graphSourceFor (index.ts:2759-2763) gives memory:ingest-code (:2739), buildGraphFor (:2767) and the watcher, with its full re-sweep fallback (:2973-2974), one listing and one reader. Both are confined for a clone. runCodeIngest is confined too (index.ts:2728, codeIngest.ts:251-261), and reindexRepoGraph uses the source it is handed (codeGraph.ts:471). I grepped every `buildCodeGraph(`, `reindexPaths(`, `reindexRepoGraph(`, `reindexWatchedChange(`, `runCodeIngest(` and `discoverRepoFiles(` call in src: no other path lists or reads a project. The residue is R3-m3 and R3-n1. | codeGraphCloneConfine (12 tests); the mutants below |
| R2-M1: hoisting writeStates is not equivalent | **Closed.** P5 is now a branch test. | `hoistStates` killed |
| R2-m2: a hung read or listing blocks the other side | **Closed.** Reads (30 s) and the listing (5 min) are bounded (codeGraph.ts:122-135). A late result is dropped by the race and never applied. | T1, T3; branch tests P8/P9 |
| R2-m3: activeKey set at start, not at request | **Closed.** It is set on every request, joiners included (codeGraph.ts:488). | Q4; `activeKeyAtStart` |
| R2-m4: the watcher ignores maxGraphFileChars | **Closed.** A batch leaves out a file past the cap and counts it (`content = null`); it is not retried. | 3 branch tests; `batchNoCap` |
| Codex r3 MEDIUM: a batch during a rebuild's discovery brings back a deleted a.ts | **Closed.** settleEdits re-reads, before publish, every file a batch wrote that the listing does not hold, and removes it on ENOENT or ENOTDIR (:583-592). A read that fails otherwise keeps the batch's version, and its delete event then removes the file from the live graph. | 2 Codex branch tests; `settleNoGoneRemove` |
| Codex r3 MEDIUM: stale edit mark (a batch indexes f19, a later batch gets EBUSY, the sweep skips f19) | **Closed.** markFailed clears the edit mark and puts the file on `retry` (:210-215). fillGraph takes a file off `retry` when it indexes it, and settleEdits reads whatever is still on it (:594-613). markEdited clears `retry`, so a file is never on both lists. | Branch tests; `markFailedKeepsMark`, `failedMarksEdited`, `settleNoRetry` |
| Codex r3 MEDIUM: activeKey regression | **Closed** (see R2-m3). | Q4 |
| Codex r3 LOW: no coalescing | **Closed.** pendingBuilds (:489-498). There is at most one running build and one waiting build per key, and the waiting one lists once, with the last request's deps. | Q1, Q3; `noJoin`, `joinKeepsFirstDeps` |

## The coordinator's questions

1. **Are the r3 findings closed?** Yes, as in the table.
   - Deleted during discovery: settleEdits.
   - Stale mark: markFailed plus retry.
   - activeKey: set at request.
   - Coalescing: pendingBuilds.

   settleEdits runs under graphLock without letting it go, so no batch can come in between its two loops. Its `rec.edited.has(file)` check still matters, because indexFileContent writes synchronously without the lock (the branch test "an edit made while that read is out is newer, and kept").

2. **Coalescing.**
   - **A different root's deps.** A merged build lists and reads with the *last* joiner's deps. The key is projectKeyOf(root), so only roots with the same key can merge. Those are spellings of one folder:
     - case, on Windows and macOS;
     - `\` against `/`;
     - on Windows, the Git Bash `/c/...` and `/cygdrive/c/...` spellings.

     Confinement is decided per spelling, and for a Git Bash spelling it differs: see R3-m3 and probe C1. So a confined request can be answered by an unconfined listing and reader. This is a symptom of R3-m3, not a separate bug: the same unconfined request would be unconfined on its own, merged or not.
   - **A result for the wrong request.** No. Every joiner gets the shared promise, so the stats are those of the merged build, which lists after every request it serves. A request made once the waiting build has *started* gets a build of its own, because `pendingBuilds` is cleared on start (Q3). Each callback runs as its own macrotask, so no request can arrive between the start and the clear.
   - **Does an error reach every caller?** Yes. A throw inside the merged build rejects every caller, and both locks are released: the next build and the next batch still run (Q2, which throws from a content object's `length` inside fillGraph). The listing and pause errors are swallowed by design.
   - **The sweeping count** goes up once per build, not per joiner. Each build takes it down once in its `finally`, so graphSweeping stays right.

3. **Timeouts.**
   - **A read still out after its timeout.** It is left to finish, and its result is dropped by `Promise.race`, so it is never applied (T1: a batch read times out at 50 ms and resolves at 250 ms; the file stays out).
   - **A timed-out batch read** counts as `'retry'`. With a build under way, the build reads the file again before publish (T4, and the Opus P9 branch test). With no build under way, the file stays out until its next event, as any failed batch read leaves it.
   - **A listing that never comes back** keeps the graph and frees the project (T3). The abandoned discoverRepoFiles can still finish later and overwrite `listingNotes` for that root. That is harmless: the notes describe a real listing of the same root, and a later listing overwrites them again.
   - **A timed-out read of the build's own** is R3-m1.

4. **Confinement.**
   - **Every graph path?** Yes for the canonical spelling (table above).
   - **Symlinks and junctions in the clone.**
     - A tracked link is listed by git as a file and refused by confinedReader.
     - folderWalk does not follow links: Dirent from opendir is neither a file nor a folder for a link (folderWalk.ts:80-81).
     - git does not descend into a linked folder for untracked files.
   - **Nested .git.** A `.git` junction out of the clone is refused by the confined stat (the branch test; `discStatPlain` is killed). A clone cannot commit a `.git` folder of its own, so a nested repository in a clone can only be one the user made there.
   - **The discovery read is an equivalent mutant: this holds.** listRepo reads only one file, a nested folder's `.git` (repoFileList.ts:313-314), and only after `isFile` on the same path has gone through the confined stat. So the confined read can refuse only a path swapped for a link between the stat and the read. `discReadPlain` survives every branch test and every probe, as claimed.
   - **TOCTOU** is R3-n1.
   - **Roots that are not spelled under `world/repos`** are R3-m3.
   - **A root that is a link inside a clone** is R3-n2.

5. **Did anything regress for the callers in index.ts?** No.
   - memory:ingest-code still awaits the graph build best-effort and then starts the watcher. A joined build returns the merged build's stats, which are this key's.
   - buildGraphFor and worldGraphBuilds (one per key) are unchanged apart from the source.
   - The watcher's fallback now lists through the confined listing.
   - `code-graph:build` returns the merged stats.
   - mainIpcMemory passes alone (374 tests), and the source-text test pins the graphSourceFor wiring (`srcReadPlain` and `srcListPlain` are killed).
   - The one behaviour change a user could see is R3-m1.

## Findings (round 3)

### R3-m1 (minor): a rebuild publishes without a file its own read could not get just now, though the last graph had it
- **Where:** codeGraph.ts:631-636. In fillGraph, a read that times out, or fails with EBUSY or EPERM, is skipped with `continue`. The file is not put on `rec.retry`.
- **What happens:** an aside rebuild then swaps in a graph without that file, though the last good graph held it. The file comes back only on its next edit or the next build.
- **Probe T2:** a rebuild with one hung read publishes 39 of 40 files, with neither version of the hung file.
- **Why it matters:**
  - On main, an error was skipped the same way, but a slow read was waited out. Now any read over 30 s is dropped. That can be a OneDrive Files On-Demand placeholder that has to download, a network share, or a busy disk.
  - The batch path got the retry machinery in this round. The build's own reads did not, so they are treated asymmetrically.
- **Fix, one line:** in fillGraph's `catch`, put a non-`isGone` failure on `rec.retry`, so settleEdits reads it once more under the lock. Or keep the old graph's entry for it.
- **Note:** the branch test "a build's read: the file is left out" pins today's behaviour, so the fix needs that test changed.

### R3-m2 (minor): settleEdits re-reads under graphLock, one bounded read at a time
- **What happens:** with N edited-but-unlisted or retry files that all hang, the build holds the project for N x 30 s before it publishes. Every batch waits behind it.
- **Likelihood:** this needs N slow paths at once, such as a share that went away. It is bounded, so it is not a hang. It is a latency cliff only.
- **Fix:** one deadline for the whole settle step (for example, the read timeout overall, with whatever is left over put back as retry or left as the batch wrote it), or reads in parallel with Promise.all under the one lock.

### R3-m3 (minor): confinement is decided from the root's spelling, so an alias of a clone is swept unconfined
- **Where:** isCloneRoot (folderSafety.ts:29-32) is lexical: it checks `path.resolve(root)` against `<userData>/world/repos`. graphSourceFor and memory:ingest-code decide confinement with it.
- **Spellings it does not catch:**
  - **C1, on win32:** `/c/Users/u/AppData/Roaming/Termpolis/world/repos/evil` has the same graph key as `C:\Users\u\...\repos\evil` (projectKeyOf folds Git Bash drive paths), but `isCloneRoot` is false for it: resolve reads it as `C:\c\Users\...`.
  - **C2:** a junction or symlink to a clone is not a clone.
  - **Linux and macOS:** git find-root returns git's toplevel, which has its symlinks resolved. On a Linux box with a symlinked `~/.config`, the root useAutoCodeIndex sends for a terminal in a clone is never "under" the unresolved userData. That makes both the semantic ingest and the graph sweep of that clone unconfined: a committed `x.ts -> ~/somefile` is read into memory and the graph.
- **Reach:** low. A user must open a terminal in (or give the Memory panel) a hidden clone folder through an alias, and the clone must hold a committed link. On Windows that also needs `core.symlinks`.
- **Coalescing:** it can also hand a merged build an unconfined reader when an alias and the canonical spelling are both asked for while a build runs (question 2).
- **Fix:** decide confinement from real paths: `realpath(root)` inside `realpath(<userData>/world/repos)`. That is one await, in graphSourceFor and in memory:ingest-code. Or confine every root whose real path is under userData.

### R3-n1 (nit): confinedReader has a check-then-use window
- **What:** it realpaths the file, checks it, and then opens the resolved path (folderSafety.ts:131-138). A folder on that path swapped for a link in between is followed.
- **Who can do that:** in a clone, only a git operation that the clone's upstream controls, for example a refresh that turns a folder into a symlink while the watcher's batch reads. The window is microseconds.
- **Possible fix:** after the read, realpath the file again and refuse if it has moved outside, or open the file, then fstat the handle and compare it with a stat of the checked path.

### R3-n2 (nit): confinement is to the root's real path, not to the clone
- **What:** probe C3. For a root that is a link *inside* a clone (`repos/c/sub -> /outside`), isCloneRoot is true, but confinedReader confines to `realpath(root)`, which is `/outside`, so the reads go there.
- **Reach:** the Memory panel's "Index this repo" sends the terminal's cwd, not its git root (Memory.tsx:131). So a user who `cd`s into a committed folder link of a clone and clicks Index gets that folder indexed.
- **Fix:** confine to the clone's top (`<repos>/<name>`) instead of to the root.

## Mutants (round 3)

Each mutant is a one- or two-line change, applied in binary mode with exactly-once pattern checks and reverted with `git checkout`. The branch suite here is codeGraphAside, codeGraphSweepGate, codeGraphCloneConfine, codeGraph, codeGraphPerRepo, codeGraphYield, codeGraphSnapshot, codeIngest and codeIngestListing (161 tests). Where the branch tests did not kill a mutant, I also ran my probes.

| Mutant | Change | Result |
|---|---|---|
| discReadPlain | discovery reads `.git` pointers with the plain reader (codeIngest.ts:196) | **Survives** all 161 branch tests and all 11 probes. Equivalent: the read only follows a confined `isFile` of the same path. |
| discStatPlain | discovery stats with the plain stat (:193) | Killed by 1 test (the nested `.git` junction). |
| ingestReadPlain | runCodeIngest reads a clone unconfined | Killed by 1 test. |
| ingestListPlain | runCodeIngest lists a clone unconfined | Killed by 1 test. |
| srcReadPlain | graphSourceFor reads unconfined (index.ts:2762) | Killed by 1 test. |
| srcListPlain | graphSourceFor lists unconfined | Killed by 1 test. |
| settleNoGoneRemove | settleEdits keeps a file it finds gone | Killed by 3 tests (two of them Codex). |
| settleNoRetry | settleEdits skips the retry list | Killed by 4 tests. |
| markFailedKeepsMark | markFailed leaves the edit mark | Killed by 1 test (the Codex stale-mark case). |
| markEditedKeepsRetry | markEdited leaves the file on retry | Killed by 1 test. |
| failedMarksEdited | a failed batch read is marked edited, not failed | Killed by 7 or more tests, and by probe T4. |
| noJoin | no coalescing | Killed by 4 tests. |
| joinKeepsFirstDeps | a joiner does not replace the deps | Killed by 4 tests. |
| activeKeyAtStart | activeKey set when runBuild starts | Killed by 2 tests. |
| pendingNotCleared | the waiting build stays joinable after it starts | Killed by 4 tests (codeGraphSnapshot among them). |
| batchReadUnbounded | batch reads not bounded | Killed by 2 tests. |
| listingUnbounded | listing not bounded | Killed by 1 test (P8). |
| batchNoCap | no size cap in a batch | Killed by 3 tests. |
| fillKeepsRetry | fillGraph does not take an indexed file off retry | Killed by 1 test. |
| goneAsRetry | ENOENT counted as retry | Killed by 4 tests. |
| hoistStates | writeStates before the batch reads (R2-M1) | Killed by 1 test (P5). |
| publishOnlyAside | a first build is published only if aside | Killed by 1 test (initCodeGraph during a first build). |

## Probes (round 3)

All 11 pass on 765edbe5. Each one records today's behaviour; T2, C1, C2 and C3 record the minors and nits above.

- **Coalescing**
  - Q1: two requests while a build runs share one promise; only the last request's listing runs, and its reader's version is published.
  - Q2: a throw in a merged build rejects both callers; the next build and the next batch still run.
  - Q3: a request made once the merged build has started gets a build of its own.
  - Q4: queries that name no project follow the latest request at once.
- **Timeouts**
  - T1: a late batch read is never applied.
  - T2: R3-m1.
  - T3: a hung listing keeps the graph and frees the project.
  - T4: a batch read that times out while a rebuild is held past the file is re-read before publish.
- **Confinement**
  - C1, C2: R3-m3.
  - C3: R3-n2.


# Round 4: 81ce6c3e (diff 765edbe5..81ce6c3e)

Reviewer: Opus (adversarial). I worked in a throwaway worktree at 81ce6c3e, with main's node_modules junctioned in, and ran targeted files only. The worktree is removed (the junction came off first) and main's node_modules is intact.

- **Baseline.** 16 files pass, 458 tests with 1 skipped: codeGraphAside, codeGraphSweepGate, codeGraphCloneConfine, codeGraph, codeGraphPerRepo, codeGraphYield, codeGraphSnapshot, codeGraphSnapshotNotes, codeGraphMcp, codeIngest, codeIngestListing, repoFileList, worldFolderSafety, worldRootIgnore, worldHost and my probe file. mainIpcMemory also passed in every mutant run whose mutant does not reach it.
- **The link tests really run here.** Junctions, directory symlinks and file symlinks are all allowed on this box, so none of the clone or confinedTextReader link tests skipped.
- **Probes.** Two probe files were never committed and went with the worktree:
  - `zzProbe4.test.ts`: 16 probes (Q1, Q5, Q6, T2, T2b, T2c, T5, T6, T7, C1-C4, W1-W3), all passing at 81ce6c3e;
  - `zzProbe4loop.test.ts`: L1, the R4-m1 reproduction.

## Verdict: **land after the one-line R4-m1 guard**

- **Every item is closed.** All 8 items the coordinator listed are closed, along with every Codex r4 finding. M3 (TOCTOU) is narrowed to its documented residuals, which I accept (question 2).
- **One new minor, R4-m1.** It is rare but its outcome is severe: copyFile from a graph into itself loops forever. The main process freezes and then dies out of memory. It is reproduced, and a one-line guard fixes it (verified). I would not land without that line, because the outcome is a crash that takes every terminal with it.
- **Three nits.**
- **Mutants: 30 of 30 killed.** The branch's own tests kill every one. My probes add kills for 14.

## Status of the round 4 items

| Item | Status at 81ce6c3e | Evidence |
|---|---|---|
| Codex r4 M1 / R3 coalescing across roots | **Closed.** A request joins the waiting build only when `waiting.deps.root === deps.root` (codeGraph.ts:496). A request for another root becomes the waiting build; the one it replaces still runs. graphSourceFor and sweepSourceFor carry `root`, and reindexRepoGraph passes it. | Q1 (same root joins, last deps); Q5 (A, B, A: none joins, each lists, the last asked is built last); Q6 (A, B, B: the second B joins); `noRootCheck` and `joinKeepsFirstDeps` killed |
| Codex r4 M2: an older listing's notes land after a newer one's | **Closed.** Each discoverRepoFiles takes `generation = ++listingsStarted` at its start, and writes notes only if `notesGeneration.get(key) < generation` (codeIngest.ts:212). Only an older listing is ever discarded. A newer listing that fails writes nothing, so an older one may still land, which is correct. | `genNoCheck` killed |
| Codex r4 M3 / R3-n1: TOCTOU on clone reads | **Closed down to the documented residuals.** confinedTextReader (folderSafety.ts:182) works in this order: realpath and check it is inside; open; realpath again plus fstat of the fd; check inside again; lstat(f) dev/ino must equal the fd's; read; close in finally. confinedReader re-checks `real(p) !== f` after its read. | W1 (an open that gets an outside file is refused); W3 (a file symlink out is refused); W2 (a hard link reads: documented residual); `noDevIno`, `noPreOpen`, `noPostOpen`, `lstatFollows`, `readerNoRecheck` killed |
| Codex r4 M4: the nested .gitignore was read unconfined | **Closed.** walkNested hands its `read` to readRootIgnore, and discovery's stat and text reads go through confinedReader and confinedTextReader on the clone. | `walkPlainRead`, `discTextPlain`, `discStatPlain` killed |
| Codex r4 LOW: an empty listing doesn't settle edits | **Closed.** A failed listing, or an empty one over an existing graph, settles into the live graph (codeGraph.ts:558-560) and persists only if something changed. | T7; `emptyNoSettle`, `settleNoGoneRemove` killed. **But this branch is where R4-m1 lives.** |
| R3-m1: a rebuild drops a file its own read missed | **Closed.** A fillGraph read that fails other than gone puts the file on `rec.retry` (:693). The settle read then indexes it, or, if that read fails too, copyFile keeps the last graph's version (:646). A gone file or one past the cap stays out. | T2 (a timeout keeps v1, 40 files); T2b (EBUSY, then a good re-read publishes v2); T2c (ENOENT is read once and leaves, 39 files); `fillNoRetry`, `fillRetryAlways`, `noCopyFile`, `copyWhenGone`, `settleIntoLive` killed |
| R3-m2: settle reads run one at a time | **Closed.** One deadline is shared by all settle reads (:608), and eachAtOnce (:653) runs 8 at a time (SETTLE_READS_AT_ONCE, :587). A read past the deadline rejects ETIMEDOUT and keeps the last version. | T5 (20 hanging re-reads take under 1.5 s at readMs=300, and the project is free afterwards); T6 (a late read is never applied); `perReadSerial` killed by T5; `perReadDeadline` and `serialSettle` killed by branch tests |
| R3-m3 / R3-n2: confinement by spelling; a root that is a link inside a clone | **Closed.** cloneConfinement (folderSafety.ts:209) first normalizes the shell path (Git Bash `/c/...`) and checks the lexical spelling, then the realpaths of repos and of the root. cloneTop confines to `<repos>/<first segment>`, the whole clone, not the root. discoverRepoFiles returns [] when the root's realpath is not inside the clone. runCodeIngest takes the shared `source`. | C1 (Git Bash spelling); C2 (a junction alias is a clone, and a link out is refused through it); C3 (a link root inside a clone lists [] and reads nothing outside); C4 (a junctioned userData still reads); `cloneLexicalOnly`, `cloneNoShellNorm`, `cloneTopIsRoot`, `noInsideReal`, `srcReadPlain`, `srcListPlain`, `ingestNoSource` killed |

## The coordinator's questions

1. **Is each of the 8 items closed?** Yes, as in the table. The one caveat is that the empty-listing settle (Codex LOW), combined with R3-m1's copyFile, opens R4-m1.

2. **Is the dev/ino check sound on Windows?** Yes, for what it claims.
   - **Where the ids come from.** libuv's `stat`, `fstat` and `lstat` on Windows all fill `ino` from the NTFS file index (IndexNumber) and `dev` from the volume serial number, through NtQueryInformationFile. `lstat` opens the reparse point itself rather than its target.
   - **Junctions.** `f` is a realpath, so it holds no junction or symlink. lstat(f) and fstat(fd) therefore name the same object unless something swapped it. Probe C4 confirms that ids agree through a junctioned ancestor, and that the ino is non-zero.
   - **Residuals, all fail-closed or theoretical:**
     - ReFS's 128-bit id is truncated to 64 bits. A collision is only theoretical.
     - SMB, FAT and exFAT ids can be unstable or zero. That fails closed (a refused read), or blind on a zero-id volume. A clone always lives under userData, which is local NTFS in practice.
     - A hard link inside the clone to an outside file reads (W2). Git never creates a hard link in a worktree, and making one needs a local process.
     - Every swap needs a local process running as the user, racing the read.
   - **One nit (R4-n1):** the O_NONBLOCK comment.

3. **Is the worldHost residual acceptable?** Yes.
   - **What gates it.** depsFor and snapshotFromFiles still gate on the lexical `isCloneRoot(st.userDataPath, root)` (worldHost.ts:1003, :1269).
   - **Why a clone can't be missed.** The only producer of a clone root in worldHost is gitSource, which builds it as `join(st.userDataPath, 'world', 'repos', hash)`. It is always the lexical spelling, so the gate never misses a clone it makes.
   - **Why an alias can't get in.** A user-chosen root that aliases a clone (a junction or symlink to `world/repos/<hash>`, or a Git Bash spelling) comes in through world:map-project, open-folder or pick-folder. Those refuse it via forbiddenFolderReal, which resolves the real path against userData. So a link to a clone cannot become a world root.
   - **The other way round.** A clone whose root is a link inside the clone reaches the sweep through sweepSourceFor, which confines by realpath (C3).
   - **What would break it.** worldHost would be exposed only by a new producer of world roots that skips forbiddenFolderReal. A comment at the isCloneRoot call saying so would be cheap.

4. **Is the projectKey ruling acceptable for 2.0?** Yes.
   - **What collides.** On POSIX, `group\repo` and `group/repo` share a key, so they share one graph file. This predates Lumopolis.
   - **Why it's harmless now.** With M1 fixed, two such roots no longer share a build's listing or reader. The worst case is that the last root built owns the key's graph, and the other rebuilds on its next sweep.
   - **Why it's rare.** It needs a POSIX folder name with a backslash in it.
   - Worth a line in the known-limits notes, not a fix in 2.0.

5. **Regressions and new races.**
   - **index.ts callers.** memory:ingest-code, buildGraphFor, the watcher with its full re-sweep fallback, and reindexRepoGraph all take one `source` from graphSourceFor or sweepSourceFor, and runCodeIngest takes the same one. `ingestNoSource` and `srcReadPlain`/`srcListPlain` are killed. I found no caller that still lists or reads on its own.
   - **worldHost.** It is unchanged apart from the shared reader (`hostUnconfined` is killed).
   - **Generation numbering.** It is sound (table, M2). It does not interact with coalescing, because a joined build lists once.
   - **The 8-at-once deadline.** It is sound. graphLock is held for the whole settle and released in finally. A read that outlives the deadline is dropped by the race and never applied (T6), and its file keeps the last version. A hung reader never holds the project past about one read timeout (T5).
   - **The one new defect is R4-m1.**

## Findings

### R4-m1 (minor, but fix before landing): copyFile from the live graph into itself loops forever, so main freezes and then dies out of memory

- **Where.** In the failed or empty-listing branch, settleEdits targets the live graph (`out = stateFor(projectKey)`, codeGraph.ts:559). For a retry file whose settle read fails again or times out, it calls `copyFile(stateFor(key), target, file)` (:646), with `from === to`.
- **Why it loops.** copyFile iterates `from.idsByFile.get(file)` and calls addSymbolRec(to, ...) for each id. addSymbolRec pushes the id onto `to.idsByFile.get(file)`, which is the very array being iterated. When that array is non-empty the loop never ends: each pass appends one more id.
- **When the array is non-empty.**
  - It should never be. The comment at :641-643 says "a file on this list is not in `target`": the batch that failed removed it from every graph it writes.
  - `brain:import` (Settings, Import Memory; index.ts:3280) breaks that. It calls `initCodeGraph(ud)` without graphLock, which replaces `graphs` with the imported files and so brings the file back into the live graph while the build is still listing.
- **Reproduction (L1).** The probe runs these steps:
  1. Build 3 files at v1, and copy the persisted graph to a second folder.
  2. Start a rebuild whose listing is held.
  3. Run a watcher batch whose read of f0 fails EBUSY, so f0 goes on `retry` and out of the live graph.
  4. Run `initCodeGraph(<copy>)`, which brings f0 v1 back.
  5. Release the listing as `[]`, with f0's settle read failing EBUSY.

  Results:
  - **Control** (the settle read succeeds): it passes.
  - **Hang:** it hits "FATAL ERROR: Reached heap limit" in 18 s at `--max-old-space-size=300`.
  - **Hang with the guard below:** it passes.
- **Likelihood: low.** It needs four things at once:
  - a memory import by the user;
  - during a rebuild whose listing fails, or comes back empty over an existing graph;
  - after an edit's read of a file failed (not gone) during that listing;
  - and that file's settle read failing or timing out again.
- **Outcome: the worst this code can do.** It is a synchronous infinite loop on Electron main, so the UI freezes and then the process crashes out of memory, taking every terminal and agent session with it.
- **Fix.** Either line works:

  ```ts
  function copyFile(from: GraphState, to: GraphState, file: string): boolean {
    if (from === to) return (from.idsByFile.get(file)?.length ?? 0) > 0 || from.fileImports.has(file)
  ```

  or iterate a copy (`for (const id of [...ids])`), which also keeps any other future self-copy safe.
- **Follow-up.** The deeper issue, which predates this branch, is that initCodeGraph swaps `graphs` under a running build without the lock. Taking graphLock in brain:import's initCodeGraph, or having a build notice the swap, would close the whole class.
- **Test.** L1 (above) is a ready branch test: about 25 lines, using a 16-hex key so GRAPH_FILE_RE loads the copy.

### R4-n1 (nit): the FIFO comment

The comment says opening with O_NONBLOCK means a FIFO "read fails". On POSIX, a nonblocking FIFO with no writer reads EOF, so the result is `''`: an empty file, not a failure. The behaviour is harmless (no hang, nothing indexed), but the comment is wrong. On Windows the flag is 0, and named pipes do not live in a worktree.

### R4-n2 (nit, performance): a clone read now costs two realpaths, an fstat and an lstat

That is fine for the sweep, which is I/O-bound and runs 8 settle reads at once. Measure it if a large clone's first compile slows down.

### R4-n3 (nit): two spellings of one folder no longer coalesce

`C:\x` and `c:/x` (same key, different `deps.root`) now run back to back instead of merging. That costs an extra build, not correctness, and it is the price of M1. Normalizing `deps.root` before the comparison would restore the merge, if it ever matters.

## Mutants (30, all killed)

Branch failures are tests failed across the 13 branch files the runner uses: the 12 code-graph, ingest and world files, plus mainIpcMemory.

| Mutant | Branch failures | Probes failed |
|---|---|---|
| noRootCheck (join across roots) | 2 | Q5 |
| fillNoRetry | 5 | T2, T2b |
| fillRetryAlways (gone files retried too) | 1 | T2c |
| noCopyFile | 4 | T2 |
| copyWhenGone | 1 | none |
| perReadDeadline | 2 | none |
| serialSettle | 2 | none |
| perReadSerial | 2 | T5 |
| emptyNoSettle | 3 | T7 |
| settleNoGoneRemove | 5 | T7 |
| settleIntoLive | 10 | T2, T2b |
| genNoCheck | 1 | none |
| noInsideReal | 2 | none |
| walkPlainRead | 2 | none |
| discTextPlain | 2 | none |
| discStatPlain | 1 | none |
| srcReadPlain | 6 | C2, C3 |
| srcListPlain | 5 | none |
| noDevIno | 1 | W1 |
| noPreOpen | 2 | none |
| noPostOpen | 1 | none |
| lstatFollows (stat in place of lstat) | 1 | none |
| cloneLexicalOnly | 4 | C2 |
| cloneNoShellNorm | 1 | C1 |
| cloneTopIsRoot | 5 | C1, C3 |
| readerNoRecheck | 1 | none |
| ingestNoSource | 5 | none |
| hostUnconfined | 3 | none |
| markFailedKeepsMark | 2 | none |
| joinKeepsFirstDeps | 6 | Q1, Q6 |

No survivors, and so no equivalence calls this round. The mutants killed by a single branch test lean on that one test:
- copyWhenGone
- fillRetryAlways
- genNoCheck
- discStatPlain
- noPostOpen
- lstatFollows
- readerNoRecheck
- noDevIno
- cloneNoShellNorm

Folding T2c, W1 and C1 into the branch would give each of fillRetryAlways, noDevIno and cloneNoShellNorm a second killer.


# Round 5: 4ccefc27 (diff 81ce6c3e..4ccefc27)

Reviewer: Opus (adversarial). I worked in a throwaway worktree at 4ccefc27, with main's node_modules junctioned in, and ran targeted files only. The worktree is removed (the junction came off first) and main's node_modules is intact.

- **Baseline.** 15 files pass, 409 tests with 1 skipped: codeGraphAside, codeGraphSweepGate, codeGraphCloneConfine, codeGraph, codeGraphPerRepo, codeGraphYield, codeGraphSnapshot, codeGraphSnapshotNotes, codeGraphMcp, repoFileList, codeIngest, codeIngestListing, worldFolderSafety, worldRootIgnore and worldHost. index.ts is not in this diff, so I did not run mainIpcMemory.
- **Probes.** I added two probe files, never committed: `zzProbe5.test.ts` (L1-L4, S1, S2, W1) and `zzProbe5b.test.ts` (S3). Copies are in the session scratchpad.

## Verdict: **land**

- **No blockers, no important findings.** R4-m1 is closed, Codex r5's 2, 6, 7 and 8 are closed, and the projectKey ruling (Codex r5 1) stands as documented.
- **I sign off the serialises-jobs test edit.** It still proves serialisation (question 4).
- **One minor and three nits.** The minor, R5-m1, is cheap and worth a follow-up, but it should not hold the branch.
- **Mutants: 14 of 14 killed.** The branch's own tests kill every one. My probes add kills for 5.

## Status

| Item | Status at 4ccefc27 | Evidence |
|---|---|---|
| Opus R4-m1: copyFile from the live graph into itself loops | **Closed.** copyFile returns at once when `from === to`, true if the graph holds the file. A retry read that got a newer version calls `removeFile(target, file)` and then `indexExtract`, in one synchronous step, so the imported version is replaced, never doubled. | L1 (settle EBUSY: done in about 250 ms, imported v1 kept); L2 (settle ok: exactly `f0_v2`); L4 (no import: exactly one f0 symbol); `noSelfGuard` (branch tests fail; my probe file crashes out of memory); `noRemoveBeforeIndex` (branch test and L2) |
| Codex r5 2: a newer failed listing doesn't record its generation | **Closed.** `newest()` takes the generation on success, on `listed === null` and on a confinement refusal. An older listing that comes back after any of those writes nothing. | `failedNoGen`, `refusedNoGen` killed |
| Codex r5 6: a batch's retry outlives the build's own ENOENT | **Closed.** fillGraph's gone read deletes the file from `rec.retry`. Ordering is right: a batch that fails after that read puts the file back on retry, and its settle re-reads it. | `goneKeepsRetry` killed |
| Codex r5 7: wall-clock deadline; settle reads uncapped across builds | **Closed.** The deadline uses `performance.now()`. settleSlots caps a project's outstanding settle reads at 8 across builds. A slot is freed when the underlying read settles, not when the race gives up on it. | S1, S3; `wallClock`, `noSlotCap`, `freeAtDeadline`, `noWake`, `noResetSlots` killed |
| Codex r5 8: worldHost reads an alias to a clone with the plain reader | **Closed (option A).** refuseClonedAlias runs per compile request, per watcher recompile and in snapshotFromFiles. A root that is not spelled as a clone but whose realpath is in one is refused with FORBIDDEN_FOLDER, and the pick (forbiddenFolderReal) now has a junction test too. | Branch test (compile through the alias and inside it, snapshotFromFiles, notifyChanged: nothing compiled or saved); W1; `noRefuseCompile`, `noRefuseWatcher`, `noRefuseSnapshot`, `refuseLexicalToo` killed |
| Codex r5 1: projectKey collision | **Ruling stands** (Round 4, question 4). projectKey.ts now spells out the worst case. | — |

## The coordinator's questions

1. **Is R4-m1 closed, and is the removeFile-before-index change correct with no lost symbols?** Yes.
   - **When the target holds the file.** That is the live graph after an import, in the failed or empty-listing branch. The import's version goes and the newer read's version comes in, with no await between the two, so a reader never sees the file missing (L2).
   - **When the target is aside, or is a first build's own graph.** It never holds the file, so `removeFile` is a no-op (L4). After an import during a first build, the build's graph is no longer in `graphs` and is published over the import, as before. So no symbol is lost that was not already superseded.
   - **What's left is R5-m1.** It is an outcome where the target should lose a file and doesn't, not a loss.

2. **Is refuseClonedAlias sound, does it cover every route, and is the documented gap acceptable?** Yes to all three.
   - **Routes.** A world root reaches the host through these calls:
     - compile (map-project, open-folder, pick-folder, a clone's result, relayout);
     - notifyChanged (the watcher);
     - snapshotFromFiles (index.ts:2950).

     get, read, annotate, cancelCompile and cancelClone read no project files. cloneSource and updateSource produce clone roots in the lexical spelling. Every route that reads asks first, and each check is placed before the first read of the root: after stagesOf, which reads only the store.
   - **Spellings (W1, this box).** A real clone spelled natively, with forward slashes, with a trailing backslash or lower-cased is accepted as a clone and confined. A Git Bash spelling (`/c/...`) of a real clone is **refused**. That fails closed, and nothing sends one today, since gitSource joins native paths (R5-n1).
   - **The gap.** A label follow-up or a late-CI recompile reuses a snapshot whose root was checked when its compile ran. It needs a junction the user picked to be re-pointed into a clone between that check and the reuse, which means a local writer racing the app: the same class as the accepted time-of-check residuals. Acceptable.

3. **Any new hang or starvation, and can a project's slots stay leaked forever?**
   - **A leak forever needs reads that never settle at all.** Then, yes: 8 such reads hold the project's 8 slots for the life of the process.
   - **S1 measures what that costs.** After a build that leaves 8 hung settle reads:
     - the next build's settle gets no slot, waits one limit (313 ms at readMs=300), and keeps the last version of its retry file (`settleCalls: 0`, f0 stays v1);
     - once the hung reads settle, the next build settles at once (5 ms, f0 becomes v2).

     So it is bounded starvation: each build still ends within about one read limit and loses nothing it had. It is not a hang.
   - **Why this is better than before.** At 81ce6c3e each build would have added 8 more leaked reads. Main's libuv pool is 16 threads (threadpoolEnv.ts), so two such builds would have wedged every fs, crypto and DNS call in main. The cap turns a process-wide wedge into one project's settles going stale.
   - **The wait path (S3).** A settle waiting on an earlier build's slots takes each slot as its read comes back, and publishes all 8 v2 files within the limit. Under `noWake`, every file stays v1.
   - **Lost wakeups.** There are none that matter. Builds of a key run one at a time and settle under graphLock, so every waiter in a project's set belongs to one settle and shares one deadline. A waiter woken past the deadline means all of them are past it.
   - **Clock.** `performance.now()` is monotonic, and `bounded` uses setTimeout, which already is.
   - **Out of r5's scope:** fillGraph's own reads and watcher batch reads are still uncapped. A disk that hangs forever leaks one fillGraph read per file, one at a time, per build. That predates r5 (R2-m2).
   - **Nit (R5-n2):** a leaked slot is silent. A one-time log line when a project's 8 slots are all taken past a deadline would make the stale state visible.

4. **Does the serialises-jobs edit still prove serialisation?** Yes, **signed off**.
   - **The mutant.** I made `serial` run each job at once (`const next = fn()`). The edited test failed 6 out of 6 runs, with `start second` before `end first`. The unmutated code passed 3 out of 3.
   - **Why it still holds.** The `waitFor` only replaces a one-tick wait for the first job, which now takes a realpath to start. The exact four-step order is still asserted.
   - **The one way it could miss a break.** If the second job's realpath were slower than the first job's start plus one tick plus the release, a broken queue would put `start second` after `end first`.
   - **Optional hardening.** Wait until the second compile's request has passed its refusal (for example, `await sleep(50)` before `release()`). That would make the catch independent of realpath timing.

## Findings

### R5-m1 (minor): after an import, a settle read that finds a file gone (or past the cap, or with nothing to index) leaves the imported version in the live graph

- **Where.** In the retry loop of settleEdits, only `ex` (a new version) and `unread` (keep the last version) change `target`. A read that found the file gone, too large, or with no symbols returns without touching `target`.
- **When that's wrong.** In the failed or empty-listing branch, the target is the live graph. If a brain import loaded the file back (the R4-m1 setup), it stays, though the read just showed it should not.
- **Reproduction.** L3 is the L1 setup with the settle read throwing ENOENT. It ends with `["f0_v1"]` in the live graph and on disk.
- **Impact.** A stale symbol of a deleted file, until the next sweep or the next event for it. It needs a memory import during a rebuild whose listing fails or comes back empty. Nothing hangs and nothing is lost.
- **Fix.** It's about 3 lines: when `!ex && !unread` and `target` holds the file, call `removeFile(target, file)` and set `changed = true`. L3 then becomes a branch test.

### R5-n1 (nit): the host refuses a Git Bash spelling of a real clone instead of confining it

refuseClonedAlias uses the lexical isCloneRoot, which doesn't normalize shell spellings, as its "is a clone" test. cloneConfinement does normalize them. So `/c/.../world/repos/<hash>` is refused rather than read confined (W1). That fails closed and nothing produces that spelling today. If it ever matters, test with `cloneConfinement(...) === cloneTop(lexical)`, or normalize before isCloneRoot.

### R5-n2 (nit): leaked settle slots are silent

See question 3.

### R5-n3 (nit): the serialises-jobs test leans on realpath timing to catch a broken queue

See question 4. Optional.

## Mutants (14, all killed)

The branch failures are over the 12 code-graph, ingest and world files.

| Mutant | Branch failures | Probes failed |
|---|---|---|
| noSelfGuard (no `from === to` return) | 3 | probe file OOM (L1 loops) |
| noRemoveBeforeIndex | 1 | L2 |
| goneKeepsRetry (ENOENT leaves the retry) | 1 | none |
| failedNoGen (failed listing takes no generation) | 1 | none |
| refusedNoGen (refused listing takes no generation) | 1 | none |
| wallClock (Date.now for the deadline) | 1 | none |
| noSlotCap (no cross-build cap) | 1 | S1 |
| freeAtDeadline (slot freed when the race gives up) | 1 | S1 |
| noWake (a freed slot wakes nobody) | 2 | S3 (run separately) |
| noRefuseCompile | 1 | none |
| noRefuseWatcher | 1 | none |
| noRefuseSnapshot | 1 | none |
| refuseLexicalToo (no early return for a lexical clone) | 4 | none |
| noResetSlots (test reset keeps slots) | 6 | none |

L3 fails at baseline (R5-m1), so it is not counted as a kill anywhere. Most mutants rest on a single branch test: S1 and S3 would give the slot mutants a second killer, and L2 and L3 would do the same for the settle ones.
