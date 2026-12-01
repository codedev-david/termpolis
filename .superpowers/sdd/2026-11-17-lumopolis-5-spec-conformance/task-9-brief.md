### Task 9: Bookmarks and the 2D map (#89, #92)

**Files:**
- Create: `src/renderer/src/world/engine/bookmarks.ts`
- Modify: `src/renderer/src/world/engine/createWorldViewer.ts` (`cameraState`, `setCamera`) and `threeRenderer.ts` (`getCamera`, `flyTo`)
- Modify: `src/renderer/src/world/engine/fallback2d.ts` (SVG map plus a list for screen readers)
- Modify: `src/renderer/src/components/World/WorldToolbar.tsx` (Bookmarks menu, "2D map" switch) and `WorldView.tsx:87,435`
- Test: `tests/renderer/world/bookmarks.test.ts`, `tests/renderer/world/themesFallback.test.ts`, `tests/renderer/world/WorldView.test.tsx`, `tests/renderer/world/createWorldViewer.test.ts`, `e2e/world-view.spec.ts`

**Interfaces:**
- Produces:
  - `CameraState = { pos: [number, number, number]; target: [number, number, number] }`.
  - `WorldViewer.cameraState(): CameraState | null` (null in 2D) and `WorldViewer.setCamera(s: CameraState, instant: boolean): Promise<void>`.
  - `bookmarks.ts`:
    - `MAX_BOOKMARKS = 20`;
    - `Bookmark = { name: string; camera: CameraState; selection: string[] }`;
    - `loadBookmarks(projectKey: string): Bookmark[]` drops malformed entries and never throws;
    - `saveBookmark(projectKey: string, b: Bookmark): Bookmark[]` keeps the newest 20 and replaces an entry with the same name;
    - `removeBookmark(projectKey: string, name: string): Bookmark[]`;
    - localStorage key `termpolis.world.bookmarks.<projectKey>`.
  - `renderFallback(doc: WorldDoc, title: string): string`, which returns `<section class="world-fallback"><h2>title</h2><svg role="img" aria-label="Map of title">…</svg><ul class="world-fallback-list">…</ul></section>`:
    - districts are hexagon `<polygon data-kind="district">` shapes at the `layout.positions` x/z;
    - buildings are `<rect data-kind="building">` and edges are `<line data-kind="edge">`;
    - the list keeps today's items, with `tabindex="0"`.
  - Toolbar props add `bookmarks: Bookmark[]`, `onSaveBookmark(name: string)`, `onBookmark(b: Bookmark)`, `onRemoveBookmark(name: string)`, `map2d: boolean` and `onMap2d(on: boolean)`. The 2D choice is kept in `termpolis.world.map2d`.

- [ ] **Step 1: Write the failing tests**

```ts
test('saveBookmark keeps 20, newest first, and replaces a same-named entry', ...)
test('loadBookmarks ignores corrupt JSON, a non-array and entries with bad numbers', ...)
test('renderFallback draws a hexagon per district, a rect per building and a line per edge, and escapes names', () => {
  const html = renderFallback(doc, 'termpolis'); expect(html).toContain('<h2>termpolis</h2>'); expect(html).not.toContain(doc.projectKey)
  expect((html.match(/data-kind="district"/g) || []).length).toBe(doc.districts.length * 2) // polygon + list item
})
test('the 2D map switch shows the fallback with WebGL present, and is remembered', ...)
test('choosing a bookmark calls setCamera(camera, false) and restores its selection; an id no longer in the world is skipped', ...)
test('the 2D heading shows the project display name, not the hashed key', ...)
```

Add e2e test `9. a saved view comes back after moving away, and the 2D map switch draws an svg map` to `world-view.spec.ts`. It saves "Home view", clicks a building (the camera moves), chooses "Home view", and expects `cameraState()` within 0.5 units of the saved one. It then switches on the 2D map, expects an `svg[role=img]` with at least one `rect[data-kind="building"]`, clicks it, and expects the card to open.

- [ ] **Step 2: Run them and see them fail.** Run `V` on the four unit files. Expected: FAIL.
- [ ] **Step 3: Implement it.** Expose `cameraState` on the e2e probe (`WorldProbe`). Clicks on the SVG use the same `data-kind` and `data-id` wiring as the list.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV`, `TSC`, then `E2E e2e/world-view.spec.ts`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** with the message `lumopolis: bookmarks, and a 2D map you can switch on for accessibility`

---

