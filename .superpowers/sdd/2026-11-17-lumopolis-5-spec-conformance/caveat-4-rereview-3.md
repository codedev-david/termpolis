# Caveat 4, re-review 3 (25951f00)

Scope: Minors A and B from caveat-4-rereview-2.md, fixed by the "Round 3" commit 25951f00. Read-only review. I ran the new test 3 times, and it passed each time.

## Verdicts

**A: ADDRESSED.**
- src/main/world/worldHost.ts:668-673 adds a per-pass latch. `wasStopped` is set the first time `stopped()` sees `removed.has(key)`, and it stays set afterwards.
- :676 passes that `stopped` function to `depsFor`. :739 and :746 take `stopped?: () => boolean` and spread it into `LabelDeps`. Round 2's `stoppable` flag is gone.
- :682 saves the pass's own output only when `generations.get(key) === r.generation && !wasStopped`. A pass that was ever stopped always takes the from-cache recompile at :683-690, even if the generation is unchanged.
- label.ts:681 returns `failed: 'later'` for every batch handled during a stop, cached or not. A pass that was ever stopped therefore never saves its own output.

**B: ADDRESSED.**
- The doc comment at src/main/world/worldClient.ts:78-80 now says `refresh` also separates a read from a person opening the world, and that only an opening takes a removed world back through `cancelLabelling`.
- The comment is accurate. :481 calls `keyOf(root, opts.refresh !== false)`. :408 does `if (opened && removed.delete(key)) tellRemoved()`. :491, the read path, calls `keyOf(root)` and never takes a world back. Both callers of `refresh: false` are reads: src/main/index.ts:2863 and askRunner.ts:84.
- The comment mentions only the pane's `world:get`. Compile also takes a world back (:426, `keyOf(root, true)`), but that does not make the sentence wrong.

## Checks

- **Does the from-cache recompile restore the cached labels?** Yes.
  - It builds its deps with `depsFor(st, key, now.snap, fromCache)` (:689). `fromCache` is `async () => null` (:685). It has no `stopped` function, and `st.store.labelCache` is still wired in. Cache hits are therefore restored, and misses stay blank, as in the existing generation-changed path.
  - It starts no model calls, because the llm function returns null at once.
  - It cannot loop. `saveCompiled` (:645-651) only saves, bumps the generation, and posts `updated`. It does not call `labelLater`. The follow-up `loop` (:712-726) only repeats when `run.again` was set by a new trigger, and it stops if `removed.has(key)`.
- **Does the latch reset for a new run?** Yes. `wasStopped` is a `let` declared inside `labelOnce` (:669), so each pass and each follow-up pass starts with `false`. Nothing shares it across passes.
- **Is the test red without the fix?** By analysis, yes. I could not run it without the fix because the review is read-only.
  - The test is in tests/electron/worldHost.test.ts and is named "...taken back before its save...".
  - The generation is unchanged, because the pane's get does not compile. Without `!wasStopped`, :682 would save the 'blank' document. The expectations `not.toContain('blank')` and `toEqual(['cached','cached'])` would then fail.
- **Is the test deterministic?** Mostly. It passed 3 of 3 runs.
  - It uses `vi.waitFor` and a manually released promise, with no timers.
  - The mock asserts `expect(deps.label.stopped()).toBe(true)` after the llm result. The test sends `labelling-stopped keys: []` after `waitFor(compile.mock.results.length === 2)`. That length is already 2 when the ask is made, before the llm result is handled.
  - So the unstop message depends on the mock's continuation having already called `stopped()`. If it had not, the mock's expect would throw. That would make the test fail, not pass falsely.
  - Severity: Nit.

## New breakage

- None Critical or Important.
- Nit: the test-ordering reliance above (worldHost.test.ts, the `waitFor(results.length 2)` step). A `waitFor` on the mock having called `stopped()` would remove it.
- Nit: when a stopped pass is taken back with a stale `r.changed`, the recompile uses `...only` from the original pass. This is unchanged from the existing generation-changed path and not a regression.

**Overall verdict: Approved. Minors A and B are both addressed, with no new Critical or Important breakage.**
