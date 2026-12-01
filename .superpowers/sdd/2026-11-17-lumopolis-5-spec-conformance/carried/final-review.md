# Final whole-branch review: Lumopolis Plan 4 (12e7df85..59551ad4, 20 commits)

Reviewer: a single opus pass with no subagents. I did the review in five passes:
1. IPC agreement: preload, TermpolisAPI and `src/main/world/ipc.ts`.
2. Main-process lifecycle, disposal and synchronous work (`index.ts`, `designer.ts`, `sources.ts`, `keyedLock.ts`, `worldClient.ts`, `worldHost.ts`).
3. Security of git clone, Build it, open-folder and the gateway (`gitSource.ts`, `gitUrl.ts`, `worldGatewayTransport.ts`, `taskRouter.ts`, `accountsIpc.ts`, `codeIngest.ts`).
4. Renderer error paths (`CloneDialog`, `BuildItDialog`, `DesignStart`, `WorldView`, `useOpenWorld`, `App.tsx`, `aiProfiles.ts`).
5. The ledger triage.

Task 7 visual fidelity is taken as accepted: real-build soak 44014943104 was green. The line-by-line spec conformance audit runs in parallel (spec-audit.md) and is not repeated here.

## Strengths

- **IPC channels agree end to end.** All 13 new channels match in name and argument shape across `preload/index.ts`, the `TermpolisAPI` types and `ipc.ts`. Every handler validates its arguments and answers `ok/err`, never throwing to the renderer.
- **Git argument safety is solid.**
  - `URL_RE` (`src/shared/world/gitUrl.ts:8`) anchors on `https://`, `ssh://` or `git@`, so no URL can start with `-`.
  - `--` comes before the URL (`gitSource.ts:54`), refs are validated (R13), and `protocol.file.allow=never` plus `GIT_ALLOW_PROTOCOL=https:ssh` refuse `file://` and `ext::`.
  - `core.hooksPath=NUL|/dev/null` is set on every git call, including fetch and reset (R14).
  - `GIT_CEILING_DIRECTORIES` stops git from walking upward into a parent repository.
  - A temp folder plus rename-with-retry means no partial clone is ever left at the root.
- **No synchronous fs on the main thread in new code.** The registry writes atomically and serially, the design store is async, `listSourceFiles` is async and bounded (4096 directories, 2049 files, no symlink following), and git runs only in the world host.
- **Writes to one design are serialized per key.** `keyedLock` covers refine, propose and link, and world_propose's link step runs under a per-project lock. This closed the Task 4 I2 lost-update race properly.
- **Test hooks are inert in production.**
  - `testPickedFolder` requires both `NODE_ENV==='test'` and the pick-file variable.
  - The map probe is behind `exposesWorldProbe()`.
- **The Build it prompt is shell-safe.** It goes through `taskPromptArg` twice: once in the renderer, and once in main at `accountsIpc.ts:1446`.
- **The plan overlay (`planFor`) keeps compile pure (R4/R19).** The design is passed in, and plan stamps make a stored world stale when the design changes but the code does not.

## Critical

None.

## Important

### I1. A cloned repository can make Lumopolis read files outside it, through symlinks

- **Where:** `src/main/world/gitSource.ts:40-58`. `safetyFlags` and `cloneArgs` have no `-c core.symlinks=false`. Indexing then follows links: `src/main/codeIngest.ts:175` `discoverRepoFiles` lists tracked symlinks with `git ls-files`, and the snapshot in `index.ts` reads them with `fsPromises.readFile`.
- **Failure scenario:**
  1. On macOS or Linux, or on Windows with git's symlink support on, the user clones a hostile repository.
  2. The repository commits `src/config.ts` as a symlink to `~/.aws/credentials` or `~/.ssh/config`.
  3. The world compile and the code graph read and parse that file. Its symbols and comments become excerpts that can reach AI labelling (the Headroom-proxied provider) and `world_read` answers to agents.
- **Why it matters:**
  - The plan says "Termpolis only reads files". This makes it read files the repository does not contain.
  - On this laptop, reading those paths is also an EDR signature.
- **Fix:**
  - Add `-c core.symlinks=false` to `safetyFlags`, so it covers clone, fetch and reset. Links then check out as small text files.
  - For defence in depth, `lstat`-skip symlinks in the snapshot reader for `kind:'git'` roots.
  - Add a test that `cloneArgs` carries the flag.

### I2. The update path can outlast the client's RPC timeout and report a false failure (the ledger's T2-M4)

- **Where:**
  - `gitSource.ts:257-261, 291`: the update path runs fetch and then `reset --hard`, each with `CLONE_TIMEOUT_MS` of 5 minutes (`gitSource.ts:27`).
  - `src/main/world/worldClient.ts:56`: `DEFAULT_CALL_TIMEOUT_MS = 600_000`.
- **Failure scenario:**
  1. The user re-opens a large git world over a slow link.
  2. The fetch takes 4m50s and the reset (with a blob:none lazy fetch) takes 5m.
  3. The client times out at 10 minutes and the dialog shows "Couldn't reach that repository" while the host keeps running git.
  4. If the user retries, the new call joins the in-flight clone by hash and can fail the same way.
  5. A timeout is also never reported as "took too long" (the ledger notes N4/M4).
- **Fix:**
  - Give `cloneRepo` one overall deadline, for example 5 minutes total shared across the commands, kept well under the call timeout.
  - Or pass a longer `callTimeoutMs` for `cloneSource` alone.
  - Report a timeout with its own message.

### I3. Build it watches any folder the renderer names, recursively, for the rest of the session (T6 deferred: "accepts any absolute folder")

- **Where:**
  - `src/main/world/ipc.ts:366-398`: build-it accepts any absolute `root`, and at line 394 calls `deps.watch?.(root)`.
  - `src/main/index.ts:2727`: `watch` is `watchRepoForGraphAndWorld`, which calls `ensureRepoWatch` (`index.ts:2692`). The only teardown is `stopRepoWatches` at quit.
  - `index.ts:2724`: `isEmpty` reads the whole directory listing.
- **Failure scenario:**
  1. The user picks `C:\Users\<me>` or `~`, sees "That folder isn't empty", ticks "Build here anyway", and confirms.
  2. Main starts a recursive fs watch over the whole profile, which includes OneDrive, AppData and node_modules trees.
  3. Every rename storm now triggers the new codeWatch listing (`codeWatch.ts:123-159`) and reindex attempts. Removing the world from Recents does not stop the watch.
  4. The renderer can also drive this with a root that never came from `world:pick-folder`.
- **Fix:**
  - Main remembers the last root `world:pick-folder` returned, and build-it requires an exact match.
  - Refuse a filesystem root, the home directory itself and the userData tree.
  - Use `opendir().read()` for `isEmpty`.
  - Unwatch a Build it folder when its source is removed.

### I4. The Build it first prompt tells the agent to call the gateway in a form the gateway rejects

- **Where:**
  - `src/main/world/ipc.ts:133-134` `BUILD_PROMPT`: `gateway_call server "lumopolis", tool "world_read" (designKey "<key>")`.
  - `src/main/mcpServer.ts:613`: `gateway_call` takes one `tool` named `server/tool`.
  - The launcher then strips the quotes and parentheses (`taskRouter.ts:95`).
- **Failure scenario:** in Build it's headline moment, the agent receives `...gateway_call server lumopolis, tool world_read designKey design:abc...`.
  - Calling `tool:"world_read"` fails, because R22 records that names without `/` are rejected.
  - The agent has to discover `lumopolis/world_read` through `gateway_list_tools` or guess.
  - A weaker or impatient model starts building with no design.
  - The e2e uses the mock agent, so it cannot catch this (T6 deferred: "launcher strips quotes").
- **Fix:**
  - Reword the prompt to survive the sanitizer and match the schema, for example: `Read it with gateway_call, tool lumopolis/world_read, arguments designKey design:abc. Work in this folder.`
  - In the e2e, assert the exact delivered string.

### I5. A ledger file was committed to the repository

- **Where:** `.superpowers/sdd/2026-11-16-lumopolis-4-sources-design-build/task-2-report.md`. It is the only `.superpowers` path in `git ls-files`.
- **Failure scenario:** internal implementer notes ship in the public repo and its source tarballs, and the next SDD run's files look as if they belong in git too.
- **Fix:**
  - `git rm --cached` it.
  - Add `.superpowers/` to `.gitignore`.

### I6. Build it is Claude-only and does not preselect the user's default agent; this is undocumented (T6 deferred)

- **Where:** `src/renderer/src/App.tsx:332` filters profiles to `agentOfCommand(p.command) === 'claude'`, and preselects `profiles[0]`, not the user's default agent.
- **Spec:** §5.12 and plan Task 6 say "choose an agent (default preselected)".
- **Failure scenario:**
  - A Codex-only or Gemini-only user sees "Build it needs Claude Code" and cannot use the feature.
  - A user whose default is a custom Claude profile gets the built-in profile instead.
- **Why it is Important:** this is not a code defect in itself. It is a spec deviation with no ruling.
- **Fix:**
  - Preselect the user's default Claude profile when there is one.
  - Record "Claude only in 2.0, because only Claude takes a first prompt on launch" as a ruling in the plan and spec, or extend the first-prompt path to the other agents.

## Minor

1. **SSH hosts starting with `-` pass the URL check (T2-M8).**
   - Where: `src/shared/world/gitUrl.ts:8`. `ssh://-oProxyCommand=x/a` passes; `git@-o...` only fails because of its colon.
   - Scenario: git 2.14.1 and later blocks it today. An older git, for example a distro build or an embedded copy, would run the ProxyCommand.
   - Fix (one line): `(?!-)` after the scheme, and after the `@` in `git@`.
2. **The clone inherits repository-selecting variables (T2-M7).**
   - Where: `gitSource.ts:248-249` copies all of `process.env`, so `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` reach git.
   - Scenario: Termpolis is launched from a shell or hook that exported `GIT_DIR` (or `GIT_INDEX_FILE`). Fetch and reset are safe because their explicit `--git-dir`/`--work-tree` flags win, but `clone` honours `GIT_DIR` for the new repository's git dir, and an inherited `GIT_INDEX_FILE` points `reset --hard` at a foreign index.
   - Fix: delete `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES` and `GIT_CONFIG_PARAMETERS` from the env.
3. **Re-cloning right after Cancel can show "Cancelled".**
   - Where: `CloneDialog.tsx` resets at once, but the host's `cloneSource` joins an in-flight clone with the same hash that is still aborting.
   - Scenario: Cancel, then click Clone again within about 1 second, and the new attempt reports "Cancelled".
   - Fix: the host drops the in-flight entry on abort, or the joiner restarts when the joined clone ends in a cancel.
4. **Closing the clone dialog during a clone registers the world silently.** CloneDialog does not cancel on unmount, so the clone finishes and quietly lands in Recents. Fix: cancel on unmount, or leave it as is and treat it as a feature.
5. **`refineRequestOf` checks only the `design:` prefix.** `ipc.ts:103` uses a prefix check, while the designer re-checks `DESIGN_KEY_RE`. This is safe but inconsistent. Fix: use `DESIGN_KEY_RE` in both places.
6. **`cloneKey` can collide (T2-M1).** `gitSource.ts:32` concatenates `url+ref` with no separator, so `.../a.gitx` with no ref and `.../a.git` with ref `x` share a folder. Fix: add a `\0` separator. Doing it now orphans no clones, because nothing has shipped.
7. **An https URL with embedded `user:pass@` is kept in plain text.** It is stored in `sources.json` and shown in Recents. Fix: refuse userinfo in `validateGitUrl`, or strip it for display and storage.
8. **Clone git processes can be orphaned when the host is disposed.** On host dispose, the in-flight git child is not aborted, so quitting mid-clone may leave git running briefly. Fix: abort every in-flight clone on dispose.
9. **Every non-source rename now triggers a directory listing.** The codeWatch change (`codeWatch.ts:123-159`, T6 deferred) adds one bounded async readdir per non-source rename, in every repository watcher. It is acceptable, but should be measured once on a `git checkout` storm in a large repository.

## Recommendations

- Fix I1-I4 and Minor 1-2 before tagging. All are small:
  - I1: one config flag plus an lstat guard.
  - I2: a shared deadline.
  - I3: a pick-folder token plus refusing home and filesystem roots.
  - I4: a prompt copy edit plus an exact e2e assertion.
  - M1: one regex.
  - M2: about six env deletes.
- Remove the committed report (I5) in the same commit.
- Record I6 as a ruling in the plan and spec if Claude-only stays.
- Run the full `npm run test:coverage` in CI after the fix commit (R10).

## Assessment

**Ready to merge: With fixes.** There is no Critical finding. The six Important items are each a few lines and none needs redesign. The security model (no shell, `--`, protocol allow-list, hooks off, read-only design runs) is sound apart from the symlink gap.

## Declined to judge

- Spec conformance line by line (§5.4/5.5/5.12/8): owned by the parallel audit, spec-audit.md.
- Visual fidelity and Task 7 renderer maths (`threeRenderer.ts`, label culling, fog): accepted by the soak.
- `designPatch.ts`, `reconcile.ts` and `diff.ts` internals beyond their call sites. They have 100% coverage and were reviewed per task, and I did not re-derive the matching heuristics.
- Whether the real 2 GB cap and `--filter=blob:none` behave as expected against real hosts (GitHub, GitLab, ssh). That needs a live network run, which this review did not do.
- Repo-wide coverage gate numbers. I did not run the tests (read-only review).
- Whether the website demo (R30 item 2) is approved. That is David's call.

## Triage of deferred items and rulings

**Must fix before release:**

| Item | Why |
|---|---|
| T2-M4: timeout not reported, update path 2x5 min | I2: produces a false failure. |
| T2-M7: inherited GIT_DIR and related variables | Minor 2: cheap, removes an env-injection class. |
| T2-M8: ssh host starting with `-` | Minor 1: one regex, so do not depend on the git version. |
| T6: build-it accepts any absolute folder | I3. |
| T6: launcher strips quotes and parentheses from the Build it prompt | I4: the delivered prompt names a call form the gateway rejects. |
| T6: Build it offers Claude only, record in plan | I6: at least the ruling and spec note, plus the default preselect. |
| T6 review Minor 7: `isEmpty` reads the whole folder | Folded into the I3 fix. |
| Committed task-2-report.md (not in the ledger) | I5. |

**OK to leave (with a reason):**

- **Task 2**
  - **M1** (cloneKey separator). Fix it opportunistically while nothing has shipped (Minor 6). It is not blocking.
  - **M3** (a cancelled fetch deletes the good clone). The next open re-clones, so the only cost is bandwidth.
  - **M5** (dirSize ENOENT). The size poll swallows the error, and the worst case is one missed size sample.
  - **M6** (progress before validation; a non-string ref is ignored). Cosmetic.
  - **M9** (test gaps). The real-git e2e smoke test covers the path.
  - **N2, N3** (the temp folder is swept on the next clone), **N4** (copy) and **N5** (git is spawned and then killed): bounded, no user harm.
  - **Rename-backoff cancel**: the result is a complete clone, so being correct-but-late is fine.
- **Task 3**
  - **T3-M1**: overlapping refines are now serialized per key (keyedLock), and refine aborts the previous run.
  - **T3-M2..M8**: internal or test hygiene. T3-M4's orphan design folder is harmless disk, and T3-M6 is test temp files.
- **Task 4**
  - **M1** (the card tag shows with the layer off): cosmetic.
  - **M2** (the design is parsed for its stamp on every get): small JSON.
  - **M3** (an orphan design after a failed link): rare, and its only cost is disk.
  - **M4** (propose bumps lastOpened): mildly surprising, not harmful.
  - **M5, M9**: copy only. The docs and website do not quote the old prefix.
  - **M6** (plan externals are dropped): matches the 2.0 scope.
  - **M7**: spec-mandated matching.
  - **M8**: test gap only.
  - **Stale snapshot / stale title / single-writer check**: verified. The host only reads `design:` keys, and main's designer is the sole writer.
- **Task 5**: e2e covers only the rise; floors compared with JSON.stringify; O(n^2) includes at 20 or fewer rises; the camera snaps on recompile (pre-existing); the accountsChooser flake; CRLF working copies. None are user-visible bugs at the current scale.
- **Task 6**
  - DesignStart does not cancel on close: a wasted 90 s background run at most, not blocking. Wire `worldDesignCancel` in an unmount cleanup when convenient.
  - codeWatch scope: bounded and async (Minor 9).
  - The rest of the review's Minor list: duplicated message, eslint warnings, report inaccuracies.
  - The viewer rendering behind the home is fixed: `WorldView.tsx:263` calls `setPaused(covered)`.
- **Task 7** (all three minor lists): accepted with the soak. They are polish items: fog after an exploded redraw, hover label after a redraw, stale e2e strip, threshold margins, `threeRenderer.ts` coverage exclusion, the legend row, model-cargo colours, the narrow legend strip, label swap near the cap, line-camera search of about 385 ms on 1500-part worlds, and glass grid moiré.

**Rulings:**

- **R1-R33: all OK as implemented.** Notes on specific rulings:
  - **R9**: the renderer launches the agent. This is correct, but it is why I3 needs a main-side pick token.
  - **R14**: env inherits `process.env`, so trim per Minor 2.
  - **R22**: correct, and I4 is the same rule applied to `BUILD_PROMPT`.
  - **R27**: the pane opens on the active project when there is one, and Home otherwise. Fine.
  - **R30**: item 1 is the spec-audit; item 2, the demo video, is still pending David's OK.
- **Task 6 ruling on test-hook gating: done.** `NODE_ENV==='test'` plus the env variable are both required. Verified.
