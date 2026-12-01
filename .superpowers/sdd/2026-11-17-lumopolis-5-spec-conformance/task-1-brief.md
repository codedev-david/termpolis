### Task 1: Lumopolis is a pane beside the terminals (#2)

**Files:**
- Modify: `src/renderer/src/components/World/worldPane.tsx` (the whole `worldPaneStyle`)
- Modify: `src/renderer/src/components/World/WorldView.tsx` (the modal `role="dialog"` and `useFocusTrap`)
- Modify: `src/renderer/src/App.tsx:1231-1239` (moves into the flex row after `<main>`, as a sibling, the same way `ChangesPanel` sits)
- Create: `src/renderer/src/components/World/WorldPaneDivider.tsx`
- Test: `tests/renderer/world/worldPane.test.ts`, `tests/renderer/world/AppWorld.test.tsx`, `tests/renderer/world/WorldView.test.tsx`, `e2e/world-view.spec.ts`

**Interfaces:**
- Produces:
  - `WORLD_PANE_MIN_PX = 360`, `TERMINAL_MIN_PX = 320`, `WORLD_PANE_DEFAULT_FRACTION = 0.5`
  - `clampWorldPaneWidth(px: number, rowWidth: number): number`
  - `loadWorldPaneWidth(): number | null` and `saveWorldPaneWidth(px: number): void`, stored in localStorage under `termpolis.world.paneWidth`, with every access wrapped in try/catch
  - `worldPaneStyle(background: string, width: number): React.CSSProperties`, which returns `{ position: 'relative', flex: '0 0 auto', width, minWidth: WORLD_PANE_MIN_PX, background }`, with no `fixed` and no `zIndex`
  - `WorldPaneDivider({ onDrag(dx: number): void })`, a 4 px `role="separator"` `aria-orientation="vertical"` handle. ArrowLeft and ArrowRight move it 24 px.

- [ ] **Step 1: Write the failing tests**

```ts
// worldPane.test.ts
test('clampWorldPaneWidth keeps the terminals at TERMINAL_MIN_PX', () => {
  expect(clampWorldPaneWidth(900, 1000)).toBe(680)
  expect(clampWorldPaneWidth(100, 1000)).toBe(360)
  expect(clampWorldPaneWidth(500, 600)).toBe(360) // the pane minimum wins when both cannot fit
})
test('worldPaneStyle is a flex sibling, never an overlay', () => {
  const s = worldPaneStyle('#03050a', 500)
  expect(s.position).toBe('relative'); expect(s.zIndex).toBeUndefined(); expect(s.width).toBe(500)
})
test('a corrupt or throwing localStorage gives null and never throws', ...)
// AppWorld.test.tsx
test('opening Lumopolis keeps the terminal area rendered beside the pane', () => {
  // render App, dispatch termpolis:openWorld
  expect(screen.getByTestId('world-view').parentElement).toBe(screen.getByRole('main').parentElement)
  expect(screen.getByRole('main')).toBeVisible()
})
// WorldView.test.tsx
test('the pane is a region, not a modal dialog', () => {
  expect(screen.getByRole('region', { name: 'Lumopolis' })).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).toBeNull()
})
test('Esc closes the card only while focus is inside the pane; Esc in a terminal is left alone', ...)
test('dragging the divider by -100 px widens the pane by 100 px and saves it', ...)
```

Add e2e test `7. the terminal stays visible and takes typing while Lumopolis is open` to `world-view.spec.ts`:
- Open the pane.
- Click the terminal. Type `echo beside`.
- Expect `beside` in the terminal output.
- Expect the bounding boxes of `[data-testid="world-view"]` and the terminal not to overlap.

- [ ] **Step 2: Run them and see them fail**

Run `V tests/renderer/world/worldPane.test.ts tests/renderer/world/AppWorld.test.tsx tests/renderer/world/WorldView.test.tsx`. Expected: FAIL (`clampWorldPaneWidth` is not exported, and the dialog role is still there).

- [ ] **Step 3: Implement it**
  - `App.tsx` renders `{showWorld && <><WorldPaneDivider/><Suspense …><WorldView …/></Suspense></>}` after `</main>`, inside the same flex row.
  - Width is `clampWorldPaneWidth(saved ?? row * WORLD_PANE_DEFAULT_FRACTION, row)`. It is clamped again on `resize`.
  - `WorldView` keeps its Esc handling, but scoped to `onKeyDown` on the pane root.
  - The first paint (`WorldPaneOpening`) uses the same style.

- [ ] **Step 4: Run the tests and see them pass**

Run `COV` on the three files, then `TSC`, then `E2E e2e/world-view.spec.ts`. Expected: all PASS, and the World files are at 100%.

- [ ] **Step 5: Commit** with the message `lumopolis: a pane beside the terminals, resizable, not an overlay`

---

