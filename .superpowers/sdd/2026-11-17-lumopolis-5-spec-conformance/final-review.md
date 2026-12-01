# Lumopolis Plan 5 — final whole-branch review (6e8ef375..86fc1fa3)

Reviewer: final whole-branch pass, against the spec `docs/superpowers/specs/2026-11-15-world-view-design.md` (the binding authority), the plan, and the ledger `progress.md`.

## Verdict

**Ready to merge: With fixes.** There is 1 Critical, 4 Important and 6 Minor findings. Every deferred minor in the ledger is triaged below: 13 are fix-now (several are the Critical or Important findings themselves), and the rest are accepted with a reason. The architecture is sound. Its boundaries work: main only lists files and owns consent, the utility host parses and compiles, and the renderer only draws. The 100% coverage gate is real. But C1 is a security hole this branch introduced, and both items 1 and 2 are bugs a user will notice. Fix those before release.

## Strengths

- **The coverage gate is honest.** `vitest.config.ts` holds 100% thresholds on `src/shared/world/**`, `src/main/world/**`, `src/renderer/src/world/engine/**` and `src/renderer/src/components/World/**`. The threeRenderer exclusion is gone. The only remaining exclusion is the types-only `src/shared/world/types.ts`, and there are no istanbul/c8/v8 ignore comments in the World dirs.
- **The main thread stays clean.** There are no `*Sync(` calls in `src/main/world/*.ts`. `tests/electron/main-thread-allowlist.json` *lost* two worldSettings entries and gained none. Transcripts are listed in main and parsed in the host (`worldRuns.ts` header).
- **Consent comes before spawning in the CI path.** `worldRuns.ts:196` checks `ciAllowed()` before any lookup. `gh` is found by looking at the PATH folders and never by running anything (`commandOnPath`, `worldRuns.ts:38-64`). Relative entries, cwd and non-`.exe` files are skipped, the file must be a regular file (`assertRunnable`), and a `gh` inside the repo is refused (`worldRuns.ts:200`).
- **The IPC boundary is tight.** In `src/main/world/ipc.ts`:
  - The world:annotate claim is built in main as `verified` with `person` evidence (P2), so the renderer can't forge its state.
  - Model ids go through `isSafeModelId`, proposals are capped at 128 chars, and `worldAgent` goes through `isExecAgent`.
  - `forbiddenFolderReal` uses realpath, and map-project rejects non-projects (`NOT_A_PROJECT`).
- **Annotation merge is idempotent.** `mergeAnnotations` (`annotations.ts:117-137`) replaces person claims rather than appending them, and hand-set runtime names win deterministically (the last edit wins).
- **The wheel fix for DPR<1 is done properly** (`threeRenderer.ts:436-455`): it is a capture listener, it doesn't act while the hand holds the camera, and it is clamped. Tests cover DPR 1, 0.9, 0.75 and 0.5.
- **Settings copy for CI is plain and accurate** (`LumopolisSettings.tsx:145-175`), and the spec text at line 309 was updated to match the decision that CI defaults ON.

## Critical

### C1. Bare `git` is spawned with cwd at a repository or clone root, default-on (CVE class: binary planted in cwd)

On Windows, libuv's `CreateProcess` search tries the spawn's cwd *before* PATH. So a bare `git` started with `cwd` set to a folder the user doesn't control runs `<folder>\git.exe` (or `git.com`). Lumopolis can map any cloned URL, and the spec sells that as a safe, read-only view. This branch adds two default-on paths that do exactly that:

- **`src/main/world/worldRuns.ts:144`** runs `d.exec('git', args, { cwd: root, ... })`. It runs `rev-parse HEAD`, `remote -v`, `rev-parse --abbrev-ref HEAD` and `diff-tree` whenever CI results are on (the default) and `gh` is installed. The hardening for `gh` in the same file (full path, refused inside root) makes the bare `git` next to it stand out more.
- **`src/main/index.ts:2681-2682` → `src/main/world/labelContext.ts:128`.** The `createLabelContext({ git: (args, cwd) => safeGitAsync(args, { cwd, ... }) })` call runs `git log` per building whenever labelling is on (the default, `worldLabelling: true`). `safeGitAsync` (`src/main/gitCommand.ts:66`) uses `resolvedGit ?? 'git'` with `cwd: opts.cwd`. `index.ts:2739-2740` (`head`) does the same.
- Lower exposure, because there is no cwd and they inherit the host process cwd:
  - `src/main/world/gitSource.ts:388`: `.execFile('git', …)` for clone, fetch and reset.
  - `src/main/world/fileSnapshot.ts:49-50`: `gitCandidates()` tries bare `'git'` first. This function also duplicates `gitInstallCandidates()` in `gitCommand.ts:24-28`.

**Fix (one choke point, ship it in this wave):**

1. Move `commandOnPath` and `assertRunnable` out of `worldRuns.ts` into a shared main module, e.g. `src/main/binPath.ts`. They are already pure and tested.
2. Add `resolveGitBin()`. It looks in the fixed PATH dirs (via `commandOnPath`), then in the install candidates, and caches the result. **It never falls back to bare `'git'`**: when nothing is found it returns null, and callers treat that as "git not installed".
3. In `safeGitAsync`, replace `resolvedGit ?? 'git'` with the resolved absolute path. That one change fixes the label context, `head`, `codeIngest.ts:174`, `gitCache.ts`, and the 26 call sites in index.ts, including the status-bar poll that runs every 3 s.
4. Give `worldRuns` a `gitBin()` dependency (like `ghOnPath`), and refuse it when it is `inside(root)`.
5. Have the world host resolve its own git path using the same pure helper (async fs is fine in the utility process) for `gitSource.ts` and `fileSnapshot.ts`. Delete `gitCandidates()`.
6. Tests:
   - `commandOnPath` already has cwd tests.
   - Add a `safeGitAsync` test asserting the spawned bin is absolute.
   - Add a worldRuns test asserting `exec` is never called with `'git'`.

The endpointActivityGuard gate is unaffected, because this adds no process query.

## Important

### I1. Answer paragraph breaks are lost (item 1), `WorldAnswer.tsx:28`

`answer.sentences.slice(0, revealed).map((x) => x.text).join(' ')` joins with a single space. `sentencesOf` (`src/shared/world/answerProtocol.ts:~125-148`) `.trim()`s each sentence, so the `\n\n` between paragraphs is gone before the join. The `whitespace-pre-wrap` on the `<p>` (line 51) then has nothing to preserve, so a multi-paragraph answer renders as one block.

**Fix:**
- Give `AnswerSentence` a `sep: '' | ' ' | '\n' | '\n\n'` field, taken from the whitespace in front of the sentence in `sentencesOf`: `'\n\n'` if it holds a blank line, `'\n'` if it holds a newline, `' '` otherwise, and `''` for the first sentence.
- Render with `sentences.slice(0, revealed).map((s) => s.sep + s.text).join('')`.
- Add a unit test in answerProtocol for the sep values, and a WorldAnswer render test that asserts a `\n\n` survives.

### I2. Bookmark restore has no token (item 2), `WorldView.tsx:425-437`

`viewer.apply({type:'openCard'}).then(() => viewer.setCamera(b.camera, false))` runs no matter what happened during the flight. `cameraRig.ts:121-125` `stop()` calls `f?.done()`, so a flight that is cut short still *resolves*. A drag, an Esc, another pick or a world switch during the 1.5 s flight is therefore followed by the camera jumping to the saved pose. If the world switched, it jumps to a pose that belongs to the other world.

**Fix:**
- Keep `const bookmarkSeq = useRef(0)`, and bump it on every user pick, on Esc, on pointerdown/controls `start`, and on a `projectKey` change.
- Capture `const t = ++bookmarkSeq.current` in `onBookmark`. In `.then`, call `setCamera` only when `t === bookmarkSeq.current && docRef.current.projectKey === d.projectKey && viewer.getSelection()[0] === ids[0]`.
- Cleaner alternative: make the rig flight resolve `landed: boolean` (`stop()` resolves false, and `step()` reaching k≥1 resolves true), then chain on `landed`.
- Add tests: a drag during the flight leaves the camera alone, and a world switch during the flight leaves it alone.

### I3. PRIVACY.md is silent on Lumopolis, which is now inaccurate (item 7), `PRIVACY.md:182-184`

"Termpolis itself only makes network requests for:" lists 1–6 and doesn't mention Lumopolis at all. With defaults ON, Lumopolis now:
- (a) runs `gh run list` (a GitHub API call using the user's own gh login, sending repo and branch);
- (b) starts headless agent runs for labelling (`worldLabelling: true`) and Ask, which send code excerpts, commit subjects and doc lines to the chosen provider;
- (c) clones a user-given URL, when the user asks;
- (d) stores worlds, annotations and bookmarks locally under userData/world and the renderer's localStorage.

**Fix:**
- Add a "Lumopolis" subsection to PRIVACY.md that names each item, which ones are on by default, and the exact Settings ▸ Lumopolis toggle that turns each off.
- Update the "only makes network requests for" list.
- Mirror it in the website docs, which live in the separate termpolis-web repo (flag it for that repo).

Onboarding doesn't need a new step: the setting is visible and labelled. Accepted.

### I4. Test passes sourced from transcripts and CI look the same as report passes (item 6), `src/main/world/testStatus.ts:350-356`

`testClaims` returns `{ text: 'Its N linked tests passed', state: 'verified', evidence: refs(all) }`, and the evidence is `{kind:'test', ref}` with no source. The `TestRun.source` (`'transcript' | 'ci' | …`) is dropped. A transcript summary line is weaker evidence, and a faked one can still spoof a PASS (the T15 residual). The card and `world_read` can't tell the two apart.

Ruling: keep `state: 'verified'`. Spec line 122 says "a linked test passed", and line 309 names transcripts and CI as legitimate sources, so this conforms. But under the spec's honesty principle the source must be visible.

**Fix:**
- Set each test evidence's `excerpt` to `from a test report` / `from an agent transcript` / `from CI (gh)`.
- When every pass is weak, change the claim text to `Its N linked tests passed (agent transcript)` or `(CI)`.
- That is about 5 lines plus one test.

## Minor

### M1. `dispose()` leaves the canvas and label layer on the page if any earlier step throws (item 5), `threeRenderer.ts:2443-2446`

The undo path (`:333`) removes the element first, and each step there is try-wrapped. `dispose()` removes it last, with no guard. If `composer.dispose()` or `renderer.dispose()` throws, a dead canvas stays in the DOM.

**Fix:** move `renderer.domElement.remove(); labelRenderer.domElement.remove()` to right after `disposed = true`, matching the undo order. Coverage is unchanged. Add an assertion in the existing dispose test that both elements are detached even when `composer.dispose` throws.

### M2. Spec line 60 (EDR-clean) is not reconciled with `gh` reading its own stored login

The text says the compiler "must never read credential stores". `gh` (a child the user installed and logged in) reads its own token from the OS store on Windows. Termpolis doesn't read it, but the spec should say so.

**Fix:** add one sentence to spec §EDR-clean: "Exception: with CI results on, Lumopolis starts the user's own `gh`, which reads its own stored GitHub login; Termpolis never reads it."

### M3. Duplicate git candidate lists

`fileSnapshot.ts:47-51 gitCandidates()` duplicates `gitCommand.ts:24-28 gitInstallCandidates()`. It is removed as part of C1. If C1 slips, at least import the shared one.

### M4. The allowlist reason text was broadened, `tests/electron/main-thread-allowlist.json`

The gitSource `nodeExecFile` entry's reason now also covers `git ls-files` from fileSnapshot, and the count is unchanged (`spawn:1`). That is acceptable because it is not a widening, but the reason should name both callers exactly so a future reviewer can tell it is the same spawn.

### M5. `worldRuns.ts:78-81 inside()` compares strings without realpath

A `gh` reached through a junction or symlink into the repo would pass. This matters little once C1 lands (PATH dirs are fixed, and `gh` must be a regular `.exe`), but it costs one `realpath` in the host. Fix it with C1, since the same `inside` will guard `gitBin`.

### M6. `WorldAnswer.tsx`: unmarked steps (`rest`) are appended after the last sentence's own steps (T8 ledger)

This is an ordering oddity, not a correctness bug. Accepted for 2.0, and a note was added to the triage below.

## Declined to judge

- Visual quality of the drawn result: bloom, slab z-fight, dust depth. I didn't run the app or the e2e. The ledger has Playwright video for T12. Judged from code only.
- The MCP tool-description byte budget. I didn't measure the gateway's total description bytes after T13's `world_read`/`world_annotate` changes. The ledger says the budget is respected. Re-check with the existing budget test before release.
- Whether CI macOS jobs that were cancelled for lack of runners (T17) re-ran green. Not verifiable here without `gh`.
- Codex and Gemini transcript formats (T15). I didn't verify parser support against real files.

## Rulings on items 1–7

| # | Item | Ruling |
|---|------|--------|
| 1 | T8 paragraph breaks | **Fix before release (I1).** A real bug. The ledger's line 283 is wrong: it is `WorldAnswer.tsx:28` plus `answerProtocol.ts sentencesOf` trimming. |
| 2 | T9 bookmark restore token | **Fix before release (I2).** A real bug. A flight that is cut short still resolves (`cameraRig.ts:124`), so the camera yanks after a drag, an Esc or a world switch. |
| 3 | OrbitControls DPR<1 wheel | **Fixed** (`threeRenderer.ts:436-455`, tests at DPR 1/0.9/0.75/0.5). Remaining gap: one test at DPR>1 to prove the handler stays out of the way (T17 M2). Fix now, trivial. |
| 4 | App-wide bare `git` spawn (MUST-TRIAGE) | **Critical, fix in this wave (C1)**, including app-wide via `safeGitAsync`. The branch made it reachable on arbitrary clones, by default, in two places (`worldRuns.ts:144`, `labelContext.ts:128` via `index.ts:2682`). One resolve-once helper fixes every site. Never fall back to bare `'git'`. |
| 5 | T17 M7 `dispose()` order | **Fix now (M1).** One line: remove the DOM elements first. |
| 6 | Transcript passes look like report passes | **Keep `verified` (spec-conformant), label the source (I4).** |
| 7 | `worldCiResults` default ON | **The decision is implemented consistently** in code (`worldSettings.ts`, `ipc.ts`, `worldRuns.ts:196`), Settings copy and the spec. **Gaps:** PRIVACY.md (I3) and spec line 60 (M2) are not updated. Onboarding: accepted without a change. Website docs: update in termpolis-web. |

## Deferred-minor triage (every ledger item)

Legend: **FIX** = before release; **ACCEPT** = ship as is, with the reason given.

| Task | Item | Ruling | Reason |
|------|------|--------|--------|
| T1 | Retarget camera step | ACCEPT | Visual smoothness only. Flights land exactly (`poseAlong` k≥1). |
| T1 | Close refits framing | ACCEPT | `cardClosed()` drops the framing where it is, as the rig's documented rule says (`cameraRig.ts:9-10`). |
| T1 | Label over the clear line strip | ACCEPT | Cosmetic. `placeLabels` budgets collisions, and the strip is rare. |
| T1 | Card closed mid-flight finishes the flight | ACCEPT | The flight ends at a pose; it does not reopen. Matches the "never flies back into its close-up" rule. |
| T1 | `glide()` doesn't rebase `from` | ACCEPT | Re-aiming mid-flight keeps the curve's start. Visible only on extreme panel changes. |
| T1 | `up` never cleared | ACCEPT | No code path tilts `up`, so nothing to clear. |
| T1 | 132px card shows title + one section | ACCEPT | Intended small-viewport behaviour. The card scrolls. |
| T1 | AABB pick radius when zoomed | ACCEPT | `toleratedPick` covers the usable range. Refine after 2.0. |
| T1 | A tube beats a nearby building | ACCEPT | A pick-priority taste call. Users can click again. |
| T2 | Fog steps accept district/edge ids, but only buildings fog | ACCEPT | Harmless no-op ids. Document it in the step protocol comment. |
| T2 | Empty-ids fog acts as an implicit lift | ACCEPT | Matches the reading "fog nothing = clear". |
| T2 | Local e2e on Tailwind 3 | ACCEPT | CI runs the real build. Local-only drift. |
| T3 | A thrown LLM call counts prompt tokens | ACCEPT | Over-counts cost, which is the safe direction for a budget. |
| T3 | A settings read failure shows the label-cost line | ACCEPT | Defaults are ON anyway, so the line is correct. |
| T4 | `isMissingCli` matches ENOENT anywhere in stderr (`askRunner.ts:318`) | ACCEPT | It only changes which error message shows. No action is taken. |
| T4 | Designer imports the missing-CLI helpers from askRunner | ACCEPT | A layering nit. Move them when a third caller appears. |
| T5 | M2 `generatedAt` bump | ACCEPT | Cosmetic timestamp. |
| T5 | A confirm between the annotation list and the designer save misses the file copy | ACCEPT | `withAnnotations` merges on both load and save (`annotations.ts:146-158`), so the claim is shown regardless. |
| T6 | Edge label/tech is uncited (spec §4 "every output must cite") | **FIX** | Spec drift on a stated MUST. Either attach the import/commit evidence the edge came from, or mark the edge label `inferred` with an edge-source evidence ref. Small. |
| T6 | Memory query name comes from member folders; no relevance floor | ACCEPT | Context only feeds the labeller, and it is cited. A floor can come later. |
| T6 | Context hook is sequential | ACCEPT | Runs in a background job. Latency only. |
| T6 | Field vs claim strictness | ACCEPT | Claims are the cited surface. Fields are display. |
| T7 | designer.ts measures chars | ACCEPT | The budget is conservative. Same as the T8 note below. |
| T7 | `pressAt` stays set if the button is disabled | **FIX** | One-line reset on disable. Otherwise the next enable can fire a stale hold. |
| T7 | A short pointercancel leaves the mic live | **FIX** | Privacy-visible: the mic must stop on cancel. One handler. |
| T7 | Two test titles say 12000 chars | **FIX** | Stale titles. Trivial. |
| T8 | Paragraph breaks | **FIX** | I1. |
| T8 | Unmarked steps of the last sentence come out of order | ACCEPT | M6. Cosmetic. |
| T8 | Stale e2e header comment | **FIX** | Trivial. Misleads the next reader. |
| T8 | The 12000-char assertion should be a token budget | ACCEPT | Chars over-estimate safely. Revisit with the token counter. |
| T9 | Restore token | **FIX** | I2. |
| T9 | Paused 2D viewer settle | ACCEPT | Settles on the next frame after resume. Not user-visible. |
| T9 | World switch mid-flight | **FIX** | Covered by the I2 token (projectKey check). |
| T10 | 'No proposal' drops the 'not in design' tag / one proposal at a time | ACCEPT | A deliberate 2.0 scope. |
| T10 | Report wording | ACCEPT | Copy polish. |
| T10 | Scene-pause fade loop | ACCEPT | Bounded, and stops on pause. |
| T10 | Sources e2e uses a fixed 8 s wait | ACCEPT | A test-only flake risk. Replace with a wait-for when it flakes. |
| T10 | Planned tech that is never named keeps its outline forever | ACCEPT | Truthful: it stays planned until it is named. |
| T11 | Trivial ring/fog freeze e2e | ACCEPT | Unit tests cover the logic. |
| T11 | The edge claim set includes how/why | ACCEPT | Spec allows how/why claims on edges. |
| T11 | `threeRenderer.ts:17` type-only import | ACCEPT | Line 17 is a value import (`createChangeAnimator`); the only type-only import is `./themes` (line 21), which is correct. The type-only concern doesn't apply at HEAD. |
| t3 fix | Ray budget Infinity / `best.shot` guard | ACCEPT | Guarded. Infinity only when there is nothing to hit. |
| t3 fix | Framing tested e2e only | ACCEPT | `viewMath` pure functions are unit-tested under 100%. |
| t3 fix | Scout copies near/far | ACCEPT | Correct behaviour. |
| T12 | Slab outline z-fight (~1159) | ACCEPT | Cosmetic at grazing angles. polygonOffset after 2.0. |
| T12 | Dust motes depth (~487) | ACCEPT | Cosmetic. |
| T12 | Fading removed buildings write depth | ACCEPT (fixed) | `writesDepth(..., fading)` returns false for fading (`batching.ts:159-161`, `threeRenderer.ts:854,1267`). |
| T12 | DPR | ACCEPT (fixed) | Item 3. |
| T12 | T12 diff tooling in `W/t12-diff` | ACCEPT | Workspace only. Not shipped. |
| T13 | `inputSchema` lacks maxLength on evidence ref/excerpt | **FIX** | Agent input at the MCP boundary. Add maxLength (it costs only schema bytes) or clamp in the handler, if the description budget is tight. Clamping in the handler costs no budget. |
| T13 | Plan staleness via `planAt` only | ACCEPT | Good enough for 2.0. |
| T14 | `differs.add` for huge or unreadable files | ACCEPT | Errs toward "changed", which is safe. |
| T14 | First-world heuristic import reader | ACCEPT | Replaced by the code graph when it is ready. |
| T15 | Codex/Gemini transcripts not listed | ACCEPT | Claude transcripts only for 2.0. Say so in the docs. |
| T15 | `manifestNames` re-globs every compile | ACCEPT | Runs in the host, off main. Cost is bounded. |
| T15 | Acceptance edges are import edges | ACCEPT | Spec-allowed approximation. Labelled as observed. |
| T15 | Root package.json name on an arbitrary building | ACCEPT | Cosmetic attribution. Hand-editable runtime names exist. |
| T15 | `setRuntimeNames` overridden by an older runtime annotation on load | ACCEPT | `mergeAnnotations` takes the last stored hand edit (`annotations.ts:123`), so it is ordered by store append. No stale win was found. |
| T15 | Residual transcript spoof | **FIX (label)** | I4. |
| T16 | `inside()` has no realpath | **FIX with C1** | M5. |
| T16 | A null gh is cached for 10 min | ACCEPT | Installing gh shows up within 10 minutes. Documented. |
| T16 | `ghOnPath` lambda untested | ACCEPT | It is in index.ts (outside the World gate). It composes tested pure helpers. Covered again by C1's shared helper tests. |
| T17 | M1 stale test name | ACCEPT | Trivial. Fix when touched. |
| T17 | M2 no DPR>1 test | **FIX** | Item 3. One test. |
| T17 | M3 `pickFocus:141` name | ACCEPT | Naming. |
| T17 | M4 `setCardReserve` has no assertion | ACCEPT | Covered by line coverage. An assertion is nice-to-have. |
| T17 | M5 post-dispose keydown has no assertion | ACCEPT | Listener removal is asserted elsewhere. |
| T17 | M6 `trackListeners` identity | ACCEPT | Test helper. |
| T17 | M7 dispose order | **FIX** | M1 / item 5. |
| T17 | M8 draw-call bound 40..150 | ACCEPT | A deliberately loose e2e guard. Tighten after 2.0 if needed. |
| R36 | Early-timer wording | ACCEPT | Copy. |
| R36 | ssh BatchMode | ACCEPT | Outside Lumopolis scope (linked machines). Track it there. |

## Recommendations

1. Land C1 first, as its own commit: the shared `binPath.ts` helper and `safeGitAsync`. Then the world host's git path. It touches app-wide code, so run `gitCommand`, `codeIngest`, `worldRuns`, `gitSource` and `fileSnapshot` tests, and the endpointActivityGuard test.
2. Then I1, I2 and I4. They are small, all inside the 100% gate, and each needs one test.
3. Then I3 (PRIVACY.md) and M2 (spec line 60), plus a termpolis-web docs note.
4. Fold the rest of the FIX rows into one tidy-up commit: T6 edge citation, T7 ×3, T8 header, T13 clamp, T17 M2/M7.
