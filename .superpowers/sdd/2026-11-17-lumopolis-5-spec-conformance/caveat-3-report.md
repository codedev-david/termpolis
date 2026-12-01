# Caveat 3 report: Lumopolis is easy to find, and maps any folder from where you are

Status: DONE_WITH_CONCERNS (zsh and fish have no `lumopolis` command; see Concerns)

## What changed

One way to open the pane: every opener dispatches `termpolis:openWorld`. With no folder in the detail, the pane follows the active terminal, as before (sidebar, palette "Open Lumopolis", Ctrl+Shift+R). With `{ folder }` (a terminal's globe, the `lumopolis` command, the file tree), the pane opens that folder's project and stays on it. The active terminal never changes. `src/renderer/src/components/World/worldOpen.ts` holds `openLumopolis`, `folderName`, `childFolder` and `useWorldPane`, which App uses for `{show, request}`. A folder request resolves to its git root through WorldView's existing `asProject` path, so it behaves like following a terminal in that folder (P08, F15). A repeat request moves the pane and gives it focus ("brings it forward"). Closing the pane forgets the request.

1. **Labelled sidebar entry.** `LumopolisSidebarEntry.tsx` (components/World) sits under the icon row. It shows the globe and the word "Lumopolis", with a "New" badge until Lumopolis has been opened once.
   - Both flags live in worldSettings: `worldOpened` and `worldHintDismissed` (in the allowlisted patch, preload and types). Neither is in localStorage.
   - Nothing shows until the settings answer, so a returning user never sees the badge flash.
   - WorldView saves `worldOpened: true` on mount and dispatches `termpolis:worldOpened`, so the badge and the hint go at once.
   - The icon-row globe keeps testid `sidebar-open-world` and aria-label "Open Lumopolis". It now calls `openLumopolis()`.
2. **One-time hint.** It sits under the entry with the exact text and an × (aria-label "Dismiss the Lumopolis hint").
   - Dismissing it saves `worldHintDismissed`.
   - It is hidden after it is dismissed or after the first open, and it never returns.
3. **Globe on every terminal.** The globe button sits at the right end of `TerminalStatusBar` (`terminal-open-world-<id>`).
   - Tooltip and aria-label: `Map <folder name> in Lumopolis`. It carries that terminal's cwd in the event.
   - mousedown and click stop propagation, so the pane is not activated.
   - There is no button while the terminal has no cwd, so no dead button.
4. **The `lumopolis` shell command.** It works over a private OSC: `ESC ] 7377 ; lumopolis ; <nonce> ; <absolute path> BEL`.
   - The shell checks the folder first. A missing one prints `lumopolis: no such folder: <arg>` and emits nothing. A relative path is resolved against `$PWD` or `$PWD.Path`.
   - The renderer catches the sequence with an xterm OSC handler (`src/renderer/src/lib/lumopolisOsc.ts`), which also covers the Windows direct-typing path that bypasses main. The sequence is always swallowed, so it never reaches the screen.
   - Sequences in replayed history are ignored, and so is any payload over 4096 characters.
   - Main (`src/main/world/lumopolisOpen.ts`, `world:terminal-open`) accepts a sequence only if all of these hold:
     - its terminal id is one of its own ptys
     - the nonce matches the per-run `TERMPOLIS_LUMOPOLIS_NONCE` (32 hex characters, made once per run and set only in Termpolis's own terminals)
     - the path is absolute, or relative with a known cwd
     - `stat` says the path is a directory
   - Nothing is ever run. The function only uses shell builtins (`printf`/`[ -d ]`, `Test-Path`/`Write-Host`, `if exist`/`echo`), so it starts no process and touches no network.
5. **"Map in Lumopolis" in the file tree.** A file tree exists: ContextPanel's "File Tree" (Ctrl+Shift+E), the cwd's entries.
   - Every folder row has a hover/tab globe button (`context-map-world-<name>`, "Map <name> in Lumopolis").
   - Right-clicking a folder opens a menu with a "Map in Lumopolis" item. The menu closes on Esc, on an outside click, on scroll or on blur.
   - Files get neither.
6. **Help.** The StatusBar help documents the command next to Ctrl+Shift+R (`help-lumopolis-command`). The sidebar list names the terminal globe and the file-tree item.
7. **Kept unchanged:** the palette's "Open Lumopolis", Ctrl+Shift+R, and every existing aria-label and testid.

## Shells

| Shell | How | Verified |
|---|---|---|
| bash (Linux, macOS bash, Git Bash) | Exported function in env `BASH_FUNC_lumopolis%%`. Bash imports it before the rc files run, so a `.bashrc` that replaces `PROMPT_COMMAND` (David's does) cannot remove it. | Real Git Bash through node-pty: `.`, `"sub dir"`, `..` and a path with spaces and `&` emit the right OSC; `nope` and a file print the error line. e2e on Linux CI. |
| PowerShell / pwsh | Function in the dot-sourced integration script (once-only block) | node-pty harness as above; the local e2e (Windows, PowerShell) types `lumopolis` and `lumopolis no-such-dir` |
| cmd | `cmd /k doskey /macrofile=%TERMPOLIS_LUMOPOLIS_MACROS%`, where the env var holds the quoted path to `termpolis-lumopolis.doskey`, written next to the PowerShell script by the same async writer. The macro runs `if exist`/`echo` in two commands (`$T`). | node-pty harness: the same cases |
| zsh, fish | **Not covered.** Termpolis has no integration for either today (no OSC 7 either); adding an rc injection is a larger change. | - |

Integration stays off under the existing disable flag; then no `BASH_FUNC_`, no nonce and no cmd macro are set (tested).

## Edge-matrix rows

- **P08** (opened from a subfolder): a folder request resolves to its git root through `gitFindRoot`, as following does, so a subfolder maps the whole repo and the toolbar names it. The e2e opens terminal B in `<repoB>/pkg`, and `world-project` reads the repo's name.
- **F15** (two subfolders of one repo): both resolve to the same root and so to one world. This is the same code path as P08, and the existing unit tests cover it.
- **M05** (many cwds): each globe carries its own terminal's cwd, and each opens its own repo's world. The e2e maps A from its globe while B is active, then B with `lumopolis`.
- **X06** (`C:\`): the globe on a terminal at `C:\` reads "Map C:\ in Lumopolis" (`folderName` names a drive itself). The request takes the same path as following a terminal at `C:\`: there is no git root, so the pane gets `C:\`, and the projectKey gives "Lumopolis needs a project folder". `worldMapProject` still refuses drive roots, so `C:\` never joins the recent list. The `lumopolis` command at `C:\` is accepted by main (it is a directory) and ends in the same message.
- **M01** (the same world in two panes): unchanged. There is still one pane, and a request for the folder it already shows only focuses it (unit test: the same folder again, no reload).

## Test evidence

- New unit tests:
  - tests/shared/lumopolisCommand.test.ts
  - tests/electron/lumopolisOpen.test.ts. Its rejections cover a missing path, a file, a relative path with no cwd, an over-long payload, a wrong nonce, a foreign terminal and malformed sequences.
  - tests/renderer/lumopolisOsc.test.ts
  - tests/renderer/world/worldOpen.test.tsx
  - tests/renderer/world/LumopolisSidebarEntry.test.tsx (the badge until first open, the hint once, dismissal saved, failures)
- Extended unit tests:
  - WorldView.test.tsx: the request opens the asked project, stays on it through a cd, moves on a new request and focuses the pane; `worldOpened` is saved and the event fires.
  - TerminalStatusBar.test.tsx: dispatches its own cwd, not the active one's; the tooltip names the folder; no globe without a cwd.
  - TerminalPaneCoverage.test.tsx: OSC 7377 opens and is swallowed; a late answer after unmount opens nothing.
  - shellIntegration.test.ts: each shell's text contains `lumopolis`, the exact sequence and the error line.
  - Also updated: terminalSpawnPrep, terminalManager, ContextPanel, StatusBar, Sidebar, worldSettings, worldIpc and mainIpcMemory.
- New e2e: `e2e/lumopolis-openers.spec.ts`, 4 tests, all passed locally on Windows/PowerShell. It covers:
  - the fresh-profile badge and hint
  - a terminal's globe maps that terminal's project while another stays active (checked by the split-view ring)
  - `lumopolis no-such-dir` prints the error and opens nothing
  - `lumopolis` opens the shell's repo, and no part of the sequence is on screen
  - `worldOpened` is saved, and there are no console errors
- Full `vitest run --coverage` (Windows):
  - 28,757 tests passed.
  - Two tests failed, both in mainDisconnectAgentsExit: a 30 s timeout under concurrency, and a second failure that follows from it. The file passes alone, 6/6. It is not a touched file.
  - All files: 99.25 lines, 98.52 branches, 98.93 functions, 99.64 statements. No threshold error.
  - At 100% on all four metrics: components/World/**, src/main/world/**, src/shared/world/**, the world engine, lumopolisOsc.ts, worldOpen.ts and LumopolisSidebarEntry.tsx.
  - ContextPanel rose from 88.88 to 100.
  - These touched files report no uncovered lines: TerminalStatusBar, StatusBar, shellIntegration, terminalSpawnPrep, terminalManager and worldSettings.
- Touched files below a gate, where the uncovered lines are not new:
  - src/main/index.ts (94.8 lines): the new `registerLumopolisIpc` wiring is covered by a new mainIpcMemory test (its own terminal, the nonce, a directory, a file, a missing path, a foreign terminal). The rest of the file's gap was already there.
  - preload index.ts (85.7 branches): lines 26-48 were already uncovered.
  - Sidebar.tsx (line 98) and TerminalPane.tsx (lines 804 and 2231): those lines were already uncovered.
- Local e2e results:
  - lumopolis-openers: 4/4.
  - world-view: 9/9 when run alone. Run together with the other world specs, its test 5 (p95 keystroke echo, 54.8 and 61.6 ms against 50) failed twice; this is the known local flake. lumopolis-sources and world-ask passed in that run.
- The endpointActivityGuard and installer unit tests pass in the full run. The installer-update job runs in CI (test.yml).
- `npm run typecheck` (node, web, test) is clean. eslint: 0 errors; no file gained a warning (the per-file counts on the touched files are the same as before the change).

## Concerns

- ~~**zsh and fish have no `lumopolis` command.**~~ Resolved in fix round 1 (195db39d): zsh and fish now have the integration and the command. See "Fix round 1", I1.
- **The cmd banner.** cmd starts as `/k doskey ...`, which suppresses its banner; the prompt itself is unchanged.
- **The nonce is readable inside the terminal.** A program running in the terminal (an agent too) can read the nonce from the env. The most it can do with it is open the Lumopolis view on a folder that exists.

## Commits and CI

- `37d1b95a` lumopolis: any folder can be mapped from where you are, by a terminal's globe, the lumopolis command or the file tree
  - Tests run 44683189278: every job passed except e2e-full (4) and e2e-windows (4).
  - Both failed on terminal-features test 12. The new sidebar entry and hint moved the terminal list down, so the right-click TabPopover opened with Save below the window's bottom edge. The popover was never clamped to the window.
- `11616a3d` lumopolis: a terminal's settings popover stays inside the window
  - The popover measures itself in a layout effect and is lifted to fit, with an 8 px margin. It also has max-height and overflow auto.
  - Root cause: TabPopover put itself at the anchor's top (`rect.top`) with no clamping. A tab low in the taller sidebar pushed the popover past the bottom of the window, where Playwright reported "element is outside of the viewport". This is a real UX bug as well as a test failure.
  - The new test in tests/components/TabPopover.test.tsx checks two cases:
    - A low anchor lifts the popover to 460 px (768 - 300 - 8).
    - A 200 px window pins it to 8 px.
    - In both, max-height is `calc(100vh - 16px)` and overflow is auto.
  - TabPopover is at 100% on all four metrics, and the existing positioning test still passes.
  - Locally, terminal-features and lumopolis-openers pass together (22/22).

**Final CI: green on 11616a3d.** Tests runs 44686240751 and 44695426876 both succeeded. That includes the installer-update gate, unit tests on Windows, Ubuntu and macOS (endpointActivityGuard among them), and every e2e-full and e2e-windows shard.

## Fix round 1

The review gave spec ✅ and quality ❌ (1 Important, 9 Minor). This round fixes all ten. It also does David's own request, "and lets fix the zsh thing as well" (caveat-3-zsh-brief.md). Every new test was seen failing before its fix.

### I1: zsh and fish get shell integration, including `lumopolis`

**zsh** uses the ZDOTDIR pattern.
- Four files are written under userData, in `termpolis-zsh/`: `.zshenv`, `.zprofile`, `.zshrc` and `.zlogin`. They are written by the same sync and async writers as the PowerShell and cmd files (`integrationFileSet`).
- ZDOTDIR points at that folder. A ZDOTDIR the person already had is passed in `TERMPOLIS_USER_ZDOTDIR`.
- Each file hands ZDOTDIR back to the person's value (or unsets it), runs their own file of the same name at the top level, then takes it back for the next stage.
- Our `.zshrc` restores the person's ZDOTDIR for good before their `.zshrc` runs, so their config and a later `exec zsh` see exactly what they had.
- It then adds a `precmd` OSC 7 hook through `add-zsh-hook`, which falls back to appending to `precmd_functions`. It never overwrites a precmd. It also defines `lumopolis`, the same body as bash, `-h` included.
- macOS's /etc/zshrc sets `HISTFILE=${ZDOTDIR:-$HOME}/.zsh_history` while ZDOTDIR is still ours. Our `.zshrc` moves that HISTFILE back to the person's folder, so history is not split.

**fish** uses `--init-command 'source <file>'`, with the file in userData.
- Why `--init-command` rather than an XDG_DATA_DIRS vendor_conf.d folder:
  - It runs after config.fish, so our `fish_prompt` event handler and `lumopolis` are added on top of the person's prompt rather than under it.
  - Changing XDG_DATA_DIRS would leak into every program the shell starts and change where those programs look for their data.
- The OSC 7 comes from a `--on-event fish_prompt` function. `lumopolis` uses builtins only (`string match`, `test`, `printf`).

**Off switch and fallback.** `integrationDisabled` gives both shells nothing. When a file cannot be written, the shell starts plainly, the same fallback as before.

**Security.** The same nonce env var and the same pty-only check in main as bash. The files use builtins only: no curl, ps, pgrep or any other program.

**The old comment is gone**, and comments that said zsh and fish report no prompts were corrected: mcpServer.ts PROMPT_REPORT, shellAlone.ts, TerminalStatusBar.tsx and shared/accountSwitch.ts.
- The Help line now reads "Works in bash, zsh, fish, Git Bash, PowerShell and cmd".
- No other user doc names the shells: README, DOCUMENTATION.md and the site do not mention the command.

**CI.** test.yml installs zsh and fish on Ubuntu (apt) and fish on macOS (brew), where zsh is built in. On mac and Linux, a missing shell fails the spawn test rather than skipping it.

Tests:
- tests/electron/shellIntegration.test.ts (string tests):
  - the order and contents of the four zsh files: the handback, the source of each person's file, the restore before `.zshrc`, the HISTFILE line, `add-zsh-hook` with the `precmd_functions` fallback, and the exact OSC 7 and OSC 7377;
  - the fish file;
  - `integrationFileSet` on both separators.
- tests/electron/terminalSpawnPrep.test.ts and tests/electron/terminalManager.test.ts: args and env for zsh (`--login`, ZDOTDIR, TERMPOLIS_USER_ZDOTDIR) and fish (`--init-command`). Disabled gives none. A write failure gives a plain shell. A file removed mid-session is written again.
- tests/electron/shellIntegrationSpawn.test.ts (new): spawns a real `zsh -i` and `fish -i` through node-pty with the generated files. It runs `cd /tmp`, `lumopolis`, `lumopolis no-such` and `lumopolis -h`, and asserts the OSC 7, the OSC 7377 with the nonce, the error line, the usage, the person's own startup files running, ZDOTDIR restored and HISTFILE not in our folder.
  - On Windows its 3 tests skip, with the logged reason "zsh and fish are tested on macOS and Linux (Termpolis offers them there)".
  - On CI mac and Linux it asserts the shells are present, so it can never pass green by skipping.

Evidence, from WSL Ubuntu 24.04 with zsh 5.9 and fish 3.7.0, using a Python pty driver that mirrors the spawn test:
- Before the integration ("zsh 0 0", "fish 0 0"): RED, with no OSC 7 and `lumopolis: command not found`.
- `zsh` with no ZDOTDIR of the person's own: GREEN.
  - Their `.zshenv`, `.zprofile`, `.zshrc` and `.zlogin` ran from $HOME, in order.
  - Their own precmd still ran.
  - After start-up: `ZD=[unset] V=[gone] U=[gone]`, and `exec zsh` started with ZDOTDIR unset.
- `zsh` with their own ZDOTDIR: GREEN. All four files ran from it. After start-up `ZD=[.../home/zd]`, and `exec zsh` kept it.
- `fish`: GREEN. config.fish ran, their prompt was kept, and OSC 7, lumopolis, no-such, usage and the BEL refusal all behaved.
- HISTFILE, with a macOS-like line added to /etc/zsh/zshrc:
  - the previous files were RED: `H=[.../data/termpolis-zsh/.zsh_history]`;
  - the new files are GREEN: `H=[.../home/.zsh_history]`, and `H=[.../home/zd/.zsh_history]` with their own ZDOTDIR;
  - /etc/zsh/zshrc was restored afterwards.

### M1: the badge and hint could come back after an open
- `world:settings-get` now awaits `settings.ready()` before answering (src/main/world/ipc.ts), so the first answer is never the not-yet-loaded defaults.
- LumopolisSidebarEntry merges the answer with what it already knows: `opened` stays true if an open landed first.
- Tests:
  - tests/electron/worldIpc.test.ts: "answers only once the settings file has loaded" and "answers an error when loading the settings fails";
  - tests/renderer/world/LumopolisSidebarEntry.test.tsx: "an open before the settings answer stays opened when the (stale) answer lands while mounted". The answer arrives while the component is still mounted.

### M2: a refusal from main was silent. Choice: a toast
- Main marks a refusal the person should read with `show: true`: no such folder, a relative folder with no terminal folder, a Git Bash-only folder, and too many requests.
- Git Bash's `/tmp` and `/usr` get their own line: "lumopolis: /tmp exists only inside Git Bash, so it cannot be mapped. Use a folder on a drive, such as /c/Users."
- Refusals that only a forged request gets stay silent: no terminal, a wrong nonce, the same folder again.
- The renderer shows it in a new `LumopolisNotice` toast. It sits at the bottom right with role=status, has a dismiss button, hides after 8 s, and a newer notice replaces it. App mounts it beside the other banners.
- Why a toast, not a line in the terminal:
  - Text written into xterm from the renderer lands after the prompt the shell has already drawn, so readline's and PSReadLine's idea of the cursor goes wrong.
  - It is also missing from main's copy of the output, so a reload, read_output or the phone would never show it.
- Tests:
  - tests/electron/lumopolisOpen.test.ts: every refusal's `show`, the Git Bash line, and that the silent refusals carry no `show`;
  - tests/renderer/lumopolisOsc.test.ts: a `show` refusal gives a notice, and a quiet one or a failed call gives none;
  - tests/renderer/world/LumopolisNotice.test.tsx;
  - tests/renderer/world/worldOpen.test.tsx (`showLumopolisNotice`);
  - tests/renderer/world/AppWorld.test.tsx: the notice is mounted in App and its Open opens the pane.

### M3: rate limit and focus guard
- Main keeps one limiter per run (`createOpenLimiter` in lumopolisOpen.ts). Per terminal:
  - the same folder again within 3 s (`REPEAT_MS`) is dropped silently;
  - at most 5 opens a minute (`OPEN_LIMIT`); the 6th gets "lumopolis: too many requests from this terminal. Try again in a minute." as a notice;
  - only opens that were answered are counted;
  - the limiter runs after the checks, so a refused request does not use up the allowance.
- Focus: a request from a terminal that is not the active one no longer takes the screen. It shows a notice, "Another terminal asked to map app in Lumopolis.", with an Open button.
- Tests:
  - tests/electron/lumopolisOpen.test.ts: repeat, busy, the window sliding, the default clock, the order inside resolve, and one limiter per registration;
  - tests/renderer/lumopolisOsc.test.ts: an inactive terminal;
  - tests/components/TerminalPaneCoverage.test.tsx: the pane passes `active` from the store, so the active terminal opens and another terminal gets the notice.

### M4: correcting the report about cmd
The first report said cmd needs no extra process. That was wrong.
- `cmd /k doskey /macrofile=...` starts one `doskey.exe` (System32) as each cmd terminal starts. It is benign, and it is not the `lumopolis` macro: the macro itself starts nothing.
- cmd's banner is suppressed. The prompt is unchanged.
- The first `%ERRORLEVEL%` in a new cmd terminal is doskey's 0. `exit` and exit codes are otherwise unaffected.
- A `lumopolis` macro the person defines in their own AutoRun is overridden by ours.
- The macro now clears its variable at the end (`__termpolis_lumo`), so it is no longer left set in the session.

### M5: the cmd macro mapped the wrong folder
The macro was rewritten. It strips quotes from the whole argument, refuses wildcards before resolving, and tests `if exist "%~fI\"`. The generated macro is byte-identical to the m5 version verified in real cmd through node-pty. Results:

| Input | Result |
|---|---|
| no argument | maps the current folder, including a folder named `x (86)` |
| `"sub dir"` and unquoted `sub dir` | maps `sub dir` |
| `nope`, `afile.txt` | `lumopolis: no such folder: ...` |
| `src*`, `sr?`, `*` | no such folder (they no longer map `.`) |
| `"data & co"`, `x (86)`, `..`, `C:\`, `"C:\Program Files (x86)"` | each maps the right folder |
| `-h`, `--help` | usage |

- An unquoted `&` remains a cmd user error, as with any cmd command.
- Covering test: tests/electron/shellIntegration.test.ts (the exact macro text, and the cleared variable).

### M6: bash edge cases
- The pattern is now `/*|[A-Za-z]:[\\/]*`, so `C:foo` is relative.
- A path holding a BEL is refused with the no-such-folder line.
- zsh shares the same body. fish has the same rule.
- Covering test: tests/electron/shellIntegration.test.ts.
- Real Git Bash this round, with the generated function:
  - no argument and `sub dir` map under $PWD;
  - `C:/Windows` and `C:\Windows` are sent as given;
  - `C:foo` prints `lumopolis: no such folder: C:foo`;
  - `nope` prints the error, and `-h` prints the usage.
- Real bash in WSL: a folder whose name holds a BEL exists, and `lumopolis` on it prints `lumopolis: no such folder: a\ab`. `C:x` maps `$PWD/C:x`, which is relative on Linux.

### M7: ContextPanel menu clamp
- The menu measures itself in a layout effect, before paint. It is placed at `max(8, min(x, innerWidth - w - 8))` and the same for y.
- Test: tests/components/ContextPanel.test.tsx, "the menu stays inside the window near the right or bottom edge, and where it was put elsewhere". It covers an edge click (232/262 px in a 400x300 window), a click in the open, and a window narrower than the menu (8 px).

### M8: TabPopover on both axes, and on resize
- `left` is clamped like `top`: `max(8, min(rect.right + 4, innerWidth - width - 8))`.
- The measure runs again on every window `resize` while the popover is open, and the listener is removed when it closes.
- Test: tests/components/TabPopover.test.tsx, "stays inside a narrow window on the right, and is put back inside when the window is resized". After resizing to 400x350 the popover moves to 104/42 px; in a 200 px window, left is 8.

### M9: the small points
- `useWorldPane.toggle` is now a pure `setShow((v) => !v)`. An effect clears the request whenever the pane is closed. Covered by the existing toggle tests in tests/renderer/world/worldOpen.test.tsx, which still pass.
- **OSC 7377 in read_output and the Remote relay: not stripped.** I fed `PS> lumopolis\r\n ESC]7377;lumopolis;<nonce>;C:/repo/. BEL PS>` into terminalOutputBuffer (`npx tsx` scratch script). Both `readOutputTail`, which read_output uses, and `readOutputFrom`, which the relay and swarm use, return the sequence and its nonce unchanged.
  - Impact: low. Any program in that terminal can already read the nonce from its environment. The phone is the person's own paired device over the sealed channel. The nonce is per run.
  - Stripping it would mean changing the shared output buffer that agents and the phone read. That is out of scope for this round, so it is listed as a concern.
- Multiple windows: N/A. The app creates one BrowserWindow (index.ts:816).

### Other change this round
- tests/electron/main-thread-allowlist.json: `ensureIntegrationScript`'s existsSync moved into an `every` callback (one check per zsh file). The entry was split to match, with the same `fallback` tag.

### Commands run and their output
- Targeted tests with coverage (12 test paths, json-summary): 48 files passed and 1 skipped (the spawn test, on Windows); 1143 tests passed and 3 skipped.
  - 100/100/100/100: lumopolisOpen.ts, terminalSpawnPrep.ts, ContextPanel.tsx, TabPopover.tsx, every file in components/World/** (LumopolisNotice.tsx, worldOpen.ts and LumopolisSidebarEntry.tsx included) and lumopolisOsc.ts.
  - src/main/world/ipc.ts is at 100/100/100/100 with tests/electron/world.
  - shellIntegration.ts: 100 lines, statements and functions, and 98.38 branches. The one uncovered branch is the old, unreachable `?? ''` in detectShellKind (line 64).
  - terminalManager.ts: every line changed in this round is covered (checked against the diff hunks in coverage-final.json).
- `npm run typecheck`: exit 0. eslint on every changed or new file: 0 errors. The 50 warnings were all there before.
- Full `npx vitest run` (Windows): 28,796 passed, 42 skipped, 5 failed.
  - mainThreadScan (2): the allowlist entry above, now fixed. After the fix, mainThreadScan and mainDisconnectAgentsExit pass 29/29.
  - mainDisconnectAgentsExit (2) and mainIpcMemory (1): the known concurrency flakes. mainIpcMemory passes alone, 368/368.
- e2e (tw3 swapped in, `npm run build` exit 0, then `npx playwright test e2e/lumopolis-openers.spec.ts e2e/lumopolis-sources.spec.ts e2e/world-ask.spec.ts e2e/world-engine.spec.ts e2e/world-view.spec.ts e2e/world-visual.spec.ts --workers=1`): `46 passed (15.9m)`, `2 skipped`, exit 0. The 2 skips are the existing platform skips: world-ask labelling run on win32, and world-visual on a Node < 22 Electron. tw4.sh restored postcss.config.js, index.css and tailwind.config.js afterwards.

### CI after the fix-round commit (195db39d), and the zsh compinit fix (74c690a8)

**Tests on 195db39d: red on two jobs.**
- unit (ubuntu-latest) had 2 failures: both zsh cases in tests/electron/shellIntegrationSpawn.test.ts. The first prompt never came within 20 s. The terminal showed `zsh compinit: insecure directories, run compaudit for list.\r\nIgnore insecure directories and continue [y] or abort compinit [n]? `.
- unit (windows-latest) had 1 failure: the headroomReminders timing flake ("visitor over rebuild, by attempt: 1.01 1.03 1.03"). That is C4's, and was left alone.
- macOS unit passed, including the real zsh and fish spawn tests, and so did the Ubuntu fish spawn test (fish 4.2.1 on the runner).

**Root cause: the runner's own fpath, not a folder Termpolis creates.**
- compaudit (/usr/share/zsh/functions/Completion/compaudit, lines 117-126 and 155-156) checks only the folders in `$fpath` and their parents: group or world writable, or not owned by root or the user. It never looks at ZDOTDIR, HOME or the dump file's folder.
- Neither the integration files nor the test touch fpath (`grep fpath|compinit|FPATH` over shellIntegration.ts and the spawn test finds nothing), and the test env sets no FPATH.
- Ubuntu's /etc/zsh/zshrc runs compinit unless `skip_global_compinit` is set. It runs after our .zshenv and .zprofile and before our .zshrc, in every zsh, Termpolis or not.
- Reproduced in WSL Ubuntu 24.04 (zsh 5.9) with the pty driver and the integration files freshly generated from source:
  1. fpath secure, integrated: `RESULT GREEN`.
  2. `chmod o+w /usr/local/share/zsh/site-functions` (the first fpath entry, as root), plain zsh with NO Termpolis files: `FAIL: no first prompt OSC 7 b'zsh compinit: insecure directories, run compaudit for list.\r\nIgnore insecure directories and continue [y] or abort compinit [n]? '`, `RESULT RED`. This is the same prompt with no Termpolis involved.
  3. The same, integrated: the same prompt, `RESULT RED`.
  4. The same, integrated, with `skip_global_compinit=1` in the person's own .zshenv: order OK, `RESULT GREEN`.
  5. The same with their own ZDOTDIR: order OK, `RESULT GREEN`.
  6. `chmod o-w` restored it (`drwxr-xr-x root root`), and `compaudit` was then clean (`audit=0`).
- So a real user sees this prompt only on a machine whose fpath is already insecure, and there they see it in every zsh, in any terminal. No product change is warranted.

**Fix (test setup only, 74c690a8):**
- The test person's own `.zshenv` appends `skip_global_compinit=1`, Ubuntu's documented opt-out. Our .zshenv sources the person's file at the top level, so it is set when /etc/zsh/zshrc runs.
- It skips nothing Termpolis does: all four of our files, the handback, the OSC 7, lumopolis and the HISTFILE fix still run and are asserted.
- The CI-only runner check ("zsh and node-pty are on this CI runner", which still fails rather than skips when zsh is missing) now logs `compaudit`'s list, so the CI log names the runner's insecure folder.
- Local: `npx vitest run tests/electron/shellIntegrationSpawn.test.ts` gave 3 skipped (Windows, with the logged reason). eslint clean, `npm run typecheck` exit 0.

**CI on 74c690a8: run 44857527992, conclusion success, 17/17 jobs success.** That covers unit on ubuntu, macos and windows, every e2e-windows and e2e-full shard, e2e-smoke-macos, installer-update, package-verify, relay, mobile and static.
- In unit (ubuntu-latest), the runner check logged `[shellIntegrationSpawn] compaudit on this runner: There are insecure directories: /usr/share/zsh/vendor-completions /usr/share/zsh`. Those are runner image folders in the default fpath, which confirms the root cause.
- Then each passed: ✓ "zsh and node-pty are on this CI runner", ✓ "... (no ZDOTDIR)" 408ms, ✓ "... (their own ZDOTDIR)" 404ms, ✓ "fish and node-pty are on this CI runner", and the fish spawn test.
- macOS unit passed its real zsh and fish spawn tests on both runs.

**Commits in this round (11616a3d..74c690a8):**
- 195db39d `lumopolis: zsh and fish get the lumopolis command, and a refused or background request shows as a short notice` (I1, M1-M3, M5-M9, the M4 report correction, docs and comments, allowlist).
- 74c690a8 `lumopolis: the real zsh spawn test runs unattended on a runner whose own fpath compinit calls insecure` (the CI fix above).
- 7474b0ee, 1f8f4c15, aa015fc6 and 8854d9d1 in that range are design and plan commits from other tracks, not part of this round.

**A note for later, not a defect:** while /etc/zsh/zshrc runs, ZDOTDIR is still ours. So on Ubuntu, the global compinit writes its `.zcompdump` into userData's `termpolis-zsh/` rather than the person's home. It is harmless: the dump is a cache, and a compinit in the person's own .zshrc runs after their ZDOTDIR is restored and uses their own dump. It is recorded here in case someone wonders why the file is there.


## Fix round 2

Range: FIX_BASE 74c690a8. Main had moved to c3da4906 (launch intro) by the time this round landed. Commits ffa99b99, 639025f9, 95d68ea9 and 7a6b2c73 were pushed to origin main. CI: Tests run 44919875247 (head 7a6b2c73) is green on Windows, macOS and Linux, all 17 jobs, on attempt 2. Details under "CI" below.

**1. `builtin` everywhere in the zsh/POSIX body (ffa99b99).**
- `local`, `[`, `printf` and `return` now go through `builtin` in the shared POSIX body. `case` and `[[` are reserved words, so no alias can expand them. The four zsh files end with `builtin true`.
- bash and zsh share the body. `builtin local`, `builtin [`, `builtin printf` and `builtin return` were each checked in bash 5 (Git Bash and WSL) and zsh 5.9.
- Unit test: no bare call is left, and there are exactly 8 `builtin` calls.
- Spawn test: zsh gets a `.zshrc` that aliases printf, local and return. bash gets a `.bash_profile` that defines a `local()` function. The output must never show either.
- Fail first: run against HEAD's shellIntegration under real zsh and bash (WSL pty mirror), it was RED. zsh printed `ALIASED` and broke the function. bash printed `FNHIJACK`. With the change, both are GREEN.

**Found while adding the unicode spawn test, and fixed in the same commit: a data folder with a ß lost all zsh integration.**
- Cause: zsh 5.9 rewrites ZDOTDIR's stored value in place as it opens `$ZDOTDIR/.zshenv` (getsparam_u in sourcehome).
  - So a letter whose UTF-8 has a byte in zsh's meta range comes back with that byte gone. In ß (C3 9F), the 9F is lost.
  - `.zshenv` then remembered a folder that does not exist, and every hand-back pointed nowhere.
  - Verified with `od`: `env FOO=/a/xß` and `ZDOTDIR=… zsh -f` both read back whole. `$ZDOTDIR` as read inside `.zshenv` ends `78 c3`.
- Fix: Termpolis passes its folder again in `TERMPOLIS_ZSH_DIR`, and `.zshenv` reads that (falling back to `$ZDOTDIR`), then unsets it.
- Evidence: the WSL mirror with "Application Support/Termpolis üß" was RED without the variable and GREEN with it, both with and without a ZDOTDIR of the person's own.
- The spawn test now runs both of those cases on CI, and checks `TERMPOLIS_ZSH_DIR` is gone afterwards.

**2. A repeat is no longer silent (639025f9).**
- The same folder from the same terminal within 3 s still opens nothing. Main now answers `{ show: true, folder, error: "lumopolis: <folder> was asked for a moment ago. Open shows it again." }`.
- The renderer shows it as the existing LumopolisNotice, with its Open button for that folder. This is the same flow as "another terminal asked".
- Why a notice rather than re-showing the pane automatically: a looping program can read the nonce, so a repeat inside the 3 s opens nothing by itself. The limiter allows at most one open of a folder every 3 seconds and 5 a minute from a terminal, so a loop asking every second can still reopen a closed pane every 3 s, up to 5 times a minute (corrected in fix round 3). One click on Open gets it back at once.
- Tests:
  - main: `lumopolisOpen.test.ts` covers the limiter and the IPC.
  - renderer: `lumopolisOsc.test.ts` checks that a repeat with a folder gives a notice with that folder and does not open by itself. It failed first.

**3. The shell-only message (639025f9).**
- `gitBashOnly` became `shellOnly`, with the text "lumopolis: <p> exists only inside this shell and has no Windows path, so it cannot be mapped. Use a folder on a drive, such as /c/Users."
- The comments in lumopolisOsc.ts and LumopolisNotice.tsx were reworded to match. No docs or website copy used the old wording.

**4. Integration files written whole (95d68ea9).**
- `writeWholeFile` (async, used by prepareSpawn) and `writeWholeFileSync` (used by the ensureIntegrationScript fallback) cover every integration file: PowerShell, cmd, the four zsh files and fish.
- How each write works:
  - It writes to its own temp name in the same folder: `<file>.<pid>.<n>.<rand>.tmp`.
  - It then renames that over the file.
- When the rename fails:
  - EPERM, EBUSY or EACCES with the old file present: the old file stays and nothing is thrown.
  - Any other error, or nothing there to keep: the write fails, and the existing catch answers null, which means "spawn without integration".
  - The temp file is removed in every case.
- Tests, for both the async and the sync writer:
  - temp name in the same folder, then renamed;
  - EPERM and EBUSY keep the old file;
  - another error fails;
  - a refusal with no old file fails;
  - unique temp names;
  - 24 concurrent prepareSpawn calls over 4 shells, twice, leave every file whole and no temp file.
- The main-thread allowlist gained a `writeWholeFileSync` fallback entry.
- terminalManager's mocked-fs unit tests now stub `renameSync` too.

**5. Space and unicode in the integration folder.**
- `shellIntegrationSpawn.test.ts` runs real zsh and fish with the data folder "Application Support/Termpolis üß". zsh runs it with and without a ZDOTDIR of the person's own.
- New: a real bash `--login` describe, with root `tp bash ü-…` and home `home dir`.
- All three shells also map a folder argument "my folder é" and check the exact OSC.
- The file skips on Windows, so it was run in two places: on CI (macOS and Linux), and before that through the WSL pty mirror (zsh 5.9, fish, bash 5).

**Checks.**
- Covering tests, 231 passed: lumopolisOpen, lumopolisOsc, LumopolisNotice, worldOpen, shellIntegration, terminalSpawnPrep, terminalManager*, mainThreadScan.
- Coverage:

  | File | Lines | Statements | Functions | Branches |
  |---|---|---|---|---|
  | lumopolisOpen.ts | 100 | 100 | 100 | 100 |
  | lumopolisOsc.ts | 100 | 100 | 100 | 100 |
  | terminalSpawnPrep.ts | 100 | 100 | 100 | 100 |
  | shellIntegration.ts | 100 | 100 | 100 | 98.38 |

  - shellIntegration.ts misses one branch: the old `pop()?.… ?? ''` in `detectShellKind`, which is unchanged and cannot be reached.
  - terminalManager.ts: every new line is covered. The file's per-file number is unchanged from HEAD in these tests, and the repo gate is global.
- `npm run typecheck`: exit 0.
- eslint on the touched files: 0 errors, plus 2 warnings that were already in terminalManager.ts.
- Line endings: Python rewrites had turned several LF files into CRLF. Each was put back to HEAD's line ending before commit.

**Left as is.**
- bash's PROMPT_COMMAND still calls plain `printf` for the OSC 7. tests/electron/_realPty.ts and realPtyLoad pin it, and a person's bash function named printf would affect only the folder report, not `lumopolis`. (Fixed in round 3, fe66bcf2.)

**CI.**
- Run 44917471483 (head 95d68ea9): red on unit (ubuntu-latest), in the new bash spawn test.
  - lumopolis printed its sequence whole.
  - The person's planted `local()` function also reached the runner's own prompt hook: newer Ubuntu's systemd OSC 3008 script in /etc/profile.d calls `local`. So "FNHIJACK never appears anywhere" failed.
  - WSL's Ubuntu has no such script, which is why the mirror missed it.
  - Fixed in 7a6b2c73: the function is defined just before one `lumopolis` call whose output goes to a file, and that file must hold exactly the sequence.
  - The mirror, with a stand-in system hook on PROMPT_COMMAND, is RED on the old body (the file holds `FNHIJACK` and a wrong folder) and GREEN on the new one.
- Run 44919875247 (head 7a6b2c73), attempt 1: two failures, neither in code this round touched. Attempt 2 reran the failed jobs, and every job passed.
  - unit (macos-latest): all 29019 tests passed, then Vitest's "1 unhandled error" failed the job. It was `ReferenceError: cancelAnimationFrame is not defined` in `src/renderer/src/lib/outputThrottle.ts:116`: a timer from `tests/renderer/outputThrottle.test.ts` fired after its jsdom environment was torn down.
  - e2e-windows (2): `e2e/lumopolis-private-repos.spec.ts:235` ("a remembered repository whose login is gone shows Sign in needed"). No background update reply reached main within 60 s.
    - The same test failed the same way on c3da4906, the launch-intro commit before this round, and on earlier runs with e2e-windows (2) red. It passed on 95d68ea9.
    - It is a flaky test that predates this round and is not caused by it. The root cause is still open.
- The `No "rmSync" export is defined on the "fs" mock` lines in the unit logs are not new: the green run 44887625648 has the same 39 lines.

## Fix round 3

FIX_BASE 7a6b2c73. Commits d811e7fc (N1, N2, N3) and fe66bcf2 (N6, N7), pushed to main.

**N1. A refused rename on the temp file, and a fresh install (d811e7fc).**
- `writeWholeFile` (terminalSpawnPrep.ts) and `writeWholeFileSync` (terminalManager.ts) retry a rename refused with EPERM, EBUSY or EACCES 4 more times, 50 ms apart, the graceful-fs way (`RENAME_RETRIES`, `RENAME_RETRY_MS`).
- The sync fallback pauses with `Atomics.wait` on a 4-byte SharedArrayBuffer, so it blocks for 200 ms at most. Its main-thread allowlist entry was updated (the calls are now passed by reference, through an injectable io, and the reason names the 200 ms ceiling).
- Removing the temp file is wrapped in try/catch. When the scanner still holds it, the temp file is left and the rename's own error is the one acted on, so the keep branch still runs.
- Still refused after every retry: an old file that is there stays ('kept'). With no old file (a fresh install), the content is written straight to the file ('written'), so the first PowerShell terminal gets `lumopolis` and the folder report.
- Any other failure throws at once with its own error, and the caller still answers null (spawn without integration).

**N2. A kept old file is not recorded as written (d811e7fc).**
- Both `ensureIntegrationScriptAsync` and `ensureIntegrationScript` leave `integrationScriptState` empty for that file after a 'kept'. The path is still returned, so this spawn uses the old copy, and the next spawn writes again.
- `logRenameRefusal` tells the app log once per file per run: "[shell integration] <path> could not be replaced (the rename was refused 5 times; another program has it open). The old copy stays, and the next terminal tries again."

**N3. The temp write is inside the try (d811e7fc).** A temp file cut short (ENOSPC) is removed and the failure reported.

**N6. The limiter comments (fe66bcf2).** lumopolisOpen.ts and lumopolisOsc.ts, and the round-2 line above, now say: at most one open of a folder every 3 seconds and 5 a minute from a terminal. A loop asking every second still reopens a closed pane every 3 s, up to 5 times a minute.

**N7. bash's folder report (fe66bcf2).**
- PROMPT_COMMAND is now `builtin printf ']7;file://%s%s' "${HOSTNAME:-}" "$PWD"`.
- The pins follow the new text: `POSIX_PROMPT_REPORT` in tests/electron/_realPty.ts, realPtyLoad.test.ts, and an exact-text assertion in shellIntegration.test.ts.
- The bash real-shell test defines `alias printf='builtin echo PFALIAS'`, then `printf() { builtin echo PFHIJACK; }`, each on the line that changes folder, and waits for the OSC 7 report of that folder (including the spaced unicode one).

**Failing first.**
- N1, N2 and N3: the new terminalSpawnPrep tests were run against the round-2 logic with only an io adapter added. They were red for:
  - refused N times then success;
  - a refusal on the source with a failing rm;
  - no old file;
  - the temp write cut short;
  - 'kept' not being recorded.
  On the new code all 37 tests pass.
- N7 WSL mirror (bash 5, interactive, PROMPT_COMMAND with an alias and then a function named printf defined before `cd /tmp`): OLD was RED in both cases, NEW GREEN in both. Ubuntu CI ran the real spawn test green.

**Checks.**
- Coverage:
  - terminalSpawnPrep.ts: 100% on all four measures.
  - shellIntegration.ts: 100/100/100 with 98.38% branches; the one branch left is the old unreachable one in detectShellKind (line 65).
  - lumopolisOpen.ts and lumopolisOsc.ts: comment-only changes.
  - terminalManager.ts: every new line and branch covered (the only uncovered lines near it, 601-603, are the old cwd probe).
- Main-thread scan tests: 49 pass.
- Main suites that load these modules: 1311 tests. One concurrent-run failure in mainIpcMemory ("a running world host is told them") passed alone and on HEAD; it is timing, not this change.
- mainIpcTerminal alone: 150 pass.
- `npm run typecheck`: exit 0. eslint: 0 errors (the 2 warnings in terminalManager.ts that were already there).

**CI.** Run 44926355852 (head fe66bcf2): success on attempt 1, all 17 jobs green on Windows, macOS and Ubuntu.
- The private-repos "Sign in needed" e2e did not recur.
- The macOS outputThrottle cancelAnimationFrame error did not recur.


## Fix round 4

FIX_BASE fe66bcf2. Commit c243af16, pushed to main. Covers I1, M2 and M3 from the round-3 re-review.

**I1. No spawn reads an integration file mid-write.**
- A lock for each integration file in the main process (`underIntegrationLock` in terminalSpawnPrep.ts, keyed by the IntegrationFile name, so zsh's four files share one lock). Every spawn comes from this one process, and the single-instance lock turns away a second one, so a promise chain per file is the whole lock.
- `ensureIntegrationScriptAsync` runs its present check and its writes as one job under that lock.
  - A spawn that arrives while a write is in flight waits for it.
  - It counts the file present only after that write has finished and been recorded in `integrationScriptState`.
  - Two prepares can no longer write the same file at once, so neither direct writes nor a rename can land during a direct write.
- The sync fallback (`ensureIntegrationScript`) cannot wait. While a prepare holds the file (`integrationFileBusy`), it returns null, so that terminal opens without integration, as on any other failure. It reads, writes and records nothing. Between async continuations nothing else runs on the main thread, so a sync write can never overlap an async one: an async write is only on the thread pool while its lock is held.
- Fresh install with every rename refused: `writeWholeFile` and `writeWholeFileSync` now write a second fresh temp file and try its rename once, with no pause, before the direct write. The first temp file is often the one the scanner holds.
  - The retry pause is unchanged at 4 × 50 ms = 200 ms at most per file. The second temp adds one immediate try.
  - The direct write is still the last resort, so the first PowerShell terminal of a fresh install still gets `lumopolis` and the folder report. It runs under the lock, and the file did not exist before, so no Termpolis spawn can be reading it.

**M2. A failed temp write is not a refused rename.**
- The temp write and its renames moved into `throughFreshTemp` / `throughFreshTempSync`. A temp write that fails, EPERM and EACCES included, is thrown as that failure.
  - There is no rename, no 'kept', no direct write and no "rename was refused 5 times" log line.
  - The caller answers null, and nothing is recorded.
- The temp file is removed whenever it was not renamed. If its removal is refused, it is left for the sweep below.

**M3. Leftover temp files are swept.**
- `sweepStaleIntegrationTemps(root, now)` runs once per run, started by the first prepare that needs an integration file. It does not hold up that spawn.
- It looks only in the integration files' folders (the data folder and `termpolis-zsh`).
- It removes only names `wholeFileTempName` makes for an integration file in that folder (`<file>.<pid>.<n>.<up to 6 [a-z0-9]>.tmp`), and only ones older than `STALE_TEMP_MS` (60 s), so a write in flight is never touched.
- A file it cannot remove is left for the next run. It never rejects.

**Main-thread allowlist.** The `writeWholeFileSync` entry gained `"throughFreshTempSync":2`, the scanner's count for the new helper, and its reason now names the second temp try. The four sync API references are unchanged.

**Covering tests (tests/electron/terminalSpawnPrep.test.ts). New or changed:**
- `no spawn reads an integration file mid-write`. The interleavings are forced with deferred promises; nothing sleeps.
  - A spawn arriving during a slow direct write does not settle, makes no file call and leaves the state empty until the write finishes. It then answers the path, has seen the whole content, and wrote nothing.
  - Two concurrent fallbacks: at most one direct write at a time, exactly one in total, and the second finds the first finished.
  - A rename during a direct write: the other spawn renames nothing while the write is open, and nothing afterwards.
  - The sync fallback while a prepare holds the file answers null and touches nothing. Once the lock is free, it answers the path and still writes nothing.
  - Async and sync: a temp write refused with EPERM over an old cmd file answers null, makes no rename, records nothing, leaves the old file and logs no "could not be replaced".
- Writer level, for async and sync:
  - On a fresh install with every rename refused: 6 tries (5 on the first temp, 1 on a second), at most 200 ms of pause, the file written, no temp left.
  - The second temp's rename goes through, so the target is never written directly.
  - A temp write failing with EPERM or EACCES rejects with that code, with no rename, no keep and no direct write, with or without an old file.
  - The held-temp test now expects 4 leftovers (the fresh case leaves two temp files).
- `leftover temp files are swept`:
  - Removes the stale ps1, doskey, fish, .zshenv and .zlogin temps.
  - Keeps the file itself, a fresh temp, non-matching names (no pid, letters in the pid, a 11-letter suffix), another program's file, a zsh temp name outside the zsh folder, a fish temp name inside it, and a stale match that cannot be removed (a folder).
  - A missing folder gives nothing and no throw.
  - The first prepare of the run starts the sweep once, and it removed a stale temp planted in the data folder before the first prepare.

**Failing first.** The new tests were run against fe66bcf2's terminalSpawnPrep.ts and terminalManager.ts (test file new, sources at HEAD): `19 failed | 32 passed (51)`. The reasons:
- The mid-write spawn settled early ("expected true to be false").
- Two fallbacks wrote at once ("expected 2 to be 1").
- The rename landed mid-write ("expected true to be false").
- The sync fallback wrote during the async write (got a path, expected null).
- The EPERM temp write was answered as a keep (got a path, expected null).
- The second-temp and M2 writer tests failed.
- The sweep functions did not exist.

With the change: `51 passed (51)`, five runs in a row.

**Commands run and their output.** Each run was preceded by `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER` with `/c/Program Files/Git/cmd` prepended to PATH.
- `npx vitest run tests/electron/terminalSpawnPrep.test.ts`: 51 passed (×5).
- `npx vitest run tests/electron/terminalSpawnPrep.test.ts tests/electron/terminalManager*.test.ts --coverage ...`: 5 files, 148 passed.
  - terminalSpawnPrep.ts: statements 119/119, branches 47/47, functions 25/25 (100% on every measure).
  - terminalManager.ts: every new line, branch and function (606-695 and the import) is covered. The only uncovered lines near them, 601-603, are the old cwd probe.
- `npx vitest run` on mainThreadScan, mainThreadHotPaths, mainThreadTimers, endpointActivityGuard, noMainThreadInstruments and shellIntegration: 103 passed, after the allowlist update. Before it: 1 failed, "MORE ... writeWholeFileSync: throughFreshTempSync x2".
- Main suites, each alone:

  | Suite | Passed |
  |---|---|
  | mainIpcTerminal | 150 |
  | mainProcess | 245 |
  | mainIndexBranchesA | 29 |
  | mainIndexBranchesB | 24 |
  | mainIpcRemaining | 131 |
  | mainIpcSecurity | 105 |

- `npm run typecheck`: exit 0.
- `npx eslint src/main/terminalSpawnPrep.ts src/main/terminalManager.ts tests/electron/terminalSpawnPrep.test.ts`: 0 errors, 2 warnings, both already in terminalManager.ts (`ShellType` unused, one `any`).
- Line endings: terminalSpawnPrep.ts and its test stay CRLF, as in the index. terminalManager.ts and the allowlist stay LF.

**Left as is, and concerns.**
- The sync fallback now opens a terminal without integration when it coincides with a prepare of the same shell's file. Only callers that do not prepare reach it (a test, or a direct spawnTerminal call), and the click, create_terminal and workflow paths all prepare.
- A write that never finished would hold that shell's lock for the run, so later spawns of that shell would wait on it. The writes are to the local data folder, and the retry pauses are bounded.
- If the app is killed during a fresh-install direct write, the next run finds a partial file. It is rewritten through temp-and-rename as usual, but if every rename is refused then too, that partial file is 'kept' for one spawn (and tried again on the next).

**CI.** Commit c243af16, Tests run 44930445183: **failure**, on attempt 1 and again on attempt 2 (the one re-run of the failed job). 16 of the 17 jobs are green on Windows, macOS and Ubuntu. The only red job is e2e-windows (2), and both attempts failed for the same reason:
- `e2e/lumopolis-private-repos.spec.ts:235`, "a remembered repository whose login is gone shows Sign in needed, not a window". Line 247: no background update reply reached main within 60 s. It failed on the first try and the retry, in both attempts.
  - The test opens no terminal and writes no shell integration file. It is the same flake seen on c3da4906 (before any Caveat 3 change) and on 7a6b2c73, and caveat-4-brief.md item 4 tracks it. I did not change it.
  - On this commit it failed every time it ran (4 of 4 tries across the two attempts), against 1 failing attempt in 2 earlier. Caveat 4 should treat it as close to always failing on the Windows runner, not as an occasional flake.
- Flaky, passed on retry: `e2e/git-dot.spec.ts:157` (attempts 1 and 2). It counted 2 repo dots before the cd where 1 was expected, so a dot from an earlier terminal was still showing. Also flaky, passed on retry: `e2e/lumopolis-sources.spec.ts:248` (attempt 2, "Build it opens the agent in the folder").


## Fix round 5

FIX_BASE c243af16. Commit 2649c094, pushed to main. Covers (b) and Minors 1-4 from the round-4 re-review. terminalManager.ts did not change.

**(b) A write that never settles: the wait is time-limited, the job is not.**
- `underIntegrationLock(name, job, onWaitTooLong)` (terminalSpawnPrep.ts, exported for its tests). A spawn that finds the lock free runs at once, with no timer, exactly as before.
- A spawn that has to queue starts a timer of `INTEGRATION_WAIT_MS` (4 s). If its turn has not come by then, it answers null (the terminal opens without integration) and its job is dropped: when its turn comes, it does nothing.
- The lock is **not** freed on timeout. It is freed only when the last queued job settles, so a stuck write that lands late never runs beside another write of that file. The sync fallback still sees `integrationFileBusy` and answers null meanwhile.
- While the running job has outlasted a waiter (`stalled`), a spawn that arrives answers null at once, with no timer, instead of waiting another 4 s. The next turn of the queue (the stuck job has settled) clears it. A spawn already waiting when the stall began keeps its own deadline, and runs normally if the stuck write lands first.
- The timer is started only for a spawn that has to wait, is cleared when its turn starts (`clearTimeout` in `turn`), and is `unref()`'d, so it never slows a normal spawn, never fires once it is not needed and never keeps the app alive.
- **Why 4 s** (in the comment on `INTEGRATION_WAIT_MS`): a normal prepare takes milliseconds. A slow one on a busy laptop with a scanner takes about 2 s (one file call measured at up to 1.5 s, plus at most 200 ms of rename pauses). 4 s lets that finish. A Defender cloud scan of a brand-new .ps1 (tens of seconds) costs each waiting terminal 4 s instead of the whole stall, and terminals restored at start-up wait it out side by side, not in series.
- What is still unbounded: the first spawn's own write (the job holding the lock). That is as it was before round 4. Its caller waits for it, but no other spawn does for more than 4 s.

**Minor 1. A rejecting job cannot poison the lock.** The next job runs on `queue.tail.then(turn, turn)`, and the release is `run.then(release, release)`. A `.finally` would hand the rejection to a promise nobody awaits (an unhandled rejection), so I used the two-handler `then` instead. The rejection reaches only the caller of that job.

**Minor 2. A job queued right behind one that recorded the file does not check it again.**
- The queue carries `recorded`: the path the job just ahead recorded (written, or checked present). A job starting right behind it with the same known path counts the file present without an `fsp.access`.
- Each job clears `recorded` when it starts, and sets it again only if it records the file. A job behind one that failed or kept an old copy therefore checks for itself.
- A prepare on a free lock always checks (the file may have been cleaned up mid-session).
- Restoring N PowerShell terminals now makes one access check, not N in a row.

**Minor 3.** A test now shows that a prepare that answered null frees the lock: the sync fallback is not turned away and writes the file.

**Minor 4. Doc drift.**
- The allowlist reasons for `ensureIntegrationScript`, `ensureIntegrationScript > every` and `writeWholeFileSync` now say "a caller that did not prepare (a test, or a spawner wired without a prepare); the click, create_terminal and workflow paths use prepareSpawn()". Workflows prepare (index.ts:5468/5483 → adapters.ts).
- The terminalSpawnPrep.ts header and the test title that said "(a workflow step, a test)" were corrected the same way.

**Tests (tests/electron/terminalSpawnPrep.test.ts, new describe "a write that never settles does not hold up later spawns").** They use vitest's fake clock (`setTimeout`/`clearTimeout` only) and deferred promises. Nothing sleeps.
1. *Waits at most INTEGRATION_WAIT_MS behind a stuck write.*
   - A's temp write never comes back until the test releases it. A started no timer.
   - B queues. C queues 1 s before B's deadline. At WAIT − 1 ms B has not settled; at WAIT it answers null and touched nothing. The lock is still held.
   - D arrives during the stall: null at once, with no new timer (timer count 1, C's). The sync fallback answers null. Neither touched anything.
   - The stuck write lands. A answers the path. C, still in its wait, runs normally, answers the path and writes nothing (it took A's word). Its timer was cleared (timer count 0).
   - The lock is freed, and the next spawn works normally.
2. *The stuck write landing late overlaps no other write.*
   - A is on a fresh install where every rename is refused. Its direct write stops half-way, then fails.
   - During the stall, B times out, C answers at once and the sync fallback answers null. Nobody but A wrote.
   - A answers null and records nothing. E and F then run back to back: E writes, F finds E's finished file. At most one writer was active at any time, and the file is whole.
3. *A rejecting job does not poison the lock.* A first job that rejects is followed by a second that still runs. The lock is freed, a rejecting job alone frees it too, and no rejection is left unhandled.
4. *Minor 2.* Six concurrent prepares of a recorded, present file make one `fs.promises.access` call. Alone on a free lock, a prepare checks again (2). Behind a job that failed, the next one checks for itself (4) and writes the file.
5. *Minor 3.* An async prepare that fails answers null. `integrationFileBusy` is false, and the sync fallback writes the file.

**Failing first.**
- I left the sources at c243af16 and added only `export` on `underIntegrationLock`, a 4 000 `INTEGRATION_WAIT_MS` constant and an ignored third parameter. Then I ran the new test file: `Tests 5 failed | 51 passed (56)`, `Errors 2 errors` (two unhandled rejections, "boom").
  - Test 1 timed out: B waited forever behind the stuck write. That stuck write then held the lock for the rest of the file, so test 4 and the sweep test also timed out in that run.
  - Test 3 failed with "boom": the second job was skipped and its caller got the first job's rejection. The cleanup chain's rejection was unhandled.
- Run alone (`-t`, 8 s timeout):
  - Test 2 timed out (C/E waited behind the stuck write forever).
  - Test 4: `AssertionError: expected "access" to be called 1 times, but got 6 times`.
  - Test 5 passed. It is the missing test Minor 3 asked for, not a bug.
- With the change: `56 passed (56)`, five runs in a row.

**Commands run and their output.** Each run was preceded by `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER` with `/c/Program Files/Git/cmd` prepended to PATH.
- `npx vitest run tests/electron/terminalSpawnPrep.test.ts`: 56 passed (×5).
- `npx vitest run tests/electron/terminalSpawnPrep.test.ts tests/electron/terminalManager*.test.ts --coverage ...` (json-summary): 5 files, 153 passed. terminalSpawnPrep.ts: lines 109/109, statements 145/145, functions 29/29, branches 57/57 (100% on every measure). terminalManager.ts has no new lines.
- `npx vitest run` on mainThreadScan, mainThreadHotPaths, mainThreadTimers, endpointActivityGuard, noMainThreadInstruments, shellIntegration and shellIntegrationSpawn: 6 files passed and 1 skipped; 103 tests passed and 7 skipped (the skipped file is the real-shell spawn suite, which does not run on this box).
- Workflow, mcpServer, adapters and realPty suites: 21 files, 671 passed.
- Main suites, each alone:

  | Suite | Passed |
  |---|---|
  | mainIpcTerminal | 150 (twice) |
  | mainProcess | 245 |
  | mainIndexBranchesA | 29 |
  | mainIndexBranchesB | 24 |
  | mainIpcRemaining | 131 |
  | mainIpcSecurity | 105 |

- `npm run typecheck`: exit 0.
- `npx eslint src/main/terminalSpawnPrep.ts src/main/terminalManager.ts tests/electron/terminalSpawnPrep.test.ts`: 0 errors, 2 warnings, both already in terminalManager.ts.
- Line endings: terminalSpawnPrep.ts and its test stay CRLF, as in the index (every line CRLF, checked byte by byte). The allowlist stays LF. The commit message is LF.

**Left as is, and concerns.**
- The job holding the lock is still unbounded for its own caller. If the first PowerShell spawn's write hangs, that one terminal waits for it, as before round 4. Every other spawn of that shell answers null within 4 s, or at once during a stall.
- The test does not assert `unref()` directly (the fake clock's timer objects carry it). It does assert that the timer is cleared on its turn and that no timer exists on a free lock.

**CI.** Tests run 44936447202 on 2649c094: `gh run watch 44936447202 --exit-status` then `gh run view 44936447202 --json conclusion,jobs`. Conclusion: success. All 18 jobs passed: relay, static, mobile, installer-update, package-verify, e2e-smoke-macos, unit on ubuntu, windows and macos, e2e-full 1-4, e2e-windows 1-4. The known e2e/lumopolis-private-repos.spec.ts:235 failure (Caveat 4) did not show up in e2e-windows (2) this run. Nothing was re-run.
