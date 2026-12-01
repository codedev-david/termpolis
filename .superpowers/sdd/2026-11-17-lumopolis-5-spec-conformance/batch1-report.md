# Batch 1 landing report (2026-11-24)

Verdict: READY TO LAND (no failure is caused by the batch; see Failures).
Head: 0abe6cabe015b2506be961302d5e5b03883552c2 on origin/main cfb86bc1 (as expected). Hidden ref: refs/batch/b1 (delete after landing).

## Commits (7, all cherry-picked clean)
- e32b3447 voice cancel()   - 1121cf85 voice notice for 5-minute cap   (WP-VOICE; the range holds these 2 commits)
- b00b2056 primer cache test   - 62233097 Linux case-folders test   - 0a623716 primer test, doubled separator   (CI-triage)
- c7b8639f git-dot e2e counts terminals   - 0abe6cab world-responsive unlit-map diagnostics   (CI-triage)
Note: 5 CI commits + 2 voice commits = 7. Voice files touched: useVoiceInput, voiceEngines, groqTranscription, TerminalPane (3 lines), DesignStart (1 line: mic.notice paragraph).

## Laptop
- typecheck:node, :web, :test all exit 0, 0 errors.
- vitest, voice/TerminalPane/primerCache/swarmMemoryScope/contextPrimer + voiceEngines, groqTranscription, WorldHome: Test Files 8 passed (8); Tests 670 passed | 2 skipped (672). (DesignStart has no test file of its own.)

## Linux (david-linux, node22)
- Job A: detached to 0abe6cab, no npm ci needed (lock matches), npm run build exit 0.
- Unit, 6 shards, all of the suite: shards 2-6 exit 0 (5858/5057/4644/4814/5477 passed). Shard 1 had 1 failure, see below; rerun of that file 47/47.
- e2e (PATH without ~/.local/bin, so the real claude cannot shadow the mock agents; xvfb-run, 1 worker):
  - git-dot + git-dot-tilde: pass (tilde test skipped by design). voice-capture, voice-noise-gate, terminal-focus, world-ask, world-view: 24/24 pass.
  - world-platform: 8 pass, 1 fail (test 9), same as baseline (below).
  - world-responsive: test 1 pass, test 2 fail, same as baseline.

## Failures and classes
1. gitCommand.test.ts "outside any repository..." expected /tmp to be null. Environment: an empty stray /tmp/.git dir on the box made /tmp a repo top-level. Removed it; file passes 47/47.
2. world-platform tests 1-10 (first runs): beforeAll timeout, on baseline cfb86bc1 too. Environment: Playwright ffmpeg missing (video recording on; log "Executable doesn't exist ... ffmpeg-1011"); `playwright install ffmpeg` refuses ubuntu26.04. Proved: installed with PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64; tests 1-8 then pass on batch and baseline.
3. world-platform test 9 "Design something new": click blocked by a fixed inset-0 modal overlay from the sidebar (aside) on Linux. PRE-EXISTING: identical failure on baseline cfb86bc1 with ffmpeg present (8 pass, test 9 fail, test 10 not run). The batch's only DesignStart change is a conditional notice paragraph. Which sidebar dialog is open was not identified; class: pre-existing, product-or-test unknown.
4. world-responsive test 2 "a loaded world ... fit at every size": "Target page, context or browser has been closed" (batch: after the 5 min test timeout; baseline: after 1.6 min). PRE-EXISTING: fails the same way on baseline. The batch edit to this spec only adds failure-message diagnostics. Cause (app/page closing during the long SwiftShader WebGL run on this Linux box) not isolated; class: environment-suspected, unproven.

## Caveats
- Tests 3-4 of world-responsive and world-platform test 10 never ran on either side (serial skip), so the batch is not proven against them.
- Known terminalManager PATH failure did not appear.
- Not pushed to main.
