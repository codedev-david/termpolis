# Task 15 report

Commit 385af9ab, pushed to main. Tree clean.

## Done
- testStatus: 'ci' source, ciRuns dep; readTestResults merges file, transcript, CI runs.
- worldRuns.ts (new): transcriptRuns (async tail reads of the 20 newest watcher transcripts, gated on getLearnFromConversations) and ciRuns (gh through execCaptureOffThread, 5 s timeout, 10 min cache per root, success/failure only). Host/client gained a `runs` reverse RPC.
- P1: CI is opt-in. Settings > Lumopolis toggle "Read CI results with GitHub CLI" (worldCiResults, default off). ciAllowed() is checked first; tests assert no spawn when off and cover both states.
- Detectors: port (MessageChannel/postMessage) and spawn (exec/execSync/fork anchored to child_process imports). STAGE_CACHE_VERSION bumped to 2.
- manifestServiceNames + manifest-driven runtimeNames; setRuntimeNames design op; Service names line with Edit in cards/WorldCard; stored as `runtime:` claims, filtered out of cards and the 20-claim cap (P7).
- worldAcceptance: new four-edge test (gateway, code graph, swarm via main imports; remote bridge via fork).

## Verification
World main/shared suites 42 files (981 tests), renderer world + settings 580 tests, all World files 100% coverage. tsc node+web clean, eslint 0 errors. Main-index suites (127 files) pass.

## Concerns
- Hand-edited runtime names are authoritative: they replace OTel/manifest names, and an empty list clears them.
- CI mapping only covers commits whose changed files link to tests.
- Windows EPERM flake in the preexisting worldAnnotations "keeps 20 per item" test in full-file runs; passes alone.
- mainDisconnectAgentsExit timed out once under the big parallel batch (passes alone, 6/6); load-related.
- An unanswered `runs` request waits 20 s then gives an empty result.
- Acceptance edges for gateway/code graph/swarm are import edges from the main entry (graph has no boundary edges for them); remote bridge is a fork edge.

## Fix round 1

- I1: CI results now match HEAD. `git rev-parse HEAD` and the branch go through the audited exec helper; `gh run list --branch <current>` fetches 20 runs and only one whose headSha equals HEAD and whose workflow is the test workflow counts. No match, detached HEAD or odd branch gives no CI result. The cache is keyed on HEAD (10 min). Toggle off: no gh and no git spawn at all. Tests cover an unrelated green workflow, another branch and a stale headSha.
- I2: main now sends only transcript file paths (at most the 20 newest, 20 s cache). The utility host (new `src/main/world/transcriptRuns.ts`, async `node:fs/promises`) reads at most the last 512 KB per file, parses there and yields between files. No new main-thread spawn sites; allowlist unchanged. Tail cap tested.
- I3: transcript runs are weaker evidence: `at` clamped to now, a file report wins ties and a report or local run newer than or equal to a transcript run wins, test output is accepted only when the same block carries a vitest/jest summary line, oversized lines and bad JSON are skipped. Tests for each.
- Minors: vacuous tests now assert real runs; hand-set runtime names are marked (`runtimeHandSet`, validated) and the card shows "edited by you"; saving unchanged pre-filled names stores nothing; the edit form says an empty save clears names, including detected ones; Confirm rejects `runtime:` claims; transcripts and CI are asked in parallel (`Promise.all`).
- STAGE_CACHE_VERSION not bumped: detector and grouping output are unchanged (hand-set marker is applied after the cache, in mergeAnnotations).
- Left for the final review: Codex/Gemini transcripts are not listed; manifestNames re-globs on every compile; the acceptance edges are import edges.
- Verification: tsc node and web clean, eslint 0 errors, 142 world-related files pass with 100% coverage on World files, main-index suites pass (mainDisconnectAgentsExit times out only under big parallel load, passes alone).
