# Lumopolis Plan 5: final-review fix wave, scoped re-review

Fix base 86fc1fa3, head 3bda338d (68de3dd3, 69d690a0, aaa4fc0f, 3bda338d). Read the whole diff in passes. Ran one focused check: vitest with `--coverage`, limited to the touched source files, over tests/electron/world*, tests/renderer/world, tests/shared/world*, binPath, gitCommand, security and mainIpcGit. Result: 84 files and 1968 tests passed, 1 skipped.

### Finding Verdicts

- **C1 bare `git` spawned with cwd at a repo root (planted git.exe)**: ADDRESSED.
  - `src/main/binPath.ts:1-150`: `commandOnPath` reads PATH without spawning. It skips relative and drive-relative entries, `.` and the entry equal to cwd. It accepts only `git.exe` on Windows and checks for a regular file plus X_OK.
  - `findGit` (binPath.ts:76-92) looks at PATH, then the one `gitInstallCandidates` list (binPath.ts:68), and otherwise returns `null`. It never returns the bare name.
  - A PATH folder inside the repo is refused after resolution, with realpath on both sides: `binInside` (binPath.ts:103) and `binInsideFolder`.
  - `safeGitAsync` (gitCommand.ts:46-47) throws ENOENT on null or on a bin inside the repo. The old `resolvedGit ?? 'git'` fallback is gone.
  - Every other spawn site uses the helper:
    - worldRuns.ts:152-156 (gh and git)
    - fileSnapshot.ts:57-60
    - gitSource.ts cloneRepo (refuses a bin inside `reposDir`)
    - worldHost.ts:666
    - index.ts:2699-2701
  - No bare-`git` spawn is left in src/main. `agentIntegrationManager.ts:649` `firstOnPath('git')` only finds a path to bash.exe and spawns nothing.
  - binPath.ts, gitCommand.ts and src/main/world/* have no `*Sync(` calls. The allowlist counts are unchanged (`spawn:1`).
  - M4 reason text: see M4.
- **I1 answer paragraph breaks lost**: ADDRESSED.
  - `answerProtocol.ts:32-35,152` adds `sep` from each sentence's leading whitespace.
  - `SENTENCE_RE` (answerProtocol.ts:62) ends on a `(?=\s|$)` lookahead, so the whitespace stays at the head of the next sentence's raw text and `sep` is real.
  - WorldAnswer joins with `answerText`.
  - Tested in worldAnswerProtocol, WorldAsk, useWorldAsk and WorldViewAsk.
- **I2 bookmark restore has no cancel token**: ADDRESSED.
  - `WorldView.tsx:421-445`: `bookmarkSeqRef` is bumped by a canvas pointerdown, the wheel, Esc, a projectKey change and a new bookmark.
  - `still()` checks both the token and the selection before `setCamera`.
  - The WorldView tests cover a drag, a click, the wheel, Esc, another selection and a world switch.
  - See the WASD note under New Breakage.
- **I3 PRIVACY.md silent on Lumopolis**: ADDRESSED.
  - Network item 7 is at PRIVACY.md:229. The new `## Lumopolis` section is at PRIVACY.md:316.
  - Each claim matches the code:
    - The gh toggle label matches LumopolisSettings.tsx:169, and the AI toggle matches :118.
    - Labelling sends commit, doc-line, file and memory excerpts (labelContext.ts:133,149,163).
    - Ask runs the agent read-only in the project with the memory primer (askRunner.ts:115-120).
    - Clones go into `userData/world/repos` (gitSource.ts:305) with `core.hooksPath` set to the null device and `credential.helper=` (gitSource.ts:59-61).
    - Bookmarks are kept in localStorage (engine/bookmarks.ts).
    - Git and gh are started by full path (see C1).
  - Spec line 60 accurately records the gh exception, full path everywhere, never from inside the repo, and a cross-reference to PRIVACY.md. Its "worlds, notes and bookmarks" and PRIVACY's "maps, notes and design drafts" describe the same local stores.
- **I4 transcript/CI passes look like report passes**: ADDRESSED.
  - `testStatus.ts:309,347-370`: each test ref's excerpt names its source. The claim suffix says when no pass came from a report.
  - `cardFacts.ts:13-14` `evidenceText` shows the excerpt for test evidence. It is used by EvidenceView, cardText (world_read cards) and cards.ts `evidenceOf`.
  - `worldHost.ts:254-260` `claimsOf` now includes `claims`, so test provenance reaches world_read `evidence`.
  - No MCP tool description changed.
- **M1 dispose leaves the canvas on a throw**: ADDRESSED. threeRenderer.ts:2415-2418 removes both DOM layers right after `disposed = true`. Tested in threeRenderer.dispose.
- **M2 spec line 60 contradicts gh**: ADDRESSED. The spec now states the gh exception (see I3).
- **M3 duplicate git candidate lists**: ADDRESSED. There is one list, binPath.ts:68. `fileSnapshot.gitCandidates()` is deleted.
- **M4 allowlist reason broadened**: ADDRESSED.
  - The reason in tests/electron/main-thread-allowlist.json:307 names exactly two callers.
  - Verified: `nodeExecFile` is called only by the clone at worldHost.ts:665 and by fileSnapshot.ts:43 (captureExec).
  - The counts are unchanged.
- **M5 `inside()` compares without realpath**: ADDRESSED. worldRuns.ts:152,155 go through `binInside(…, d.realpath)`. index.ts passes `fsPromises.realpath`.
- **M6 unmarked steps order**: ACCEPT per review. Nothing to verify.
- **T6 edge label and tech uncited**: ADDRESSED.
  - label.ts:298-316 keeps `label` through `citedText` and `tech` through `citedList`. The prompt shape changed, and `LABEL_PROMPT_VERSION` is `world-label-v3` (labelPrompt.ts:6).
  - The change is justified by spec section 4, item 4 (line 140): "Every output must cite evidence ids; uncited sentences are dropped."
  - It cannot empty a label:
    - An uncited field is just not merged. label.ts:509-511 spreads `v` over the `fallbackEdge` seed, so the code-found identifiers and kind words stay (label.ts:164-175).
    - That matches the spec line 308 definition of "unlabelled".
  - Existing worlds keep their stored doc until the next compile. The cache key already hashed the prompt text (label.ts:441), so the version bump is redundant but harmless. The cost is a one-time relabel.
- **T7 pressAt stays set when the button is disabled**: ADDRESSED. WorldAsk.tsx:157 calls `endPress` from an effect on `disabled`. Tested.
- **T7 a short pointercancel leaves the mic live**: ADDRESSED. `onPointerCancel={endPress}` (WorldAsk.tsx:220). Tested.
- **T7 test titles say 12000 chars**: ADDRESSED. worldAskContext titles and assertions use `MAX_PROMPT_CHARS`.
- **T8 paragraph breaks**: ADDRESSED (same fix as I1).
- **T8 stale e2e header**: ADDRESSED. The e2e/world-ask.spec.ts header lists the evidence-chip test and when it runs.
- **T9 restore token, and a world switch mid-flight**: ADDRESSED (same fix as I2).
- **T13 evidence ref and excerpt uncapped at the boundary**: ADDRESSED.
  - worldGatewayTransport.ts:296 drops a ref over `MAX_EVIDENCE_REF` unread and counts it in `dropped`.
  - worldGatewayTransport.ts:230 cuts the excerpt to `MAX_EVIDENCE_EXCERPT`.
  - No tool description changed. Tested.
- **T15 transcript spoof label**: ADDRESSED (same fix as I4).
- **T16 `inside()` realpath**: ADDRESSED (same fix as M5).
- **T17 no wheel test at DPR above 1**: ADDRESSED. threeRenderer.input covers ratios 2, 2.5 and 3.
- **T17 dispose order**: ADDRESSED (same fix as M1).

### New Breakage in the Fix Diff

- **Coverage:** every touched World file and binPath.ts is at 100% lines, statements, functions and branches. The only gap in the run is gitCommand.ts:152, one branch (`typeof r.error.code === 'number'`). That line is in the command runner, outside the fix diff, and gitCommand.ts is not under the 100% gate, so it is not a regression.
- **Minor, WorldView.tsx:436-447 and threeRenderer.ts:1797-1800:** moving the camera with WASD/QE during a bookmark flight does not bump `bookmarkSeqRef`. The saved pose still lands over the keyboard move. Pointer, wheel and Esc are covered; the keys are not. Fix: have the renderer's key handler, or a WorldView keydown listener, call `cancelBookmark`.
- **Minor, cardFacts.ts:13-14:** `evidenceText` shows any non-empty excerpt on test-kind evidence. Annotations accept kind `test` with an agent-written excerpt (annotations.ts:31, worldGatewayTransport.ts:230), so wherever a note's evidence is shown through `evidenceText`, an agent could write "(from a test report)". The labeller cannot do this: its kinds are only file, commit and memory (label.ts:369-381). Notes are already marked inferred. Fix: show the provenance excerpt only for evidence produced by testStatus, or prefix agent-supplied excerpts.
- **Minor, binPath.ts:1:** the header says it is used "for `git` everywhere Termpolis runs it". `src/mcp-adapter/termpolis-githook.cjs:85` still runs bare `git` (see below).

### Out-of-Scope Observations

- **`termpolis-githook.cjs:85` `execFileSync('git', …, {cwd: cwd || process.cwd()})`: acceptable for this wave, not acceptable long-term.**
  - Why it can wait:
    - The hook predates Lumopolis and is outside the World code.
    - It is installed only per repo, by an explicit user action (`gitHooks:install`).
    - The user's own git runs it from inside a commit or push, not Termpolis. That git already ran from that repo.
  - Why it still needs fixing: on Windows the libuv search still tries the repo-root cwd before PATH, so a planted `git.exe` in a hostile repo with the hook installed would run. That is the same class as C1.
  - Follow-up: an inline PATH walk in plain node that skips relative entries and the cwd, then tries the install candidates, then fails closed, never the bare name. Then correct the binPath.ts header.
- `binPath.ts` resolver: a cached hit from a PATH folder inside repo A makes every git call in repo A fail closed until `forget()`. It does not fall back to an install location. This is safe; noted only as behaviour.

### Verdict

**Fix round:** All findings addressed, no new Critical or Important breakage. Three Minor items remain open, none of them blocking:
- WASD does not cancel a bookmark flight.
- An agent note can carry a test-provenance excerpt.
- The binPath header wording.
