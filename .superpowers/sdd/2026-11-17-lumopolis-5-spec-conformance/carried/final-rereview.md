# Scoped re-review: final fix wave 59551ad4..84c4de81

Method: read the fix diff (the middle of the diff file is elided in the package, so I read the changed sources in place: gitSource.ts, folderSafety.ts, gitUrl.ts, world/ipc.ts, worldHost.ts, index.ts snapshot and wiring, codeWatch.ts) and confirmed the named tests exist by title. I did not re-run tests, as the brief says.

## Finding Verdicts

- **I1 symlink read-out** — ADDRESSED. `-c core.symlinks=false` is in `safetyFlags` (gitSource.ts:58), which clone, fetch and reset all carry. `confinedReader` (folderSafety.ts:63) resolves the real path of both root and file, refuses a file outside, and reads through the resolved path. It is wired for clone roots in worldHost.ts:343-349 and in the index.ts:2681 snapshot. Tests: worldGitSource flag test, worldFolderSafety (including the real-link test), worldHost "read only inside itself". Not covered: the post-index watcher read (index.ts:2699) is unconfined, but clone roots are not watched and links are checked out as plain files, so this is nil in practice.
- **I2 / T2-M4 timeout** — ADDRESSED. One deadline is shared by every step (gitSource.ts:335-360). Each step gets the remaining time, and a step with no time left never runs. Worst case is 5 min plus the 10 s kill grace, which is under the 10 min client timeout. A timeout reports TIMEOUT_MESSAGE. Cleanup is right: a first clone's temp folder is removed, a failed fetch keeps the old clone, a failed reset drops it. Tests are named in the report and present.
- **I3 / T6 any-folder + isEmpty** — ADDRESSED.
  - `forbiddenFolder` refuses a drive root, the home folder and anything above it, and userData and anything inside it, in pick-folder, open-folder and build-it.
  - Normalisation goes through `resolve` (trailing slashes, `..`) and a lowercase key on Windows.
  - build-it needs a folder that pick-folder returned this session, or the root of a registered non-design world (ipc.ts:304).
  - The watch is stopped when the world is removed, but only if Build it started it.
  - `isFolderEmpty` reads one entry and always closes.
  - Tests exist for each.
- **I4 prompt** — ADDRESSED. The prompt uses no character `taskPromptArg` strips and names `lumopolis/world_read` with an arguments object (ipc.ts:159). The title is sanitised and capped. A test asserts the launcher passes the prompt unchanged, and the e2e checks the delivered string.
- **I5 committed report** — ADDRESSED. The diff deletes the file. Per the report, the path is under the ignored `.superpowers/`.
- **I6 Claude-only / default** — ADDRESSED. `defaultBuildAgent` plus a visible note in the dialog. The ruling is recorded in the spec and plan. Tests exist.
- **T2-M7 env** — ADDRESSED. `DROPPED_ENV` is matched case-insensitively (gitSource.ts:291-294). The test covers it.
- **T2-M8 dash host** — ADDRESSED. `DASH_HOST_RE` covers https, ssh (with or without `user@`) and `git@` (gitUrl.ts:13). The ssh test rows are present.
- **Spec-audit #117 (never prompt)** — ADDRESSED. The private-https path has an empty helper list, `credential.interactive=false`, `core.askPass=`, `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never` and the askpass variables dropped, with stdin ignored and a hidden window. Git's failures map to a plain in-app message (AUTH_RE). Nothing in this path can open an OS sign-in prompt or a GUI. Tests exist.
- **Minor 5, 6** — ADDRESSED (DESIGN_KEY_RE rejection cases; the NUL separator in `cloneKey`).

## New Breakage in the Fix Diff

None Critical or Important. Minor:

1. Allow-list bypass through `world:map-project` (ipc.ts:318-326). It accepts any absolute root with no forbidden check and no picked check, and `knownFolder` then accepts any registered non-design world. A renderer that is already compromised can map a folder and then Build it there. The home folder, drive roots and userData stay blocked, and the user's ruling says "picked or registered", so this follows the ruling. Optionally run `forbidden()` in map-project.
2. `forbiddenFolder` blocks userData and its children, but not userData's ancestors such as `AppData\Roaming`. 8.3 short names and junctions are not realpath'd. Cosmetic.
3. A timeout edge: if the child timer fires a millisecond before `now() >= deadline`, `timedOut` is false. The user then sees "Couldn't reach that repository: it took too long" and not TIMEOUT_MESSAGE. Copy only.
4. The picked Set is per session. A restart needs a re-pick, or the folder must already be a registered world. Safe by default, and re-picking is the intended flow.

## Fixer's concerns, judged

- **ssh BatchMode not forced** — not load-bearing. Forcing it via `GIT_SSH_COMMAND` would override the user's `core.sshCommand`. The worst case is a wait until the 5-minute deadline with the timeout message, and no GUI can appear, so #117 holds. Minor UX; optionally map an ssh hang to a hint.
- **Minors 3/4/7/8/9 not done** — not release-blocking. The original review put them outside "must fix". Minor 7 (userinfo in https URLs stored and shown in plain text) is the only one with a privacy flavour. firstLine masks it in errors, but sources.json and Recents show it. I recommend a quick follow-up, not a block.
- **Allow-list lasts one session** — acceptable and safe by default. Not load-bearing.

## Out-of-Scope Observations

None.

## Verdict

**Fix round: All findings addressed, no new Critical/Important breakage.** Ready for release; the Minors above can be ledgered.
