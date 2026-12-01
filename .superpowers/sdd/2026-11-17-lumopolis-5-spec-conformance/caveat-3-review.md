# Caveat 3 review: Lumopolis is easy to find (37d1b95a, 11616a3d)

Reviewer: read-only task reviewer, 2026-11-20. Inputs: caveat-3-brief.md, caveat-3-report.md, review-c3-69685200..11616a3d.diff, plus the full repo files at HEAD where noted. Nothing was built, run or edited. CI and coverage claims come from the report and were not re-run.

## Verdict 1: spec compliance: ✅ (one requirement met only for the shells Termpolis integrates, see I1)

| # | Requirement | Verdict | Evidence |
|---|---|---|---|
| 1 | Labelled sidebar entry: globe and word, New badge until first open, icon kept, opens on active terminal, flag in the settings store | ✅ | `LumopolisSidebarEntry.tsx` (globe, "Lumopolis", `sidebar-lumopolis-new`), `openLumopolis()` with no folder follows the active terminal. `worldOpened` lives in `worldSettings.ts` (literal-true allowlist in `world/ipc.ts`). The old `sidebar-open-world` icon keeps its testid and aria-label. |
| 2 | Globe on every terminal pane: maps that terminal's live cwd, tooltip `Map <folder> in Lumopolis`, brings the pane forward, does not change the active terminal | ✅ | `TerminalStatusBar.tsx` globe `terminal-open-world-<id>`, title and aria-label `Map ${folderName(cwd)} in Lumopolis`. `TerminalPane.tsx:2858` passes `parsedCwd \|\| cwd`, which the prompt parser and OSC 7 / 9;9 keep current, so it follows `cd`. The folder goes in the `termpolis:openWorld` detail; `useWorldPane` bumps `seq`; WorldView focuses the dialog on a new seq. The e2e checks that the active ring stays on B while A's globe maps A. |
| 3 | `lumopolis` command for every integrated shell; private OSC; nonce; main validates and runs nothing; stripped; error line from the shell; help documented | ✅ for bash, Git Bash, PowerShell, cmd. zsh and fish: not integrated (see below and I1) | `shellIntegration.ts:228` confirms zsh and fish get no integration at all (no PROMPT hook, no OSC 7), and `mcpServer.ts:832-835` says the same, so "every shell Termpolis integrates" is met. The OSC is recognised in the renderer's xterm parser, not in main. Main checks that the terminal id is one it spawned, that the 128-bit nonce matches this run, that the path is full or resolvable, and that it is a directory (`lumopolisOpen.ts`). It never executes anything. This is the same posture as OSC 7 / 9;9, which are also parsed in the renderer, so I accept the deviation from "main recognises". The handler always returns true, so the sequence never paints. The error line comes from each shell function before anything is emitted. The help is at `StatusBar.tsx:413` (`help-lumopolis-command`). |
| 4 | File tree "Map in Lumopolis" on folders | ✅ | `ContextPanel.tsx`: a hover/focus globe on folder rows (`context-map-world-<name>`) and a right-click menu that maps `childFolder(cwd, name)`. Files get neither. |
| 5 | One-time hint, exact text, gone after dismissal or first open, persisted | ✅ | `LUMOPOLIS_HINT` matches the brief byte for byte. Hidden by `worldHintDismissed` or `worldOpened`, both in worldSettings. Stale-state edge case in M1. |
| 6 | aria-labels and test ids kept; palette entry and Ctrl+Shift+R unchanged | ✅ | The Sidebar icon keeps its testid and aria-label. `App.tsx` Ctrl+Shift+R calls `toggleWorld`, which keeps the old toggle behaviour. The palette's `show_world` still opens the pane. |

Brief test list:

| Test | Verdict | Where |
|---|---|---|
| Sidebar: entry renders and opens; badge until first open; hint once, then never | ✅ | `LumopolisSidebarEntry.test.tsx` (7 tests), `Sidebar.test.tsx`, e2e test 1-2 |
| Terminal globe: uses that terminal's cwd, not the active one's; tooltip names the folder | ✅ | `TerminalStatusBar.test.tsx:2835`, e2e test 2 |
| OSC: valid opens the resolved folder; stripped; missing path, file, relative without cwd and over-long rejected; malformed ignored | ✅ | `lumopolisOpen.test.ts`, `lumopolisCommand.test.ts`, `lumopolisOsc.test.ts`, `TerminalPaneCoverage.test.tsx:2757` |
| Shell functions: each shell's text contains `lumopolis` and emits the exact sequence | ✅ (bash, PowerShell, cmd) | `shellIntegration.test.ts:3217-3247`, including "no version starts a program or reaches the network" |
| e2e: typing `lumopolis` opens that folder; a terminal's globe opens that terminal's folder | ✅ | `e2e/lumopolis-openers.spec.ts`. It proves which folder opened: the two repos hold identical files and differ only in basename, `world-project` must equal that basename, and B is opened from `<repoB>/pkg` so the git-root resolution is proven too. The e2e runs PowerShell on Windows and bash on Linux; cmd is covered only by unit tests and the report's node-pty harness. |

Test weakening: none found. TabPopover.test.tsx's 373-line diff is a whole-file rewrite (line endings). All 19 old tests are present with identical assertions, including `top 100px / left 204px`, and one test was added. The removed `needsScriptFile` and `cmd.exe launches with no args` assertions were changed to the new behaviour (cmd now has a file and args) and they gained checks. worldSettings.test.ts changes only add the two new fields to the expected objects.

⚠️ Cannot verify from diff: the coverage numbers (Lumopolis files at 100%; index.ts at 94.8 lines and preload at 85.7 branches said to be unchanged from before), tsc and eslint, and green CI on 11616a3d. The report gives run ids 44686240751 and 44695426876.

## Verdict 2: code quality: ❌ (one Important finding to settle before 2.0 ships)

Counts: Critical 0, Important 1, Minor 9.

### Important

**I1. On macOS (zsh, the default) and on fish, the hint and help tell the user to type a command that does not exist.**
- Where: `LumopolisSidebarEntry.tsx:9` (hint: "...or type lumopolis.") and `StatusBar.tsx:413` (help); `shellIntegration.ts:228` (zsh and fish not integrated).
- Failure: a Mac user on a fresh 2.0 install sees the New hint, types `lumopolis`, and gets `zsh: command not found: lumopolis`. The help lists the shells it works in, but the hint does not, and the hint is the first thing a new user reads. This breaks the owner's rule against copy that misstates what happens, on the platform where first impressions matter most (memory: "release correct, not fast; first-run impression is everything").
- Fix, best first:
  - (a) Integrate both shells without touching the user's files:
    - fish takes `--init-command 'function lumopolis ... end'` on argv, so no file is needed at all.
    - zsh gets a Termpolis-owned `ZDOTDIR` under userData, the way VS Code does it. Its `.zshenv` restores the user's own `ZDOTDIR` and sources their real `.zshenv`, then defines `lumopolis`. The same hook could add OSC 7 to zsh as a bonus.
  - (b) If 2.0 must ship first, make the hint shell-aware. The brief fixes the hint text, so that needs David's sign-off: drop "or type lumopolis" when the active terminal is zsh or fish. Also add "not yet zsh or fish" to the help.

### Minor

**M1. The sidebar badge and hint can come back after an open in the same session.**
- Where: `LumopolisSidebarEntry.tsx:19`, `world/ipc.ts:238`.
- Two triggers:
  - `world:settings-get` returns `settings.get()` without awaiting `ready()`, so a get that lands before the file has loaded answers with the defaults (false, false). A returning user would then see the badge flash, and it would stay for the session.
  - A get answer that arrives after `WORLD_OPENED_EVENT` replaces `opened: true` with the stale `false`.
- Both are unlikely, because main starts `ready()` at module load and WorldView is a lazy chunk. But the test at diff line 3755 ("an open ... before the settings answer still hides what it should") unmounts before answering, so it never exercises that race.
- Fix: `await settings.ready()` in the get handler. In the component, merge instead of replacing: `opened: res.data.worldOpened || !!f?.opened`, `dismissed: res.data.worldHintDismissed || !!f?.dismissed`. Make the test answer while mounted.

**M2. When main refuses a request, nothing happens and nothing is said.**
- Where: `lumopolisOsc.ts` (refusals ignored); `lumopolisOpen.ts` (NEEDS_FULL_PATH, noSuchFolder strings are built but never shown).
- Failure: in Git Bash, `lumopolis /tmp` (or `/usr`) passes the shell's `-d` test. Main then refuses it as a rooted MSYS-only path, and the command silently does nothing. The same happens for a Linux folder whose name is not valid UTF-8 (it decodes to U+FFFD, so stat fails).
- Fix: on `!res.success`, write main's message to the terminal as a local line, for example `term.write('\r\n' + msg + '\r\n')`. Alternatively, the bash function could refuse `/` paths outside `/[a-z]/` under MSYS.

**M3. A forged request has no rate limit and no focus guard.**
- Where: `lumopolisOpen.ts` / `lumopolisOsc.ts`.
- Who can forge one: the nonce sits in every child's environment. That means any program run in the terminal can forge the sequence: AI agents, npm lifecycle scripts, anything that runs `env`. A `cat`'ed README or a crafted log cannot, because it does not know the nonce, and a wrong nonce is swallowed and ignored.
- Worst case: a looping process opens Lumopolis on arbitrary directories over and over. Each open steals focus and starts a map, `gh` CI lookups (`worldCiResults` on by default) and AI labelling, which spends the user's tokens and sends file names to their provider.
- This is not privilege escalation: such a process already runs as the user and could run those tools itself. It is a usability DoS.
- Fix: drop a request whose folder equals the one already shown within ~2 s, and ignore more than N per minute per terminal. Optionally, do not steal focus when the requesting terminal is not the active one.

**M4. The report says cmd needs no extra process at start; `cmd /k doskey` does start `doskey.exe`.**
- Where: `shellIntegration.ts:177`.
- What changes:
  - Every cmd terminal now starts one System32 child process (`doskey.exe`). This is benign and is not the shell function, so the EDR rule still holds, but the report should say so.
  - The banner is suppressed. That is cosmetic: the prompt is unchanged. `exit` and exit codes are unaffected, and the first `%ERRORLEVEL%` comes from doskey (0).
  - A user's own AutoRun `lumopolis` macro is overridden. That is unlikely to matter.
  - The macro leaves `__termpolis_lumo` set in the session.
- Fix: correct the report. Optionally clear the variable at the end of the macro (`$T@set "__termpolis_lumo="`).

**M5. The cmd macro silently maps the wrong folder for some arguments.**
- Where: `CMD_LUMOPOLIS_MACROS`.
- Failure:
  - `for %I in (. $*)` treats `*` and `?` as file globs that match files only, so `lumopolis src*` matches nothing and maps `.` with no error.
  - An unquoted `lumopolis my folder` maps `folder`. The error line echoes all of `$*`.
- Fix: test the raw `$1` with `if exist "$1\"` before the `for`, or document "quote paths with spaces". This is the same as the PowerShell function's behaviour for a missing path.

**M6. Edge cases in the bash function.**
- Where: `BASH_LUMOPOLIS_FUNCTION`.
- Failure:
  - `C:foo` (drive-relative) matches `[A-Za-z]:*` and is sent as if it were full. Main then rejects it silently (see M2).
  - On Linux, a folder name containing BEL ends the OSC early, so the rest of the path paints on screen.
- Fix: match `[A-Za-z]:[\\/]*` only, and refuse a path containing `$'\a'` with the no-such-folder line.

**M7. The ContextPanel right-click menu is placed at clientX/clientY without clamping.**
- Where: `ContextPanel.tsx` (menu style).
- Failure: right-clicking a folder near the bottom or right edge of a small window puts "Map in Lumopolis" partly off-screen.
- Fix: the same clamp as TabPopover: `min(y, innerHeight - h - 8)`, `min(x, innerWidth - w - 8)`, measured in a layout effect.

**M8. The TabPopover fix (11616a3d) clamps the top once, on the anchor, and never clamps left.**
- Where: `TabPopover.tsx:39-44`.
- What works: at small heights it is correct. With `maxHeight: calc(100vh - 16px)` plus `overflowY: auto`, the measured height is at most innerHeight-16, so top resolves to 8 and the content scrolls.
- Failure:
  - Resizing the window while the popover is open does not re-clamp it.
  - In a window narrower than the sidebar plus about 292 px, the 288 px popover overflows on the right.
- Fix: re-run the measure on `resize`, and clamp `left` to `innerWidth - width - 8`.

**M9. Small internal points.**
- `useWorldPane.toggle` calls `setRequest` inside the `setShow` updater. Updaters should be pure, and StrictMode double-invokes them. It is harmless here because the call is idempotent, but lift it out.
- Main does not strip the OSC, so the nonce sits in main's raw output ring. It is per run and cleared on restart. ⚠️ Cannot verify from diff whether `read_output` or the Remote relay strip unknown OSC: `terminalOutputBuffer.ts`'s escape state machine suggests they do.
- Multiple windows: not applicable. The app creates one `BrowserWindow` (`index.ts:816`), so the window events cannot miss a second window.

## Answers to the implementer's concerns

1. **zsh and fish.** Confirmed. `shellIntegration.ts:228` gives them nothing (no PROMPT hook, no OSC 7, no function), `mcpServer.ts:833` agrees, and `terminalManager.ts:622` only adds `--login`. The concern is real and is I1. The reason given for skipping zsh ("integrating means writing real files in the user's world") does not apply to a Termpolis-owned `ZDOTDIR` under userData. fish needs no file at all (`--init-command`).
2. **cmd `/k doskey`.** The hidden banner does not matter. `exit` and exit codes are unchanged, and the first ERRORLEVEL is doskey's 0. The one inaccuracy is that it does start `doskey.exe` (M4). ⚠️ Cannot verify from diff that `$T` re-parses `%__termpolis_lumo%` per command in a real cmd. The report's node-pty harness says it does, and the e2e does not run cmd.
3. **Nonce readable from env.**
   - A crafted file that is `cat`'ed cannot forge the sequence, because it does not know the per-run 128-bit nonce, and a wrong nonce is swallowed and ignored.
   - A program running in the terminal can read the nonce and forge requests. The worst case is repeated focus-stealing opens of arbitrary directories, each starting a map, `gh` CI lookups and AI labelling on the user's tokens (M3). It never runs anything the user did not already allow, and gives no capability that program lacked, so it is a nuisance, not an exploit.
   - Replayed history cannot re-trigger an open: it is ignored while `historyParses.count > 0`.

## Other checks

- **OSC parser:**
  - Split chunks: xterm reassembles the OSC before calling the handler.
  - Payload length: capped at 4096 in the renderer and again in `parseLumopolisPayload`. xterm buffers up to its own 10 MB OSC limit first, which is standard.
  - Control characters are rejected and `;` inside a path is kept.
  - Windows paths: drive and UNC are accepted. A drive root works (`folderName` gives `C:\`).
  - `~` is expanded by main and by bash before the call; PowerShell resolves it itself.
  - Relative paths: the shells always send full paths. Main resolves a relative one against the renderer-supplied cwd, and refuses it when there is none.
  - Symlinks are followed by `stat` and mapped under the link's own path, which is acceptable.
- **ReDoS and buffering:** none. The regexes are anchored with no nested quantifiers (`NONCE_RE`, the control-character class, `isFull`), and each request is one bounded IPC.
- **First-launch races:** M1. The globe is hidden until a cwd exists.
- **EDR:** the bash and PowerShell functions use built-ins and .NET only; cmd uses `for`, `if exist`, `set /p` and `echo`. No network. The unit test asserts this. The cmd launch's `doskey.exe` is noted in M4.
- **ES2020 / no-sandbox:** no `.at()` in the new renderer code. `--no-sandbox` appears only as a Linux e2e launch argument, never set from JS.
