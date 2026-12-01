# RESP review: 015b7247..72bf3554 (refs/batch/resp)

Scope: I read the full diff and the head versions of the changed files, and traced callers into `src/main/index.ts`, `memoryClient.ts`, `swarmMemory.ts`, `embedWorker.ts` and `WorldView.tsx`. I did not run any tests. Line numbers refer to head `72bf3554`.

Counts: **0 Critical, 2 Important, 7 Minor.**

---

## Important

### I-1. The startup warm probe now warms the worker, not the host thread, so the first interactive recall still pays the cold model load
`src/main/memoryHost.ts:381` (`embedsOffThread`), `src/main/memoryHost.ts:409`, `src/main/index.ts:5279`, `src/main/memoryClient.ts:1072`, `src/main/swarmMemory.ts` (`warmProbeEmbeddings`, about line 3325)

**What breaks:**
- `warmProbeEmbeddings` is sent with no lane. It is in neither `LANE_FREE_CALLS` nor `CANCELLABLE_READS`, so `embedsOffThread` returns true and the probe runs inside `runAsBackgroundEmbeds`.
- In the memory host, the spawner is `backgroundOnly: true` (line 522). The probe's `embed('warm probe', true)` therefore loads and warms the worker's ORT session. The host thread's in-process backend stays cold.
- The whole point of the 2.5 s timer at `index.ts:5279` is that "the first recall is not a cold model load (about 2.8 s in the field)". Every interactive embed stays in process, so that first cold load now lands on exactly the calls this branch protects:
  - the Ask primer's search (10 s budget)
  - agents' `memorySearch`
  - `routerClassify`, which has a 5 s deadline and goes on the interactive lane
- `embeddingsAvailable` latches true from the worker's vector. Status therefore reads "ready" while the host model has never loaded.
- `routerWarm` (`memoryClient.ts:1060`, also sent with no lane) is classified off-thread the same way. If it embeds anything, it warms the wrong session too.

**Fix:**
- Add `warmProbeEmbeddings` and `routerWarm` to the set that never embeds off thread: an explicit `ON_THREAD_CALLS` list checked in `embedsOffThread`, or send them with `lane: 'interactive'` semantics without taking the lane.
- Optionally, have the probe also warm the worker (one embed in each place), so the first ingest passage does not pay the worker's cold load either.
- Add a `memoryHostCancel` test: `embedsOffThread({ fn: 'warmProbeEmbeddings' })` is false, and the probe's embed sees `inBackgroundEmbeds() === false`.

### I-2. The WebGL cache is not cleared when the viewer drops to flat after repeated context loss, so a reopened pane claims 3D it cannot have
`src/renderer/src/world/engine/createWorldViewer.ts:300`, `:701` (`dropToFlat`), `:198-218`; `src/renderer/src/components/World/WorldView.tsx:147-168`

**What breaks:**
- `forgetWebGL()` is called only in the creation catch (line 311). The second context loss goes `onContextLost`, then `dropToFlat()`, then `graphics('flat')`. That disposes the 3D renderer, but `webglFound` stays true.
- After repeated GPU-process crashes, Chromium commonly blocks WebGL for the page (the "too many context losses" guard). On the next mount of WorldView, `useState(() => hasWebGL())` returns the cached true without probing, and `glGone` starts false, so `webgl` is true:
  - The legend and 3D-only UI show (`WorldView.tsx:891`).
  - The viewer's `createThreeRenderer` throws and the viewer silently uses its own 2D.
  - The recheck effect (lines 159-168) is never armed, because `webglFound` is true.
- Before the cache, the probe on remount would have returned false and the pane would have been honestly flat. This is a regression the cache introduces on exactly the path that matters for the software and weak-GPU machines this branch targets.

**Fix:**
- Call `forgetWebGL()` in `dropToFlat()`, and also on the first loss (`losses === 1`). The next open then probes again, which is cheap compared with a context loss.
- Have the creation-catch fallback also report `graphics('flat')`, so WorldView's `glGone` matches the viewer's real mode in that path.
- Add a `createWorldViewer` test: two `contextLost` events, then `hasWebGL()` probes again (the probe mock is called), and it returns false when the probe fails.

---

## Minor

### M-1. The worker's 60 s timeout counts queue time, and one timeout disables the worker for the life of the process
`src/main/localEmbedder.ts:273`, `:306-308`, `:314` (`tryWorkerEmbed`)

**What breaks:**
- The timeout starts when the embed is posted. `createWorkerTransport` handles messages one at a time, so the 60 s includes time spent waiting behind other embeds.
- Each bulk pass writes serially (code ingest yields after every write), but separate passes can run at the same time, each as its own background host call:
  - code ingest (`index.ts:2638`)
  - Claude notes (`:491`)
  - session episodes (`:630`, `:3473`)
  - summarization (`:5486`)
- With about three passes in flight and the 25 s per embed the new test cites for a busy machine, a queued embed can pass 60 s.
- On a timeout the worker is disposed and `workerTried` stays true, so `ensureWorker` never respawns it. Every later background embed then silently runs on the host thread, which is the pre-fix behaviour, with nothing logged.
- This is bounded and degrades rather than breaks, hence Minor.

**Fix:**
- Start the clock when the worker dequeues the message (have the transport report "started"), or scale the timeout by queue depth.
- Allow a respawn after a cooldown: reset `workerTried` some minutes after a failure.
- Log once when the worker is given up.

### M-2. The "Run one call against the whitelist" JSDoc is orphaned
`src/main/memoryHost.ts:374`

**What breaks:** The old JSDoc for `handleCall` now sits stacked above `embedsOffThread`'s own doc. Hovers and docs show the wrong text for both functions.

**Fix:** Move the block back above `handleCall`.

### M-3. Two ORT sessions in the memory host
`src/main/memoryHost.ts:522`

**What breaks:** The host's in-process backend and the worker each load bge-small q8 and an ORT WASM heap, which costs tens of MB more resident memory. This is acceptable, but it is not mentioned in the report or the comments.

**Fix:** Note the cost in the comment at line 522, or measure it once and record the figure in the report.

### M-4. Background throughput drops after interactive bursts
`src/main/hostLane.ts` (`busy`, `enter`, `idle`)

**What breaks:** Because `busy()` now includes the linger, every background call that arrives within 2 s of an interactive call waits up to `BACKGROUND_MAX_WAIT_MS` (1 s). During an active Ask session, ingest slows by up to 1 s per call. This is bounded and intended.

**Fix:** None required. Consider releasing all waiters together when the linger ends, rather than one at a time, if this shows up in soak timings.

### M-5. Long fence waits give a dt-capped step
`src/renderer/src/world/engine/threeRenderer.ts` (`lastDrawn` about 2757, `animate` about 2788)

**What breaks:** On SwiftShader, when the fence holds a frame for seconds, the next frame's `frameStep` caps dt at about 0.53 s. Damping and other dt-based motion then advance less than wall time, and glides look slower on very slow machines. This is cosmetic.

**Fix:** None needed. If wanted, use the fence's waited time as the step for the frame after a wait.

### M-6. Comment wording: the lazy initializer runs once per mount
`src/renderer/src/components/World/WorldView.tsx:147` (and the commit text)

**What breaks:** The text says the probe runs on "each render of WorldView". `useState(() => hasWebGL())` runs once per mount.

**Fix:** Reword to "each mount".

### M-7. world-visual: the ease-shape gate is narrower
`e2e/world-visual.spec.ts` (ease check)

**What breaks:** The early-shape assertion now applies only when `pts[0].t < 0.25 && pts[1].t <= 0.5`. On a slow runner that samples late, the check is skipped rather than failed. The per-point ease checks still prove the curve, so the test still proves easing. The `notch()` change to `toBuildingsTier` waits for real movement and then for frames, which makes the test stricter, not weaker.

**Fix:** Optional. Count skips and fail if the gate skips in every copy of a soak run, so it cannot be vacuous everywhere.

---

## Verified OK

**hasWebGL caching**
- A success is cached, and the creation failure calls `forgetWebGL()`.
- Tests reset the cache in `afterEach`, and there is a cache test.
- The only gap is I-2.

**Deferred first frame**
- `start` is deferred one rAF on software.
- `dispose` cancels `startRaf`.
- Pause, loss and dispose before start are each handled and tested in `threeRenderer.demand.test.ts`.

**One-frame-in-flight fence**
- WebGL2 only. WebGL1 has no fence, so frames are not gated.
- The loop reschedules rAF while the fence is pending, so it cannot stall.
- After `SOFTWARE_FENCE_MAX_MS` (10 s) the fence is dropped and the loop gap is widened.
- `changed` stays set while waiting, so no needed redraw is lost.
- Context loss drops the fence.
- The cap, change-waits-for-fence and lost-before-event cases are all tested.

**SOFTWARE_MAX_PIXELS clamp**
- `pixelBudgetRatio` scales by sqrt(budget/pixels), only on the software path.
- `fitBuffer` re-evaluates on resize, ratio change and `onContextRestored`, which re-reads `software`. The full ratio therefore comes back when a GPU or context returns.
- Tested for the 5K budget, the restore on a GPU, and the low tier.

**MSAA removal**
- In r160 the composer's render targets already have `samples = 0`, and the high tier always renders through the composer. `antialias: true` on the default framebuffer bought nothing visible there.
- The low tier was already `antialias: false`.
- GPU visuals are unchanged. The scene test pins both facts.

**Lost-context guard**
- `animate` returns early on `isContextLost()`, with no GL calls on a lost context.
- The harness models it, and it is tested.

**hostLane**
- The linger is bounded by the max wait.
- `idle()` honours the linger.
- With no linger, the old behaviour is kept and tested.

**Background lane and embedding worker**
- `AsyncLocalStorage` carries the background mark across awaits, and an outside embed started meanwhile stays in process. Both are tested.
- `ensureWorker` has no double spawn (`workerTried` is set synchronously).
- A failure falls back to the in-process backend (tested).
- The 60 s give-up disposes the worker (tested).
- A plain worker (memory in process, in main) keeps the 10 s bound and takes every embed (tested).
- Importing `embedWorker` inside a utilityProcess is inert, because `worker_threads.parentPort` is null there.

**Interactive calls stay on the host thread**
- Interactive, lane-free (single write, router learn, status reads) and agent cancellable reads all return false from `embedsOffThread`, tested.
- `routerClassify` is sent interactive.
- The exceptions are the warm calls in I-1.

**Soak workflow**
- Skipping the Playwright install on Windows, `mdutil -a -i off` on macOS, and `RESPONSIVE_REDUCED=1` for macOS all match `test.yml`'s e2e-windows, e2e-lumopolis-macos and e2e-smoke-macos jobs.

**ES2020 and line endings**
- The added renderer lines contain no `.at()`, `??=`, `||=`, `&&=`, `replaceAll`, `Object.hasOwn` or `structuredClone`.
- All 17 changed blobs contain zero CR bytes, so they are LF.

**Coverage**
- Each new branch has a direct test:
  - cache hit and miss
  - deferred start and its cancels
  - fence pending, signalled and capped
  - budget over and under, plus restore
  - lane linger and no linger
  - background-only spawner taken and skipped
  - background and plain timeouts
  - `embedsOffThread` truth table
- I did not run coverage. Nothing I saw looks likely to fall below lines 97, functions 96, branches 95 or statements 96, but CI's Windows coverage job is the authority.

---

## Verdict

**Approve after fixes.** Fix I-1 (keep the warm probe on the host thread) and I-2 (call `forgetWebGL` on flat or lost), each with a test. The Minors can ride along or be deferred. M-1 is the one worth doing soon, because its failure mode silently undoes the branch's main memory-host win.
