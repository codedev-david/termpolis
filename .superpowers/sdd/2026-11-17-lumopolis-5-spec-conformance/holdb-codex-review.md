# HOLD-B Codex review (david-linux, job d07a14d72cfc13ab-072111822347) of f0ad15ac
Verdict: land after fixes.
- MAJOR src/main/world/annotations.ts:543 — rename of a part that inherited an old id exposes predecessor's hidden notes: A foo->foo--a, B note under reused foo, B foo->foo--b; B's new id shows both notes. copyRenamed copies raw claims incl. those hidden by .moved.
- minor src/main/codeWatch.ts:233 — failed discovery exhausts the idle re-sweep budget despite 9cc95c2a claim; real reindex resolves with previous graph after discovery fails, counted as idle sweep (3 re-sweeps for 4 new repos with unavailable root). Test only covers rejected promise.
- minor src/main/terminalOutputBuffer.ts:104 — zsh first ready marker split over two PTY chunks + idle shell -> missed; IPC answers false after 10 s; sidebar caches false forever even if a later prompt reports ready.
- minor tests/electron/limitLook.test.ts:462 — partial-echo test misses near-complete launch lines (mutant accepting echo missing final char survives 40 tests).
- minor tests/electron/worldGitHttps.test.ts:159 — removed 10 s assertion drops slow-auth-failure coverage (11 s AUTH_MESSAGE passes new assertion).
Vitest: 26 changed files 1440 pass, 3 fail (EPERM env), 18 skip.

## Round 2 (Codex, job d07a14d72cfc13ab-e89063981b4d, 989f66af) — HOLD
- MAJOR accountSwitch.ts:354 — launch echo lost + first Antigravity repaint arrives through `> ` before its footer + no OS liveness result -> switch sends Ctrl-E, Ctrl-U, Enter into the agent. Probe /tmp/hb2/tests/probe/first-prompt.test.ts.
- MINOR accountSwitch.ts:354 — shell prompt painting a ruler above ❯ AND a status row below, then restoring the cursor, still reads as a live agent. Same probe.
- MINOR world/annotations.ts:434 — move foo->foo--a under alias A, independently add identical note to foo under alias B; adopting both aliases hides B's visible note. Probe annotation-alias.test.ts. (Round-1 reused-id rename passes.)
- MINOR LumopolisSidebarEntry.tsx:67 — sole ready event lands after main computes false but before the IPC reply reaches the sidebar -> ignored, false cached. Probes ready-sidebar.test.tsx, ready-and-echo.test.ts.
- MINOR worldGitHttps.test.ts:159 — deadline wins at 60 s as claimed, but auth stderr at 11 s still yields AUTH_MESSAGE and passes the revised test; the removed bound covered slow failures finishing before the deadline. Probe auth-deadline.test.ts.
- Fixed: failed discovery keeps idle budget; one-char-short echo rejected; allowlist additions are user-action/startup paths.
- Vitest changed files 574 pass, 4 fail (EPERM spawnSync env), 13 skip.

## Round 3 (Codex, job d07a14d72cfc13ab-b8f46d44a2e0, 3d4550ec) — HOLD
- MAJOR accountSwitch.ts:357: no OS liveness result + Claude's closing rule arrives 1.1 s after its partial first frame -> the switch sends line-clear + Enter at 1 s. It also types if the second look sees a new repaint that holds only "Loading workspace…" (output changed). Probe /tmp/hb3/tests/probe/second-look.test.ts:31.
- MAJOR accountSwitch.ts:971 (predates R3): Codex prints "No saved session found with ID" and stays alive with no shell prompt; the fallback treats silence as enough and sends Esc+Enter into Codex. Probe codex-fallback.test.ts:5.
- MINOR limitLook.ts:120: a delayed footer latches the live agent as ended, and it stays ended after the full frame. Probe second-look.test.ts:61.
- MINOR accountSwitch.ts:458: a second look on a cleared frame -> unknown-exit before the repaint; a clock tick between looks makes a ruled shell read as live. Probe :36.
- MINOR worldGitHttps.test.ts:159: still accepts a delayed auth failure up to the clone deadline (11 s and 60 s both pass).
- Annotation + sidebar probes pass; the held-key record is correct across success/failure/retry.
- Vitest 608 pass / 14 fail (5 also fail on the R2 baseline, 2 obsolete probes) / 12 skip.
