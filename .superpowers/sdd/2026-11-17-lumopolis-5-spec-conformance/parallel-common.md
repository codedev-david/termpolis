# Parallel work packages: common rules (binding for every WP agent)

This is Lumopolis, the 2.0 headline feature of Termpolis: a 3D world view of a codebase, with embedded AI. David's bar: "enterprise quality with no bug". Correct beats fast, and the first-run impression is everything.

Several agents are working at the same time, each in its own git worktree on its own local branch, cut from main at 9dc50530. The controller lands each branch on main by rebase, after review.

## Read first
- `C:\Users\DavidEngelhart\repos\termpolis\.superpowers\sdd\2026-11-17-lumopolis-5-spec-conformance\edge-matrix.md`:
  - your WP's item under "## Work packages";
  - every scenario row your WP names;
  - "## Scenario fixture set". Most fixtures already exist in `tests/e2e/fixtures/worldScenarios.ts`; reuse them.
- `C:\Users\DavidEngelhart\repos\termpolis\.superpowers\sdd\2026-11-17-lumopolis-5-spec-conformance\global-constraints.md`.
- The spec: `docs/superpowers/specs/2026-11-15-world-view-design.md`, the sections that touch your WP.
- Before re-deriving anything, call the termpolis `memory_search` MCP tool. For code structure, use `code_explore` / `code_callers` / `code_impact`.

## The other agents (avoid their files; if you must touch one, keep it minimal and name it in your report)

| WP | Branch | Area |
|---|---|---|
| WP4a | t5/wp4a | first-map speed: `fileSnapshot.ts`, `compile.ts` read paths, `worldHost.ts`, `worldClient.ts`, `askRunner.ts`, small WorldView edits |
| WP2 | t7/wp2 | renderer: `threeRenderer.ts`, `createWorldViewer.ts`, `fallback2d.ts` |
| WP3 | t6/wp3 | store and registry: `sources.ts`, `worldStore.ts`, `validate.ts` |
| WP5 | t8/wp5 | ids and keys: `group.ts` slug/uniqueIds, `compile.ts:308-340` externals, `projectKey.ts`, `folderSafety.ts` folderKey, `rootIgnore` case folding |
| WP7 | t9/wp7 | lines for more languages: `group.ts` EXTS/resolveImport, `compile.ts` import scan |
| WPS | main | git safety: `gitSafety.ts`, `gitCommand.ts`, `gitCache.ts`, the index.ts git sites |

## Code rules
- **Wording:** no new or changed user-facing wording ships without David's sign-off. Reuse existing strings where you can. List every new or changed string in your report as old → new, with the reason.
- **Coverage and checks:**
  - Lumopolis files (`src/main/world/**`, `src/renderer/src/world/**`, `src/renderer/src/components/world/**`, `src/shared/world/**`) and codeIngest.ts stay at 100% unit coverage.
  - Repo gates are 97/96/95/96 and are never lowered.
  - tsc is clean, and eslint shows 0 errors.
- **JavaScript target:** the renderer and the exported page are ES2020: no `.at`, no `findLast`, no `replaceAll` on strings.
- **Main process:**
  - Main-process work is fully async; execFile and spawn are only half async.
  - Never `readFileSync(…,'utf8')` on anything unbounded (the >512 MiB fatal). Use the existing byte readers.
- **Git:** every git call goes through the shared builders in `gitCommand.ts` / `gitSafety.ts`.
- **Gates:**
  - No new MCP tools, and no changes to MCP tool descriptions.
  - Keep the endpointActivityGuard, installer-update and mainThreadScan gates green.
  - Never set no-sandbox from JS.

## Monitored corporate laptop (an employer EDR watches every command)
- Never run process or network enumeration: tasklist, Get-Process, wmic, Get-CimInstance Win32_Process, pgrep, ps listings, netstat, Get-NetTCPConnection. Do not do it in code, in tests, or in your own shell.
- Never put credential-like words (password, secret, token, oauth, credential, cmdkey, keyring) in shell commands or grep patterns. Use the Read tool on specific files instead.
- Never set CI=true. Never npm install.

## Worktree
- node_modules is a junction into the main repo. Never delete it, never `git clean -x`, and never `Remove-Item -Recurse` near it.

## Tests
- **Vitest:** first `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`. Run the main* suites alone (never concurrently with another main* suite).
  - Other agents share this laptop. Run focused files while you iterate.
  - Run the full unit suite with coverage once at the end, with `--maxWorkers=4` to keep the machine usable.
- **e2e:** this laptop runs ONE e2e at a time, for all agents, and the full world e2e takes over an hour. So:
  - Run only the specs your WP touches or adds, filtered with `-g` where you can. Never run the whole e2e directory. The controller and CI run the full suite after landing.
  - Builds need the Tailwind 3 stand-in. Run `bash C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/6355b06f-46c4-49bb-9195-9ad9d43ad305/scratchpad/tw3-<wp>.sh` before building, and `tw4-<wp>.sh` after, where `<wp>` is your worktree suffix (wp2, wp3, wp5 or wp7).
  - Build and run under the shared lock, in ONE foreground command, and release it even on failure: `until mkdir /c/Users/DavidEngelhart/repos/termpolis-e2e.lock 2>/dev/null; do sleep 60; done; <build and run>; rmdir /c/Users/DavidEngelhart/repos/termpolis-e2e.lock`. Never remove a lock you did not take.
  - A timing failure in a test that does not touch your code is probably load. Re-run it alone once before you conclude anything, and report it.

## Commits
- Commit on YOUR branch only. Do not push, and do not touch main or other worktrees.
- Stage by explicit path. Never `git add -f`.
- NEVER commit postcss.config.js, src/renderer/src/index.css, tailwind.config.js, film-bugs-report.md or `.superpowers/`.
- Use `git commit -F <file>`.
  - The message is "lumopolis: <one plain sentence saying what changed and why>".
  - It ends with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  - LF line endings.

## Scope
- Do not dispatch subagents. Review comes from the controller.
- Stay inside your WP. If you find a real bug outside it, write it in the report; do not fix it.

## Report
Write the report at the path your dispatch names. Include:
- the changes, by file;
- every scenario row, with its new state;
- Rulings, as "Ruling: what — why — cost if wrong";
- the tests, with commands and counts;
- the wording list;
- your concerns.

Return only: status, commits, a one-line test summary, and concerns.

## NEVER use git stash (added 2026-11-23 23:40)
The stash list is SHARED by every worktree of this repo. A `git stash pop` in one worktree can pop another agent's stash (it happened: the WP-SHELL fixer popped WP2's createWorldViewer stash). To prove a test fails without your fix, copy the file aside (cp to your scratch dir) or use `git diff > file` + `git checkout -- <file>` + `git apply file`. Never `git stash`, `stash pop`, `stash drop` or `stash clear`.

## Laptop load rule (2026-11-24 02:20)
Several agents ran full vitest suites at the same time, so the laptop timed out in tests that pass alone. From now on:
- On the laptop, run only your covering tests (the files your change touches plus their direct suites) and coverage on your changed files. Never run the full `vitest run` here.
- Run e2e/Electron specs on the laptop only when your brief requires them, and only the specs you touch.
- The controller runs the full suite once per landing batch, on david-linux, and CI covers Windows and macOS.
