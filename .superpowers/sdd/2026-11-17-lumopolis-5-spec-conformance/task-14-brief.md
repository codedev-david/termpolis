### Task 14: No stalls on main, and an incremental compile (#13, #17, #50, #67)

**Files:**
- Modify: `src/main/world/worldSettings.ts` (async fs; `ready()`)
- Modify: `src/main/index.ts:2675-2688` (the first index moves out of main), `:2614` (await `worldSettings.ready()` at startup, without blocking)
- Modify: `src/main/world/worldHost.ts` and `worldClient.ts` (op `snapshotFromFiles`)
- Modify: `src/main/world/compile.ts:337-355,456-500` (per-file stage cache; regroup only on structural change; `createRecompileScheduler` passes changed files)
- Modify: `src/main/world/worldStore.ts` (stores the stage cache next to the world)
- Test: `tests/electron/worldSettings.test.ts`, `tests/electron/worldHost.test.ts`, `tests/electron/worldClient.test.ts`, `tests/electron/worldCompile.test.ts`, `tests/electron/worldStore.test.ts`, plus the main-thread guards `tests/electron/mainThreadScan.test.ts` and `tests/electron/mainThreadHotPaths.test.ts` (allowlist `scripts/main-thread-allowlist.json` is never widened)

**Interfaces:**
- Produces:
  - `WorldSettingsStore`:
    - `get()` stays synchronous and reads the cached value;
    - `ready(): Promise<void>` loads the file once with `fs/promises`;
    - `set()` updates the cache at once and queues one async atomic write, writing only the last of several quick sets.
    - The file no longer imports `existsSync`, `readFileSync` or `mkdirSync`.
  - Host op `snapshotFromFiles(root: string): Promise<GraphSnapshot>`, which runs `discoverRepoFiles` and the code-graph extractor inside the world utility process. Main's `snapshot` hook calls it when `graphSnapshot(...)` is empty, instead of calling `buildCodeGraph` on main. Main then starts its own index through the existing `code-graph:build` path, without waiting for it.
  - `StageCache = { files: Record<string, { hash: string; boundaries: Boundary[]; imports: string[] }>; structureHash: string; grouping?: Grouping }`.
  - `compileWorld(input & { changed?: string[]; cache?: StageCache }, deps): Promise<{ doc: WorldDoc; cache: StageCache }>`. Only changed files are re-read and re-detected. Grouping re-runs only when `structureHash` (a hash of sorted file paths plus import edges) changes; otherwise the cached grouping is reused, and status and labelling run for the affected buildings only.
- Ruling: `graphSnapshot` reads main's in-memory graph maps with `structureOnly` and touches neither the disk nor SQLite. It stays on main. Step 1 includes a test that pins this.

- [ ] **Step 1: Write the failing tests**

```ts
test('worldSettings uses no sync fs: get() returns defaults before ready(); ready() loads; three quick sets write once', ...)
test('the worldSettings module imports none of existsSync, readFileSync, mkdirSync', () => expect(readSrc('src/main/world/worldSettings.ts')).not.toMatch(/Sync\b/))
test('snapshotFromFiles in the host returns files and imports for a fixture folder', ...)
test('an unindexed root compiles from the host snapshot; main buildCodeGraph is not awaited', ...)
test('compile with changed=[a.ts] re-reads only a.ts (readFile spy) and reuses the grouping when imports are unchanged', ...)
test('compile with a new import edge regroups', ...)
test('a world from before the cache (no stage cache stored) compiles in full and stores one', ...)
test('graphSnapshot stays a pure in-memory read (no fs or sqlite import in its call path)', ...)
```

- [ ] **Step 2: Run them and see them fail.** Run `V` on the five files. Expected: FAIL.
- [ ] **Step 3: Implement it.** The stage cache is stored as `<world file>.stages.json` through the store's async atomic write. A cache of the wrong shape is ignored.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV`, `TSC`, and `V tests/electron/mainThreadScan.test.ts tests/electron/mainThreadHotPaths.test.ts`. Expected: PASS, the World files at 100%, and both guards green with no allowlist change.
- [ ] **Step 5: Commit** with the message `lumopolis: no sync fs or code-graph build on main; compile re-reads only what changed`

---

