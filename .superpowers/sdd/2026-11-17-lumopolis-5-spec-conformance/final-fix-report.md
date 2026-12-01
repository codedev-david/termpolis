# Lumopolis Plan 5: final-review fix wave, report

Base 86fc1fa3. Four commits on main:

| Commit | Subject |
|---|---|
| 68de3dd3 | git and gh start by their full path everywhere, never from inside a repository |
| 69d690a0 | PRIVACY.md says what Lumopolis reads, runs, sends and keeps; the spec agrees |
| aaa4fc0f | a test pass says where it came from, on the card and in world_read |
| 3bda338d | answers keep their paragraphs, a bookmark flight yields to the hand, and the final-review tidy-ups |

## Findings

| Finding | Commit | Fix | Tests |
|---|---|---|---|
| C1 bare git with cwd at a repo root | 68de3dd3 | Shared `binPath.ts` resolves git (and gh) to a full path; `safeGitAsync` (gitCommand.ts) refuses a path inside the repository or clone folder (links followed); world host, gitSource, fileSnapshot, worldRuns and index.ts use it | binPath, gitCommand, mainIpcGit, security, worldGitSource, worldHost, worldRuns |
| I1 answer paragraph breaks lost | 3bda338d | `AnswerSentence.sep` (`''`, space, `\n`, `\n\n`) from the whitespace before each sentence; `answerText()` joins with it; WorldAnswer uses it | worldAnswerProtocol "each sentence keeps the break in front of it...", WorldAsk "a blank line between paragraphs survives into the shown answer", useWorldAsk, WorldViewAsk |
| I2 bookmark restore has no token | 3bda338d | `bookmarkSeqRef` token: bumped by a canvas pointerdown, wheel, Esc, a new bookmark and a projectKey change; setCamera only when the token and selection still match | WorldView "a drag, a click, the wheel, Esc or another selection during the flight leaves the camera where it is", "a switch to another world during the flight leaves the camera alone" |
| I3 PRIVACY.md silent on Lumopolis | 69d690a0 | New Lumopolis section (reads, runs, sends, keeps) | the 17 suites that read PRIVACY.md and the spec |
| I4 transcript/CI passes look like report passes | aaa4fc0f | testStatus labels each pass's source (`from an agent transcript`, `from CI (gh)`, `from a test report`), claim text says when no pass came from a report; excerpt shown on the card, card text and world_read evidence | worldTestStatus, worldCompile, worldCardText, worldHost "filterWorld: where a test result came from", WorldParts |
| M1 dispose leaves canvas on a throw | 3bda338d | canvas and label layer removed right after `disposed = true` | threeRenderer.dispose "a GPU step that throws during dispose still leaves no canvas or label layer on the page" |
| M2 spec line 60 vs gh | 69d690a0 | Spec states the gh exception | spec-reading suites |
| M3 duplicate git candidate lists | 68de3dd3 | one list in binPath.ts | binPath |
| M4 allowlist reason broadened | 68de3dd3 | reason names the spawn's two callers exactly; counts unchanged | security |
| M5 inside() without realpath | 68de3dd3 | worldRuns `inside()` compares realpaths | worldRuns |
| M6 unmarked steps order | none | ACCEPT per review | none |

## FIX triage rows

| Row | Commit | Fix | Tests |
|---|---|---|---|
| T6 edge label/tech uncited | 3bda338d | `validEdge` takes `label` and `tech` only when cited (`citedText`/`citedList`); uncited, the code-found identifiers and kind words stay. Prompt shape updated, LABEL_PROMPT_VERSION world-label-v3 so cached uncited replies are not reused | worldLabel "an uncited name, subtitle, techLabel, rate, cargo, stack, edge label, edge tech or glossary line is dropped...", updated reply fixtures in worldLabel and worldCompile |
| T7 pressAt stays set when disabled | 3bda338d | effect on `disabled` ends a press in progress (stops the mic, clears pressAt) | WorldAsk "the button going off mid-press ends the press..." |
| T7 short pointercancel leaves mic live | 3bda338d | `onPointerCancel` = `endPress`: any cancel of a press stops the mic | WorldAsk "a pointercancel stops the mic, a hold or a press as short as a tap..." |
| T7 titles say 12000 chars | 3bda338d | titles and assertions use MAX_PROMPT_CHARS | worldAskContext |
| T8 paragraph breaks | 3bda338d | = I1 | as I1 |
| T8 stale e2e header | 3bda338d | world-ask.spec.ts header lists the unnumbered evidence-chip test and when it runs | e2e/world-ask.spec.ts |
| T9 restore token / world switch mid-flight | 3bda338d | = I2 | as I2 |
| T13 evidence ref/excerpt uncapped at the boundary | 3bda338d | world_annotate handler: a ref over MAX_EVIDENCE_REF is dropped unread (counted in `dropped`; cutting a path could name another file), an excerpt is cut to MAX_EVIDENCE_EXCERPT. No tool description change | worldGatewayTransport "drops an overlong ref unread and cuts an overlong excerpt at the boundary" |
| T15 transcript spoof label | aaa4fc0f | = I4 | as I4 |
| T16 inside() realpath | 68de3dd3 | = M5 | as M5 |
| T17 M2 no DPR>1 wheel test | 3bda338d | none needed in code | threeRenderer.input "above a ratio of 1 (%s) the fix stands aside..." at 2, 2.5 and 3 |
| T17 M7 dispose order | 3bda338d | = M1 | as M1 |

## Verification

- World coverage: 88 files under src/shared/world, src/main/world, src/renderer/src/world/engine and src/renderer/src/components/World at 100% lines, statements, functions and branches (111 test files, 3743 tests), with no ignore comments or exclusions.
- TSC (node and web) clean; eslint 0 errors on the changed files.
- Known flakes worldAnnotations (EPERM) and mainDisconnectAgentsExit failed once in the combined run and passed alone.
- e2e (local build with the Tailwind 3 stand-in, reverted before commit): world-view 9 passed; world-visual 13 passed, 1 skipped (ring, local); world-ask 6 passed, 1 skipped (evidence chip, Windows).

## Not changed

- `termpolis-githook.cjs:85` `execFileSync('git')`: a hook run by the user's own git, not named by the review.
- The termpolis-web docs note from recommendation 3: separate repository, outside this wave.
- Every ACCEPT row is unchanged.
