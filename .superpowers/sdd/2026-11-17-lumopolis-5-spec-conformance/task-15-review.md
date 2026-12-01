# Task 15 review (385af9ab)

## Spec Compliance
- Spec compliant against the brief and the rulings (P1, P7, transcriptRuns, cache version, allowlist). Quality problems are below.
- Cannot verify from the diff: Termpolis's own `endpointActivityGuard` CI gate for the new `'gh'` spawn. `gh` is only run through `execCaptureOffThread`, and the allowlist file is untouched. The CI gate should be confirmed.

### Ruling checks
- P1: `ciRuns` awaits `ciAllowed()` before anything else (worldRuns.ts, `ciRuns`).
  - `ciAllowed` in index.ts does `await worldSettings.ready()` and then reads `worldCiResults === true`, so a pre-ready read cannot see a stale default-off or stale-on value.
  - The default is off. Parsing the stored file needs a literal `true`, and the IPC patch accepts booleans only.
  - A cached CI result is not served when the toggle is off, because consent is checked before the cache.
  - The only other reference to `ciRuns` is the wiring in index.ts. No other path spawns `gh`.
  - Test "never starts gh unless the setting is on" asserts `exec` was not called. The settings UI tests cover both states.
  - `git diff-tree` runs only after `gh` succeeds, and it goes through the same off-thread helper.
- P7:
  - `runtime:` claims are filtered from cards, and `capClaims` exempts one runtime claim from the 20-claim cap.
  - `mergeAnnotations` is applied through `withAnnotations`, so design worlds get it too.
  - The `exec(` pattern is anchored to child_process imports and aliases.
  - `STAGE_CACHE_VERSION` is 2.
- transcriptRuns reads only the files the Claude watcher lists, capped at 20, with async reads. No `*Sync` and no allowlist change.
- I ran worldAcceptance and worldRuns tests: 22 pass.

## Strengths
- Consent is the first statement in `ciRuns`.
- `cleanRuns` in worldHost forces `source` to the requested source and caps the count at 5000. Main's answer cannot claim another source.
- Cloned repositories get no transcript or CI runs.
- The tail read is bounded at 8 MB. The parser is line-tolerant of a cut or malformed line, and it scans only `tool_result` and output keys, never assistant text or `tool_use`.
- The detector is anchored (child_process import, renames and namespace aliases, lookbehinds so `db.exec(` and regex `exec(` are ignored). The runtime-names text is rebuilt from checked names so the 400-character cut never splits a name.

## Issues

### Critical
None.

### Important

1. **CI run is not tied to the code being judged** (worldRuns.ts `lookUp`, the `--limit 1` call).
   - The newest run of any workflow on any branch is used. A green Release, deploy or lint workflow on a feature branch marks every test linked to that commit's changed files as passed.
   - Nothing compares `headSha` to the local HEAD.
   - `at` is the run's `createdAt`, so an old green run can outrank a local report written before it. It also stays "verified" for code changed since.
   - This is a false "verified", which the spec forbids ("only existing results").
   - The brief fixed the `gh` arguments, so this is a brief-mandated defect.
   - Fix:
     - Read `git rev-parse HEAD` and use the run only when `headSha` equals it (or is an ancestor with no later changes to those files).
     - Add `--branch` for the current branch, and a workflow filter or a check that the workflow is the test one.

2. **Long CPU work on the main thread** (worldRuns.ts `transcriptRuns`, index.ts wiring).
   - `parseTranscriptTestRuns` runs in main. It is a full `JSON.parse` per line plus a `walk` over up to 20 files of 8 MB, which is up to 160 MB per refresh.
   - Refreshes come every 20 s during watcher recompiles. The reads are async, but the parse is one synchronous block per file.
   - This breaks the spec constraint "nothing heavy on main" and the stated goal of no long work.
   - Fix, either of:
     - Send the tails to the utility host and parse there.
     - Cut the tail to about 512 KB per file and yield (`setImmediate`) between files.

3. **Untrusted transcript content can inject test results** (testStatus.ts parser, now wired; worldRuns.ts).
   - A `tool_result` is any command output, including `cat` of a file, a web fetch or an echo. A line such as `PASS src/x.test.ts` is accepted.
   - A line's own `timestamp` is trusted. A future timestamp beats every real run in `latestRuns`, which is newest wins.
   - Nothing caps `at` at now, and nothing marks transcript runs as weaker evidence than a report.
   - Fix:
     - Clamp `at` to now.
     - Prefer a file report on a tie or on a later local run.
     - Consider requiring the output block to also carry a vitest summary line.
   - The parser is pre-existing. Wiring it into a "verified" claim makes this reachable.

### Minor

- worldRuns.test.ts, "returns the runs a transcript holds": `runs.every(...)` is vacuous on an empty array. Assert `runs.length > 0` and the expected file and `passed` value. The "20 newest" test also asserts `[]`, so it never shows that a run is read. There is no hostile-transcript test (oversized line, bad JSON, future timestamp).
- Hand-edited names replace detected ones (concern 1): the spec says "filled from code ... and editable by hand", so replacement is defensible.
  - The Edit field is pre-filled with the merged names. Saving unchanged therefore freezes today's detected names for good.
  - The card does not show that the names are hand-set, and an empty save silently clears detected names.
  - Mark hand-edited names ("edited by you") or store only the difference.
- `setRuntimeNames` from a designer is overridden forever by any older runtime annotation on load and save. That is an edge case.
- Acceptance edges (concern 6): three of the four edges are `main` entry import edges. `index.ts` imports nearly every module, so these edges are close to guaranteed and prove little about "connections between them" (spec 5.3).
  - Only the remote bridge edge is a real boundary (fork).
  - It is honestly disclosed in the report. Add boundary-based edges (IPC, or gateway to MCP server) when detectors allow.
- Worst-case wait (concern 5): `readTestResults` asks transcripts and then CI one after the other. If main never answers, the 20 s waits add up to 40 s and block the `status` stage. This is acceptable for a hung main, because answers are normally immediate and the toggle-off path is instant. A parallel `Promise.all`, or 5 s, would be safer.
- A root `package.json` name goes to a single building, the biggest. That names one arbitrary part after the whole repo. `manifestNames` re-globs and re-reads up to 300 manifests on every compile, with no stage cache.
- Only the Claude watcher's files are listed. The parser handles Codex and Gemini output keys, but those transcripts are never read. "The watchers" in the brief implies all.
- An inferred claim whose text starts with `runtime:` could be turned into names by the Confirm button. Reject `runtime:` in the confirm path.
- Concern 2 (CI maps only to commits whose changed files link to tests): honest, but see Important 1. Concern 3 (EPERM flake): this is preexisting. Concern 4 (mainDisconnectAgentsExit timeout): load-related, not this change.

## Assessment

**Task quality:** Needs fixes

**Reasoning:** The security ruling P1 is implemented and tested well. Important 1 (CI mapped to an arbitrary run), Important 2 (main-thread transcript parsing) and Important 3 (hostile transcript content and timestamps) should be fixed before this feeds "verified" status.
