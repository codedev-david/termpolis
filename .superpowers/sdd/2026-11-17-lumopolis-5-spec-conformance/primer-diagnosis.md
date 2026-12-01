# Memory primer latency: diagnosis (WPA item 1, plus item 3)

Date: 2026-11-23. Read-only diagnosis against main at dadc85fc. No tracked file was changed.
The scratch harness lives outside the repo, in
`C:\Users\DAVIDE~1\AppData\Local\Temp\claude\6c3e0b63df8cb4f2\6355b06f-46c4-49bb-9195-9ad9d43ad305\scratchpad\primer\`
(`primerBench.test.ts`, `bench.config.mjs`, and results in `bench-run2-results.txt`, `bench-run3-results.txt` and `bench-run4-results.txt`).

## Verdict

The primer's own work is small. On a 1,000–3,000 entry store with the real bge-small embedder and the real ms-marco
cross-encoder it costs **50–90 ms with rerank off, 400–680 ms with rerank on, and 1–3 ms on a search-cache hit**.
The 99–108 s comes from **waiting for CPU and for the memory host's one JS thread**, not from searching:

1. **The memory host runs at BELOW_NORMAL priority.** It lowers itself at start
   (`memoryHost.ts:416`, `lowerHostPriority({ host: 'memory' })`). When every core is busy at NORMAL priority (the e2e run:
   SwiftShader rendering, the world compile, a PowerShell-started mock agent, Playwright), the Windows scheduler runs a
   BELOW_NORMAL thread only when the starvation booster lifts it, about one quantum every few seconds. Measured in the
   harness with 22 busy NORMAL processes on 22 cores, the same primer (rerank on) took **1.1–1.5 s at NORMAL and 0.6 s to
   321 s at BELOW_NORMAL**. The spread is the starvation lottery, so the time is unbounded. See "Measurements".
2. **Everything the memory brain does shares that one thread, first come first served, with no lane.** It serves
   conversation and code ingest (each `memoryWrite` awaits an in-thread embed, `swarmMemory.ts` ~1548), `memoryKnownHashes`
   batches, `memoryLink`, the idle Weave (`weaveNeighboursBatch` over 300 candidates, `index.ts:5378`, 57–240 s a pass in
   field logs), `persistMemoryIndex`, sync reloads and `compactSelfShard` (both run the synchronous `reloadFrom`: a 464 MB
   read and about 108k decrypts that block the thread outright). A primer search queues behind all of it.
3. **The primer multiplies the wait.** It runs at least two full searches **one after the other** (the project read, then
   the global read, `contextPrimer.ts:408` and `:412`). Each search embeds the query and reranks. Each read is a doubling
   `fillVisible` loop (`contextPrimer.ts:381-399`, 40 → 80 → 100) wrapped around `correctedSearch`, which is another doubling
   `fillVisible` (`index.ts:3130-3131`, `SEARCH_READ` at `index.ts:462`). In the worst case that is 6 host round trips per
   scope, 12 in all, plus `memoryList` for the recent lane. Every round trip waits its turn on a starved thread again.
4. **The 10 s cap does not stop anything.** `bounded()` in `askRunner.ts:66-83` rejects only the promise the ask is
   waiting on. The searches already posted to the host keep running and keep the host busy for the next caller, including
   the next ask's primer.

The field data agrees. The `recall` metric (`index.ts:2466`, `:4626`) in `memory-metrics.jsonl` on this machine, 1,344
searches: **p50 421 ms, p75 610 ms, p90 913 ms, p95 1.32 s, p99 6.16 s, max 52.9 s**, with 10 searches over 10 s. A search
normally costs well under a second; the tail is waiting. The `memoryClient` slow-call log (`SLOW_CALL_MS` 2000,
`memoryClient.ts:116`, `:546-548`) in `app.log` shows the same pattern for calls that do almost no work: `memoryKnownHashes`
averaged 3.5–6 s with a 58 s maximum, and `memorySearch` averaged 4.8–6.9 s with a 58 s maximum.

## (1) What the primer does, step by step

| # | Step | Where | Cost alone (measured) |
|---|------|-------|------|
| 0 | Ask wraps the primer in a 10 s cap | `askRunner.ts:52` (`DEFAULT_PREP_TIMEOUT_MS`), `:147`, `bounded()` `:66-83` | 0 |
| 1 | `runHeadless` calls `deps.primer(cwd)` | `headlessExec.ts:387-389` → `index.ts:2841` | 0 |
| 2 | `headlessPrimer`: constant query `recent work, decisions, conventions, and context for <slug>`, limit `getPrimerLimit()` (10), snippets 400 chars | `index.ts:4065-4078` | 0 |
| 3 | `buildContextPrimer`: `candidateLimit = min(limit*4, 100)` = 40; world probe runs alongside | `contextPrimer.ts:318-334`, `:324` | ~0 |
| 4 | **Project read**: `readCandidates(cwd, true)` → `fillVisible(40 → 80 → 100)` → `correctedSearch` → `fillVisible(SEARCH_READ)` → `memoryClient.call('memorySearch')` → host | `contextPrimer.ts:381-399`, `:408`; `index.ts:3130`; `memoryClient.ts:769-804` | one search |
| 4a | In the host, `memorySearch`: normalize the project, cache lookup (`searchGen` in the key, so any write since is a miss), filter the pool, **embed the query** (bge-small, in-thread WASM, 1 thread), vector scan (HNSW or packed brute force), lexical fuse, gates, **cross-encoder rerank of the top 8** (worker thread, 3 s limit), cache store | `swarmMemory.ts:2261-2440`; cache `:2087`, key `:2258`; rerank `:2423-2437` | query embed 18–25 ms; rerank ~170–300 ms per search; scan and fuse a few ms at 3k entries |
| 5 | **Global read**, the same again with no scope, **after** step 4 finishes | `contextPrimer.ts:412` | one search |
| 6 | `collectRecent` → `primerRecent` → `memoryList` (host call, sort by ts) | `contextPrimer.ts:239`, `:529`; `primerLane.ts:32`; `swarmMemory.ts:2695` | a few ms |
| 7 | Gate, dedupe, format | `contextPrimer.ts` | <1 ms |

The steps that dominate when the machine is idle are the two reranks (about 85% of the 400–680 ms). When the machine is
busy, **queueing and CPU starvation of the BELOW_NORMAL host dominate, by two orders of magnitude**.

No query embedding cache exists (`embed()` at `swarmMemory.ts:4149` calls `embedText` every time), and the search cache
misses on every deeper `fillVisible` read because `limit` is part of the key, and on every read during ingest because
every write bumps `searchGen` (`bumpSearchGen`, `swarmMemory.ts:2088`).

## (2) Queueing and priority

- **The client has no queue, priority or cancel.** `memoryClient.call` (`memoryClient.ts:769-804`) posts
  `{ kind: 'call', id, fn, args }` and waits up to `CALL_TIMEOUT_MS` 60 s (`:107`; 300 s for `weaveNeighboursBatch`,
  `:113`). Every caller (ingest, Weave, the Memory panel, MCP `memory_search`, label context, the primer) posts to the
  same port.
- **The host has no queue either; it has a single thread.** `handleMessage` (`memoryHost.ts:380`) → `handleCall` (~330-340)
  starts each call as soon as it arrives. Calls interleave at every `await`, so a primer search competes with whatever is
  mid-flight, and anything synchronous (a `reloadFrom`, a lexical rebuild, a big `JSON.stringify` for persist) blocks it
  completely. The only yielding is inside Weave (`yieldToQueue`, `memoryHost.ts:200-209`) and the HNSW build.
- **Process priority works against the interactive caller.** The host lowers its OWN priority to BELOW_NORMAL
  (`memoryHost.ts:416`; `hostPriority.ts`). `raiseHostPriority` (ABOVE_NORMAL, `hostPriority.ts:76`) exists but only the pty
  host uses it (`ptyHost.ts:344`). The world host also lowers itself (`worldHost.ts:1225`). David's rule
  (`hostPriority.ts:1-17`) is that a host changes only its own priority, never another process's, and main never changes
  its own. A fix must stay inside that rule.
- **The rerank worker inherits the host's priority.** It is a `worker_thread` inside the host process
  (`memoryHost.ts:419`, `crossEncoderRerank.ts`), so it is BELOW_NORMAL too. Its 3 s limit (`WORKER_CALL_TIMEOUT_MS`,
  `crossEncoderRerank.ts:77`) times out under starvation, and three timeouts turn rerank off for the session
  (`WORKER_MAX_TIMEOUTS`, `:79`). That is one more way a busy machine changes recall quality without saying so.
- **e2e conditions make it worst.** `world-responsive.spec.ts:118-139` launches with SwiftShader (software GL on every
  core), a scratch store, and labelling off. The store is small, so the search itself is cheap there; the e2e time is
  almost all CPU starvation of a BELOW_NORMAL process while SwiftShader and the world compile run at NORMAL.

## (3) Measurements

Harness: real `swarmMemory`, `localEmbedder`, `crossEncoderRerank` and `contextPrimer` imported by absolute path, run under
vitest in a single fork, on a scratch store in `os.tmpdir()` (half the entries in the primer's project, half in another).
The rerank model ran in-thread (no worker spawner outside the host), on one WASM thread. No e2e lock was taken, no
process or network enumeration was run, and the busy load was this harness's own time-limited child processes.

Machine: 22 logical cores.

| Case | N=200 | N=1,000 | N=3,000 |
|---|---|---|---|
| First write (embedder cold load + embed) | 522 ms | 502–617 ms | 486 ms |
| Warm write (embed) | 46 ms | 32 ms | 31 ms |
| Warm query embed | 19 ms | 19–25 ms | 18 ms |
| Fill, average per write | 40 ms | 41 ms | 46 ms |
| Primer, rerank off, first search (lexical build) | 66 ms | 57 ms | 88 ms |
| Primer, rerank off, after one write | 54 ms | 57 ms | 92 ms |
| Primer, search cache hit | 2 ms | 1 ms | 2–3 ms |
| Primer, rerank on, cross-encoder cold load | 617 ms | 516 ms | 680 ms |
| Primer, rerank on, warm, cache missed | 429 ms | 395 ms | 570 ms |
| Primer, rerank on, during back-to-back ingest writes | 487 ms | 411 ms | 561 ms |
| Primer, rerank off, during ingest | 47 ms | 47 ms | 79 ms |

The harness primer made 2 `memorySearch` calls each time: the scratch store had nothing for the correction overlay or the
substance gate to remove, so no `fillVisible` loop went deeper. On the real brain those filters can drop rows, and each
drop that empties a page costs another full search.

CPU saturation, 22 busy NORMAL-priority child processes on 22 cores:

| Case | Run 2 (N=3,000) | Run 3 (N=1,000) | Run 4 (N=1,000, repeated) |
|---|---|---|---|
| Primer, rerank on, harness at NORMAL | 1,520 ms | 1,085 ms | 1,404 ms |
| Primer, rerank on, harness at BELOW_NORMAL | **49,926 ms** | 1,602 ms | **320,947 ms**, then 738, 783, 575 ms |
| Primer, rerank off, harness at BELOW_NORMAL | | 224 ms | **38,007 ms**, then 94, 81, 70 ms |
| Query embed alone, BELOW_NORMAL | | 134 ms | 48 ms |

What this shows:

- At NORMAL priority, full saturation costs the primer about 2–3x (0.4–0.6 s → 1.1–1.5 s). Bounded.
- At BELOW_NORMAL under the same load the time is **not bounded**: the identical primer took 1.6 s in one run, 49.9 s in
  another and 321 s in a third. In run 4 the first primer after the drop to BELOW_NORMAL took **321 s** and the next one, with rerank off,
  **38 s**; the six after it, still inside the same 400 s busy window, took 70–783 ms. That is the Windows starvation
  booster deciding when the thread gets a quantum. It reproduces the field shape
  (most calls fine, a tail of tens of seconds) and the e2e result (5 of 12 sizes hit the 10 s cap).
- Rerank is the part that suffers most, because it is the longest stretch of CPU per search: rerank off at BELOW_NORMAL
  saturated was 224 ms against 1.6 s with it on in the same run.
- Memory: harness RSS 264–382 MB.

## (4) Fixes, ranked by impact and risk

Expected latencies assume this machine; "busy" means all cores busy at NORMAL, as under e2e SwiftShader.

| Rank | Fix | Impact | Risk | Expected primer latency |
|---|---|---|---|---|
| 1 | **Primer cache per project, stale-while-revalidate**, in main | Removes the host from the ask path entirely | Low | ~0–5 ms idle and busy, once warmed |
| 2 | **Interactive lane in the host**: the host raises its own priority while an interactive call is pending, and interactive calls go ahead of background ones | Bounds every interactive memory call, not just the primer | Medium | idle 0.4–0.6 s (rerank on); busy 1–1.5 s |
| 3 | **Cheaper primer reads**: one combined read instead of two sequential ones, `rerank: false` for the primer, no nested `fillVisible` | Cuts the work per primer 5–10x | Low | idle 50–90 ms; busy usually 0.07–0.2 s, but still unbounded at BELOW_NORMAL (38 s seen) until fix 2 |
| 4 | **Real cancel** of in-flight host calls | Stops abandoned primers from slowing the next caller | Medium | no change to one primer; stops the pile-up |
| 5 | Embeds on a worker, background loops yield between items | Lets a primer interleave with ingest | Medium–high | improves the queue wait under ingest |

### 1. Primer cache per project (top fix)

The primer query is a constant per project (`index.ts:4068`), so its answer can be kept in main, keyed by `projectKeyOf(cwd)`
plus the primer limit and the rerank setting.

- Serve the cached text at once when it exists, and start a refresh in the background when it is older than a few minutes
  or the store changed since (a cheap `memoryCount` or a write counter the host already has as `searchGen`).
- Warm it when the world opens for a project, and when an ingest pass settles (the indexer's pass result).
- The first ask on a project still pays one primer, which fixes 2 and 3 then bound.
- The text is derived from local memory and already lands in the agent's prompt; keep it in main's memory only, never on
  disk, so the encryption story does not change. Drop it on lock, on a memory clear, and when a correction or delete lands.

### 2. Interactive lane in the host

The rule allows a host to change its own priority. Two parts, both inside `memoryHost.ts`:

- **Priority**: count pending interactive calls. On 0 → 1, call `raiseHostPriority({ host: 'memory' })` (or just restore
  NORMAL); on 1 → 0, lower again. Keep the kill switch (`TERMPOLIS_NO_HOST_PRIORITY`). Lowering again matters: the host's
  CPU-heavy background work is why it was lowered in the first place (typing lag, `project_v1_47_learning_loop.md`).
- **Order**: the client marks calls `lane: 'interactive' | 'background'` (primer, MCP `memory_search`, Memory panel,
  label context are interactive; ingest writes, `memoryKnownHashes`, Weave, persist, consolidation are background).
  Background handlers take a host-side semaphore that an interactive call holds while it runs, and long background loops
  check it between items. The Weave already yields (`memoryHost.ts:200-209`); ingest needs the same between writes.
- Synchronous `reloadFrom` still blocks the thread for its whole length. It should either become async in chunks or be
  scheduled when no interactive call is pending.

### 3. Cheaper primer reads

- Run the project and global reads **together**. Either `Promise.all` them (the host interleaves, so both waits overlap),
  or better, issue one `crossProject` search that already returns both buckets with same-project rows ranked first
  (`swarmMemory.ts:2284-2286`, the C6 damping) and split them in `buildContextPrimer`.
- Pass `rerank: false` for the primer. It is a digest of recent context, not a precision answer; the gates and the recent
  lane decide what lands. In the saturated runs it cut a normal primer from 0.6–1.6 s to 0.07–0.22 s, though it did not prevent the 38 s stall in run 4: only fix 2 bounds that.
- Do not nest `fillVisible`: let `buildContextPrimer` ask once for 100 (the ceiling) and filter locally, instead of 40 → 80
  → 100 around a `correctedSearch` that may itself go 40 → 80 → 100.
- Cache the query embedding for the constant query (one entry per project).

### 4. What a real cancel needs

Today the cap only stops the waiting. A cancel that frees the host needs every layer:

1. **askRunner**: pass its `AbortController` signal into `deps.primer(cwd, signal)` instead of only racing it
   (`askRunner.ts:147`).
2. **headlessPrimer / buildContextPrimer**: take the signal and check it between reads, so the global read never starts
   after a cancel, and no deeper `fillVisible` page is asked for (`doorFill.ts:49` loop gets a `signal.aborted` check).
3. **correctedSearch / memorySearch wrapper in main**: forward the signal to `memoryClient.call`.
4. **memoryClient.call**: on abort, delete the pending entry, reject with an AbortError, and post
   `{ kind: 'cancel', id }` to the host. The 60 s timeout should send the same cancel.
5. **memoryHost**: keep a map of in-flight call ids to an abort flag (an `AbortController` per call). `handleMessage`
   handles `cancel` by setting it. `memorySearch` takes an optional signal and checks it at its await points: after the
   query embed, after the lexical step, before the rerank, and after it; on abort it returns early and **does not store
   into `searchCache`**. A queued call (once there is a lane, fix 2) is dropped before it starts.
6. **Rerank worker**: a cancelled search must not leave its job in the worker. Either tag jobs with the call id and skip
   the reply, or let the worker drop jobs whose id was cancelled before it starts them. An in-progress ONNX run cannot be
   interrupted, so the worst case is one batch of 8 pairs.
7. **Writes are never cancelled mid-way**: a cancel only applies to reads; a write that started finishes, so the store
   stays consistent.

## (5) Label memory search scope

- **The defect** (progress.md line 293): label context searched decision notes with no project
  (`correctedSearch({ query, limit: 3, kind: 'decision' })` at the old `index.ts:2686-2689`), so another project's
  decisions could land on a world's claims as evidence. That is wrong data, and a privacy leak across projects in an
  exported page.
- **It is fixed on main** by 418c8682 (2026-11-21, "labelling only reads decision notes from the project being mapped"):
  `memoryForLabels` in `src/main/world/labelContext.ts` adds `project: root`, wired at `index.ts:2714`
  (`memory: memoryForLabels((o) => correctedSearch(o))`), and tested in `tests/electron/worldLabelContext.test.ts:207-211`.
  `progress.md:380` still lists it as open WPA item (3); it can be closed, with the residual items below.
- **Residual gaps, all in how `memorySearch` scopes a project** (`swarmMemory.ts:2268-2286`, `matchesProject` `:2041-2048`):
  1. **Path form changes the key.** `projectKeyOf` hashes the lowercased path with `\` turned into `/`
     (`projectKey.ts`), so `C:\Users\DavidEngelhart\repos\termpolis` → `fe043d5101f7f8c0` but the Git Bash form
     `/c/Users/DavidEngelhart/repos/termpolis` → `7288bd5e99366a50`. A world root in one form misses entries written
     under the other, which gives an empty or short evidence list rather than wrong data. Fix: normalize `/c/...` to
     `C:/...` in `projectKeyOf` (and a one-time re-key, or match either key).
  2. **Legacy entries match by slug only.** An entry with no `projectKey` matches any project with the same basename
     (`swarmMemory.ts:2045`), so `.../acme/api` and `.../globex/api` share legacy decisions. Fix: for label context (the
     notes go into an exportable page), skip entries without a `projectKey`, or require it via a `strictProject` option.
  3. **A home-folder root returns nothing**: `normalizeProjectSlug` of the home directory is `''` and `memorySearch`
     returns `[]` (`swarmMemory.ts:2269`). That is the safe direction; it only needs to be expected.
  4. **Cost**: each building's label context is a full search plus rerank on the same starved host
     (`CONTEXT_TIMEOUT_MS` 8000, `labelContext.ts:17`). Labelling a map is many such calls back to back; with fix 2 they should go
     in the background lane, and with fix 3 they should pass `rerank: false`, or labelling will crowd out the primer it
     runs beside.

## Key handling (from reading code only)

The store can be encrypted at rest. Main unwraps the at-rest key through Electron `safeStorage` (main-process only) and
passes it to the host once in the init message (`memoryHost.ts` `handleInit`, ~343-376); the host decrypts entries when
it loads or reloads the store, not per search. So the search path does no crypto. Decryption cost shows up only in
`reloadFrom`, which is synchronous and is the worst blocker on the host thread (fix 2, last bullet). No key was read or
printed during this diagnosis.
