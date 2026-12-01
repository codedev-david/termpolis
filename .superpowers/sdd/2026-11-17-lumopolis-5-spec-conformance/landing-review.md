# Landing review: 21d25c38, 41dc4164, 4a551918, 2ef3e361, e76152b4, dadc85fc

Review only, from landing.diff plus the current source. No tests, no e2e, nothing edited in tracked files.

## Verdict: Approved

Critical 0, Important 0, Minor 2.

## Per commit

- 21d25c38 (m2): root cause fixed. The try/catch turns a synchronous throw into a rejected promise, so `.finally` clears the timer and abort listener. The new test fails without the fix (the timer set before `start()` would log "ran out" at 15 s/30 s and leave timers pending) and checks `getTimerCount() === 0`. Nothing else changes: the outer promise still rejects the same way.
- 41dc4164 (m1): root cause fixed (a capped body keeps its box, so only the content children resize). The effect depends on `[html]`; the body's children come only from `dangerouslySetInnerHTML`, so they are replaced exactly when the effect re-runs, and `disconnect()` drops the old ones (no leak). The test fails without the fix (observed list and `resized(p)` do nothing). ES2020 safe (`Array.from`).
- 4a551918: fix addresses the loop (fit moved out of the observer callback, one rAF per burst). `queued` is reset before `layout()`, so a throw cannot wedge it. The exported page has no teardown in `buildPage`, so no handle needs cancelling. Both tests fail without the fix (the callback measured synchronously). One offline file and CSP untouched.
- 2ef3e361, e76152b4, dadc85fc: test-only, no assertion removed or loosened; waits are bounded.

## Findings

### Minor 1: close of the leftover card is conditional and swallows errors
`e2e/world-view.spec.ts` (new lines before `clickABuilding()`, test after bookmarks): `if (await card().isVisible().catch(() => false)) ...close.click()`.
Scenario: if `card()` ever matches two elements, `isVisible` throws a strict-mode error, `.catch` turns it into false, the close is skipped, and the later `toHaveCount(0)` fails with a misleading message rather than the real one. Test 7 leaving its card open is also now silently absorbed in every project, so a product regression that leaves a card open elsewhere is not seen here. Drop the `.catch` and call `card().count()`, or close unconditionally.

### Minor 2: only element children of the card body are watched
`src/renderer/src/components/World/WorldCard.tsx` (the new `for (const part of Array.from(body.children))` loop).
Scenario: card html whose top level contains bare text nodes (no wrapping element) that grow after a late font load changes nothing observed, so the fade is stale as before. Current card html is built from h3/p/ul wrappers, so this is latent. Observing a single wrapper, or a `document.fonts.ready` re-read, would cover it.

## Cannot verify

- That unit tests pass and Lumopolis files still hold 100% coverage after these commits (not run; the new branches look covered by the added tests).
- That the rebuilt export-page job and the Windows/Linux CI runs are green with these changes (no e2e run).
- That the provisional-world wait is long enough for a cold 50,000-file repo on CI (240 s poll bound against a stated ~30 s full world).
- Whether other specs that open this repository (outside world-visual and world-responsive) also need the complete-world wait.
- WebKit behaviour of the rAF-deferred fit (the original "ResizeObserver loop" error was seen only on Linux CI).
- Whether the e2e export-page job still gets Edge/Chrome layout coverage elsewhere (those projects are now skipped for the layout audit by design).
