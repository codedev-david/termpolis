### Task 15: Compiler sources: test results, detectors, runtimeNames, acceptance (#64, #53, #54, #128, #68)

**Files:**
- Modify: `src/main/world/testStatus.ts:16-28,265-311` (`transcriptRuns` wired, `ciRuns`)
- Modify: `src/main/index.ts` (passes `transcriptRuns` from the transcript watchers' file list and `ciRuns` through `gh`)
- Modify: `src/main/world/detectors/processes.ts:8-20` and `src/main/world/detectors/common.ts` (MessagePort reuses the existing `BoundaryKind` `'port'`)
- Modify: `src/main/world/compile.ts:76-107,412-419` (manifests feed `runtimeNames`)
- Modify: `src/shared/world/designPatch.ts` (op `setRuntimeNames`) and `src/renderer/src/world/engine/cards.ts` with `WorldCard.tsx` (a "Service names" line with an Edit button)
- Modify: `tests/electron/worldAcceptance.test.ts:170-233`
- Test: `tests/electron/worldTestStatus.test.ts`, `tests/electron/worldDetectors.test.ts`, `tests/electron/worldCompile.test.ts`, `tests/shared/worldDesignPatch.test.ts`, `tests/renderer/world/WorldParts.test.tsx`, `tests/electron/worldAcceptance.test.ts`

**Interfaces:**
- Produces:
  - `TestResultDeps.ciRuns?: () => Promise<TestRun[]>`, and `TestRun.source` adds `'ci'`.
    - Main implements it with `gh run list --limit 1 --json conclusion,headSha,createdAt,databaseId` through `execCaptureOffThread`, with a 5 s timeout, only when `gh` is on PATH. Results are kept 10 minutes per root.
    - A CI conclusion becomes one run per test file linked to the commit's changed files. Ruling: only `success` or `failure` count, and `gh` errors give `[]`.
  - `readTestResults` merges file, transcript and CI runs.
  - Detector additions:
    - `new MessageChannel()` and `.postMessage(` on a port variable give `kind: 'port'`, keyed by the variable name;
    - `exec(`, `execSync(` and `child_process.fork(` / `fork(` from `child_process` give `kind: 'spawn'`, keyed by the first literal argument.
  - `manifestServiceNames(file: string, text: string): string[]` reads `docker-compose*.yml` service keys, Kubernetes `metadata.name` under `kind: Deployment|Service`, and the `name` field of `package.json`.
  - Design op `{ op: 'setRuntimeNames', id: string, names: string[] }` (at most 10 names, each matching `/^[\w.-]{1,64}$/`). For a project world, the card's Edit button stores the names through `world:annotate` as a claim with the prefix `runtime:`. Compile reads that claim back into `runtimeNames`.

- [ ] **Step 1: Write the failing tests**

```ts
test('transcript test runs reach readTestResults and can turn a building verified', ...)
test('ciRuns success marks linked tests passed; gh missing or failing gives []', ...)
test('detectProcesses finds MessageChannel ports, exec, execSync and child_process.fork', ...)
test('manifestServiceNames reads compose services, k8s Deployment names and package.json name', ...)
test('runtimeNames merges OpenTelemetry names, manifest names and hand-edited names', ...)
test('setRuntimeNames rejects bad names and keeps at most 10', ...)
test('the card Edit button saves service names', ...)
test('acceptance: Termpolis recovers the gateway, code graph, swarm and remote bridge connections as well', ...) // add the four edge assertions next to the existing three
```

- [ ] **Step 2: Run them and see them fail.** Run `V` on the six files. Expected: FAIL.
- [ ] **Step 3: Implement it.** `transcriptRuns` reads only the transcript files the watchers already list, through async reads, capped at the 20 newest files.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV` and `TSC`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** with the message `lumopolis: test results from transcripts and CI, more detectors, editable runtime names, fuller acceptance`

---

