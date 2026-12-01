# Independent review of the Ask pipeline against R1 (memory used in answers) and R2 (Cancel stops the AI)

Codex reviewed this on david-linux on 2026-11-23, against main at 9dc50530.

**Status:** UNVERIFIED. Every finding must be confirmed against the code before anything is fixed. Codex's verdict was that R1 and R2 both fail.

## Critical

**A1. Cancel during the settings await does not stop the Ask.**
- **Where:** `useWorldAsk.ts:170`, `askRunner.ts:110`.
- **Trigger:** Cancel, close the pane, or submit a replacement while the model settings are still loading.
- **What goes wrong:** the cancel reaches main before the request exists there. The original continuation then submits anyway: its reply is suppressed, but the agent still runs. If an older settings lookup finishes last, it can abort the newer Ask for the same root.
- **Fix:** after the settings await and before invoking IPC, check that this is still the current request id. Add the same guard to design refine, which shares the hook.

**A2. Some agent processes survive Cancel and timeout.**
- **Where:** `secondOpinionDeliver.ts:132`, `processTree.ts:75`.
- **Windows:** if the wrapper exits while a descendant still holds its output pipes, Cancel and timeout skip the kill entirely. While the wrapper is alive, a failed `taskkill` is ignored and the run settles anyway.
- **macOS and Linux:** a helper that starts a new session escapes the process-group signal.
- **Fix:** use a kill-on-close Job Object on Windows, or contain descendants in an equivalent way on POSIX, and keep cleanup ownership until termination is confirmed.

## Important

**A3. A decision that exists only in the brain cannot be cited.**
- **Where:** `contextPrimer.ts:313`, `askRunner.ts:145`, `answerProtocol.ts:17`.
- **What goes wrong:** the primer supplies prose with no ids. The evidence labels are made before the primer arrives, and the protocol allows only world labels.
- **Fix:** pass recalled decisions as structured records with stable ids and bounded excerpts, in the same evidence table the prompt, parser and chips use.

**A4. The question itself never reaches memory search.**
- **Where:** `index.ts:4129`, `contextPrimer.ts:431`.
- **What goes wrong:** every Ask searches the same generic project digest, and the capped pool across projects can crowd out the relevant decision. Nothing tells the person.
- **Fix:** a bounded search specific to the question, for decisions under the project's strict keys.

**A5. Closing the window does not stop an active Ask.**
- **Where:** `world/ipc.ts:313`, `index.ts:6085`.
- **What goes wrong:** closing the window on macOS mid-Ask, or a renderer crash or reload, leaves the agent running until it finishes or times out.
- **Fix:** bind each Ask to the renderer that sent it, and abort when it is destroyed, crashes or loads a new document.

**A6. Primer cache races.**
- **Where:** `primerCache.ts:87`, `:144`, `index.ts:4149`.
- **What goes wrong:** cancel and then ask again during a cold primer build, and the new request joins the aborted build, gets `null`, and goes ahead with no notes. Separately, a decision corrected during a build can still be handed to waiters.
- **Fix:** an aborted build cannot be joined, and the generation is checked before a result reaches any waiter.

**A7. Memory-backed references are cited without their excerpt and are never re-checked.**
- **Where:** `askContext.ts:71`, `:135`.
- **What goes wrong:** Ask drops the stored excerpt of a decision ref, so the chip loses the passage. A decision corrected or deleted since is still cited.
- **Fix:** resolve memory refs against the current brain, keep the excerpt, and drop stale citations.

**A8. Desktop Ask does not use the ranked search.**
- **Where:** `worldHost.ts:338`, `askContext.ts:89`.
- **What goes wrong:** Desktop Ask searches for the whole question as one substring, while the ranked Ask index is wired only to export. The prompt also emits only `how` and `why`, which drops general claims such as test evidence.
- **Fix:** use the shared ranking, and include the relevant general claims within the budget.

**A9. A chip can open the wrong item.**
- **Where:** `evidenceLinks.ts:6`, `WorldAnswer.tsx:109`.
- **What goes wrong:** link resolution strips line and symbol qualifiers and puts buildings first, so a chip for an exact call site opens the file's building instead of the edge.
- **Fix:** match the exact `(kind, ref)` first, preferring the item that supplied the citation.

**A10. An invented `[E99]` counts as cited.**
- **Where:** `answerProtocol.ts:208`, `askRunner.ts:41`.
- **What goes wrong:** the honesty indicator counts `[E99]` as cited even though no chip appears. One valid citation also masks unsupported sentences.
- **Fix:** only resolved labels count, and unsupported sentences are flagged.

## Minor

**A11. Raw failure text reaches the Ask bar.**
- **Where:** `headlessExec.ts:442`, `askRunner.ts:186`.
- **What goes wrong:** raw CLI diagnostics or local paths appear in the Ask bar. An unrelated `ENOENT` reads as "agent isn't installed".
- **Fix:** typed failure reasons, short messages for the person, and the detail kept in the log.

## Defences Codex confirmed

- Cancel reaches a registered request through preparation and delivery, and the signal is checked again before the answer returns.
- The renderer clears the current request id on Cancel. Pressing Cancel twice is harmless.
- A delivery that was already aborted skips the spawn. Delivery has a 90 s deadline and a settle backstop, and Stop wins over a successful exit code.
- App quit calls `stopAll`, and a real-process cancel test exists (`askCancel.process.test.ts`).
- Project recall is wired into the prompt. It applies corrections, is framed as context, and turns off remembering Ask output.
- Primer lock, timeout and outage failures reach the memory notice.
