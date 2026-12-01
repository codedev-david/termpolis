# WP-SHELL review (F-R10), commit 917a86a2 on t19/shell

## Spec compliance
- ✅ Failure stays in the pane: WorldPaneBoundary (WorldPaneBoundary.tsx:28-61) wraps Suspense and the lazy View. A rejected lazy and a render throw both reach getDerivedStateFromError. The app boundary is not reached.
- ✅ Heading "Lumopolis couldn't open", body text and the "Try again" / "Close" buttons match the proposed strings (wording pending David's sign-off).
- ✅ Focus moves to the heading (callback ref, tabIndex -1).
- ✅ Terminals and the rest of the app stay mounted. The boundary is a sibling in App's row, and the test asserts a sibling button still works.
- ✅ Try again: a fresh lazy() is created, so React's cached rejection is bypassed (React semantics only, see Minor 1).
- ✅ Close is shown in the loading fallback (worldPane.tsx:253-257) and in the error state.
- ✅ Raw error text is never rendered. The error is not stored in state, and the test asserts the message is absent.
- Tests: the 3 target files pass here (the Boundary and Legend files, 16 tests, re-run). Gap: no AppWorld/App-level test of the boundary.

## Findings

### Critical
None.

### Important
1. WorldPaneBoundary.tsx:20-23 and :28. The boundary stays in the failed state when `request` or `root` changes.
   - Trigger: the pane is in the error state, then the user opens another world (worldPane.open with a new request) or switches the active terminal.
   - Effect: the pane keeps showing "couldn't open" and the new request is ignored until Try again is clicked. The user may think the new open was swallowed.
   - Fix: add componentDidUpdate(prev) { if (this.state.failed && (prev.request !== this.props.request || prev.root !== this.props.root)) this.retry() }. Add a test for it.

### Minor
1. WorldPaneBoundary.tsx:25. A fresh `lazy()` re-calls `import()`, but the browser's module map caches a failed fetch or a failed module evaluation for the same URL. A retry of a truly failed chunk in Electron (file:// or app://) will most likely reject again. Try again therefore reliably helps only for render or transient errors. Codex already flags this as unverified. Mitigation: the second-failure state still shows Close, which is acceptable. Optionally add a "Reload app" hint or verify manually in a packaged build with a deleted chunk.
2. WorldPaneBoundary.tsx:41-44. role="alert" on the container plus programmatic focus on the heading can announce the text twice in some screen readers. Consider keeping role="alert" and dropping tabIndex focus announcement, or moving the alert off the container and using aria-live on the body only. After Try again the focused heading is unmounted and focus falls to the body. Optionally focus the opening Close button or the pane. There is no focus trap, which is correct.
3. WorldPaneBoundary.tsx:20. `lazy(this.props.load)` is captured once. If `load` changes identity later the new loader is only used by retry. The only caller passes a module constant, so there is no issue today. A StrictMode double construct is harmless. Props changes do not remount the view: the View component is stable and world state is preserved.
4. tests/renderer/world/WorldLegend.test.tsx:139. The test renders `<WorldPaneOpening width={500} />` without the now-required `overlay` and `onClose`. tests/ is not typechecked, so it passes, but it is stale. Pass `overlay={null} onClose={() => {}}`.
5. Coverage and tests: add tests for (a) the Close click inside the opening state under overlay is covered, but not (b) a request or root change in the error state (Important 1), nor (c) an App-level test that terminals remain while the pane fails.
6. Async or event-handler errors inside WorldView are not caught by a boundary, but this is not implied by the requirement. WorldView already catches its async paths (e.g. the compile .catch at WorldView.tsx:359-363 turns them into an in-pane error). Effect and layout-effect throws are caught by the boundary.

### Checked, no issue
- Overlay mode: both the opening frame and the error frame use worldPaneStyle(WORLD_OPENING_BACKGROUND, width, overlay), so the overlay, the width and the divider placement (still rendered by App outside the boundary) are unchanged.
- `data-testid="world-view-opening"` is kept. e2e only checks visibility (world-platform.spec.ts:152, helpers/world.ts:26, world-visual.spec.ts:220). The Close button is inside the frame, so position or size probes are unaffected.
- WorldPaneOpening has a single production caller (WorldPaneBoundary), plus the stale test above.
- Tailwind: `text-[#9ca3af]` style arbitrary values are used in about 1,900 places, and index.css @source scans all of src/**/*.{ts,tsx}, so the classes are generated. `m-auto` works because the frame is display:flex, flex-direction column.
- ES2020: no .at, findLast or replaceAll in the diff.

## Verdict
Changes required (0 Critical, 1 Important, 6 Minor). Fixing Important 1 with a test is enough; the Minors are optional.
