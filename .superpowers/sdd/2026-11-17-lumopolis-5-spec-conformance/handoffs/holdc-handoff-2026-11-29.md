# Handoff for holdc (predecessor agent log, extracted 2026-11-29 after the account limit)

## Latest compaction summary

This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.

<system-reminder>
<tools-used-before-summary>Bash, Edit, Glob, Grep, Monitor, PowerShell, Read, SendMessage, TaskStop, ToolSearch, WebFetch, Write, mcp__termpolis__linked_machines, mcp__termpolis__memory_search, mcp__termpolis__retrieve_full</tools-used-before-summary>
</system-reminder>
Summary:
1. Primary Request and Intent

**Task: HOLD-C R8, from the coordinator agent "main".**
- Worktree: `C:\Users\DavidEngelhart\repos\termpolis-holdb`, branch t91/holdc.
- Push with `git push origin t91/holdc:batch/holdc`, never to main.
- Base: 39ca66b9 (R7), green on CI. The worktree is still clean at 39ca66b9.

**Coordinator instruction (verbatim):**
"Codex R6 on 39ca66b9 is a HOLD: 5 High and 1 Medium. The findings are in holdc-codex-review.md "## Round 6". My ruling is in signoff-decisions.md "## HOLD-C R8 convergence ruling … H8-1..H8-6"; read both. In short:
- H8-1: both OS brackets name the SAME single proven pid and no other possible reader (Unix: the foreground pgrp is that pid's own group; Windows: the console holds only the shell, the pid and its descendants). Use only the OS sources you already use: no new enumeration and no command-line reads.
- H8-2: the launch-proof window closes at the first verified prompt after the launch Enter, or at the deadline. Re-check both after each OS query returns.
- H8-3: an announce carries a per-spawn random terminal value, records the pid's OS creation identity (a reused pid fails), must be a descendant of the terminal's shell, and dies at the next verified prompt or when the terminal closes.
- H8-4: no ConPTY exception. The line is read from the mark's own cell, and a stale mark refuses until a new one arrives. Windows real-PTY must stay 5/5.
- H8-5: the nonce leaves the environment before any user startup file runs, for bash, zsh, fish and PowerShell. Test with a real child started from each startup file.
- H8-6: agent take-back (Ctrl+U) only when the box text equals exactly what the gate typed.
Your coverage run is on code that's about to change, so stop it now and release suite.lock (check it holds your own line first). Then: red tests for every Codex R6 probe, implement, real-PTY workflow on 3 OSes ×5, soaks, mutants, 100% of changed lines. Push and report the sha, and I'll start Codex R7 and Opus R7. Keep a run_in_background command live whenever you end a turn."

**Full R8 ruling (signoff-decisions.md, verbatim):**
"## HOLD-C R8 convergence ruling (Codex R6 HOLD, 39ca66b9) — H8-1..H8-6
Agent proof is still a loose "some recorded pid" check, and the nonce still has a window before the first prompt. Close both classes.
- H8-1 One holder, the same holder. An agent key is written only when BOTH bracketing OS answers name the SAME single proven pid as the input holder, and no other possible reader: on Unix the terminal's foreground process group is the proven pid's own process group; on Windows the console's attached processes are only the shell, the proven pid and processes the OS answer shows as its descendants. Any other possible reader, two different pids across the brackets, or two proven pids refuses (agent-unproven). Use only the OS sources the gate already uses; no new process enumeration and no command-line reads (EDR).
- H8-2 Launch proof has a hard window. It opens at the gate's own launch Enter and closes at the first verified prompt mark after it or at the deadline, whichever comes first; both are re-checked AFTER each OS query returns, and a pid first seen after the window closed is never recorded.
- H8-3 An announce is bound and expires. (a) The per-terminal environment value the adapter reports is a per-spawn random value, not the bare terminal id; main accepts an announce only when it matches that terminal's current value. (b) Main records the announced pid with its OS creation identity (Unix process start time from the OS, Windows process creation time from the handle main opens for that one pid) and every later check requires the same identity, so a reused pid fails. (c) The announced pid must be a descendant of the terminal's own shell per the same OS answer. (d) The claim dies at the next verified prompt mark in that terminal (the agent has exited) and when the terminal closes.
- H8-4 No ConPTY exception. Every shell, ConPTY included, reads the logical line from the verified mark's own cell (H7-1c). A mark whose cell no longer holds the prompt it was drawn with (ConPTY repaint, hard CRLF) refuses (screen-mismatch) until a new verified mark arrives. The Windows real-PTY runs must stay green 5/5 for Git Bash and PowerShell with this rule.
- H8-5 The nonce leaves the environment before any user startup file runs. bash: our rcfile copies it to an unexported variable and unsets it as its first action, before sourcing the user's files. zsh: our ZDOTDIR .zshenv does the same before the user's .zshenv. fish: our vendor_conf.d/init file before config.fish. PowerShell: our init before the profile. Test with a real child started FROM each user startup file (.bash_profile, .bashrc, .zshenv, .zshrc, config.fish, $PROFILE) that prints its environment: no nonce.
- H8-6 Agent take-back follows H7-1c. Ctrl+U (or any cleanup) is sent only when the box text equals exactly what the gate typed; otherwise no key, and the card shows what was left.
- Gates: Codex R6 probes (different-brackets, foreground-ambiguity, launch-after-fresh-prompt, conpty-hard-row, the startup-child leak, pid reuse via a forged identity, a stale claim after a prompt, a wrong per-spawn value, the take-back) as named red tests; real-PTY workflow 3 OS x5 no retry; soaks; mutants; changed lines 100%; then Codex R7 + Opus R7 (Opus reviews the H7+H8 whole)."

**H8-7 Windows ruling (coordinator message, verbatim; must be addressed before the task completes):**
"I'm changing your Windows plan. As written, it refuses every real Windows agent: npm installs go through cmd.exe shims, and the Termpolis MCP adapter itself sits on the console. That's not acceptable. My ruling is H8-7, appended to signoff-decisions.md under the R8 ruling:
(a) At each verified accepted (C) mark, take one console-list answer through the same node-pty getConsoleProcessList you already use. That's the command's baseline.
(b) The command's group is every pid in later answers that wasn't in the baseline. The cmd shim, the MSYS waiting fork, the agent and its MCP children all appear after the C mark, so they're all in the group. No special +1 for MSYS, and the e2e shims keep cmd.exe, since real installs have it.
(c) A Windows agent key needs all of these: the baseline held only the shell (plus the list helper); both brackets hold only the shell and group pids; the announced pid is in both; no pid joined after the announce and is still there. Anything else refuses (agent-unproven). No baseline also refuses (the agent started before a C mark was seen, or the pane was restored).
(d) Creation time: your plan stands. On Windows the claim dies at any answer without the pid, at a verified prompt, or at terminal close, and the reuse window is a listed residual. Unix uses ps lstart.
(e) The Windows soak with the real chain (PowerShell, then the cmd shim, then node, then an MCP child on the console) must PASS with the agent key allowed."

The signoff text adds:
- "Refusing every real Windows agent is not an acceptable outcome."
- "(d) Residual: a pid reused on the same console with no answer and no prompt in between."

The coordinator also accepted the zsh full-row residual as a safe refusal; it must be listed in the report.

**Codex Round 6 findings (verbatim):**
- "HIGH switchGate.ts:135/:372, shellAlone.ts:224: holds() accepts ANY recorded pid per snapshot -> snapshot 1 shows only pid 41, snapshot 2 only pid 42, key written; a snapshot with the proven pid plus another possible reader also passes. Probes new/different-brackets, new/foreground-ambiguity."
- "HIGH switchGate.ts:410: proveLaunch records a pid that took the foreground after the launch exited and a fresh verified prompt returned; deadline not re-checked after the OS query. Probe new/launch-after-fresh-prompt got [42]."
- "HIGH mcpServer.ts:1994 / index.ts:4694 / agentProof.ts:15: announce body names terminal + pid; never bound to the adapter's real parent; no process creation identity -> claim survives pid reuse while the pane stays open (static)."
- "HIGH switchGate.ts:183: ConPTY rule accepts any cursor line at/below the mark's row matching tail+draft -> mark, PS> , hard CRLF, PS> passes empty-draft with no new mark. Probe new/conpty-hard-row."
- "HIGH terminalManager.ts:312 / shellIntegration.ts:647: bash gets the nonce at spawn and clears it in the first PROMPT_COMMAND, after startup files ran -> a program started by .bashrc inherits it (confirmed with a dummy nonce on bash 5.3)."
- "MEDIUM accountSwitch.ts:617: typeIntoBox Ctrl+U cleanup without checking the box text -> user text typed before the echo check can be cleared (static)."

**Security rules (verbatim, still in force):**
- "This is a monitored corporate laptop with employer EDR. Never run: credential-store reads (cmdkey, vaultcmd, keyring, DPAPI); process or command-line enumeration (tasklist, wmic, Get-CimInstance Win32_Process); network enumeration (netstat, Get-NetTCPConnection)."
- "Never read credential files: ~/.ssh, ~/.aws, .git-credentials, or the claude, codex and gemini auth files."
- "Never put the words password, secret, token, credential, oauth, cmdkey or vaultcmd on a command line. If a flake fix seems to need any of this, stop and say so in your report."
- Search for those words with the Grep tool, not bash grep. (The e2e mock reads the files "mcp-token" and "mcp-port".)

**Other standing rules:**
- Never grep worldGitHttps.test.ts or fake-helper.sh.
- Never npm install. Never git stash.
- No Artifacts or cloud storage. No EDR words in file names.
- Push only to batch/holdc. Leave 127.0.0.1:47811 alone.
- Never kill bash.exe and never enumerate processes.
- Commits: use `git commit -F <file>` with LF endings, and end the message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Use the json or dot vitest reporter.
- Prefix shell commands with `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`.
- Never edit the shared suite.sh.
- Bash sleep chains are blocked; sleep only inside until-loops in background commands.
- Heavy local runs take suite.lock (`/c/Users/DavidEngelhart/repos/termpolis/.superpowers/suite.lock`, noclobber), one at a time. Before removing it, check that it holds my own line. It last held "looka2 R13 cal …", which is not mine.
- Never end a turn without a live run_in_background command.
- The limit look must never call shellAlone.
- "too many consoles" failures are this laptop's console limit, so rerun them on CI.
- Before removing a worktree, run `cmd //c rmdir` on its node_modules junction.

2. Key Technical Concepts

**Paths and helper scripts:**
- Scratchpad (SP): `C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/scratchpad`.
- SP scripts:
  - hc7_cov.sh: lock, then coverage of the changed src files, then unlock.
  - hc7_mutrun.sh and hc7_mut.py: mutants.
  - hc7_changed.py: `python hc7_changed.py <coverage-final.json> [base]`.
  - hc7_tsconfig.json.
  - hc7_msg3.txt: the commit message template.
  - hc8_show.py.
  - ps.json: a real ConPTY PowerShell capture.
- Codex review file: `C:\Users\DavidEngelhart\repos\termpolis\.superpowers\sdd\2026-11-17-lumopolis-5-spec-conformance\holdc-codex-review.md`. signoff-decisions.md is in the same folder.
- Keep-alive b0fc9ik33 (170×20s loop) is live. To restart it, call TaskStop first.

**Current code facts (all read this session):**

switchGate.ts (433 lines):
- `holds(h, proofs)` at line 135 checks any proof in `h.group ?? h.pids`.
- promptRule at lines 183-201 has the ConPTY branch using cursorLine/markRow/m.tail. The POSIX branch uses `screen.promptLine()` with oneLine, after==='' and text===draft.
- agentKey (lines 357-387) asks a, then b. It refuses `os-shell`, then checks `holds` on both against `io.agentPids?.(id)`, then lineEntered, prompt-since, atFoot and mayWrite.
- proveLaunch (lines 410-426) loops sleep then ask. Unix notes `[leader, ...group]` when child; Windows notes pids not in shellPids. It never re-checks after the query.
- Gate state: draft, draftAt, agentDraft, launchedAt, shellPids (set in shellKey from h.pids).
- `typed` is typedNow(); `left` is typedNow() || agentDraft.
- Imports: PROMPT_MARK_HEAD, acceptedAfter, continuationAfter, lastPromptMark and hasPromptMark from shellIntegration; promptsIn from mcpServer.
- screenAt(io,id,raw) builds a TerminalScreen with `{mark: MARK_BODY}`.

agentProof.ts (34 lines):
- `Map<string, number[]>`, AGENT_PIDS_MAX=4.
- Exports noteAgentPid, agentPids, clearAgentProof.

shellAlone.ts:
- `InputHolder = {shell:true; pids?} | {shell:false; leader?, comm?, child?, group?, pids?, own?}`.
- holderOnConsole: readConsole(pid); returns `pids.length <= own ? {shell:true,pids} : {shell:false,pids,own}`.
- holderInForeground:
  - runs `ps -o pid= -o ppid= -o pgid= -o tpgid= -o comm= -t <tty>` via `execCaptureOffThread('ps', args, {timeout:3000})`;
  - `PsRow {pid,ppid,pgid,tpgid,comm}`; parsePsRows regex `/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(.+?)\s*$/`;
  - returns shell:true when shell.tpgid===shell.pgid;
  - otherwise returns leader (child = leader.ppid===pid) and group (rows with pgid===tpgid).
- readConsole uses execCaptureOffThread(process.execPath, [helper, pid, libDir], {env, timeout}). parseConsoleList filters out self.

terminalScreen.ts (src/shared/terminalScreen.ts, 720 lines):
- promptLine() at line 217: from markCell `{row (absolute incl. scrolled), x}` to the cursor; `oneLine` is false if any row after top is not `wraps(r)`; `after` = afterCursor().
- markRow() and cursorLine() are used only by switchGate:193-194 and tests/electron/terminalScreen.test.ts:310-321.
- `private wraps(r)` returns `main.grid[r].wrapped===true`.
- markCell is set in endOsc at line 371.

shellIntegration.ts:
- createPromptMarkFilter(nonce) at line 186. Its state is `{marks, entered, hooked, continuation}`. It has no callback yet: the prompt branch is `state.marks++`, the accepted branch is `entered=true`.
- POWERSHELL_INTEGRATION_SCRIPT (line 294):
  - guarded by `$global:__termpolis_wrapped`;
  - nonce taken: `$script:__termpolis_pn = $env:NONCE; Remove-Item Env:...`;
  - wraps prompt and PSConsoleHostReadLine;
  - defines lumopolis.
- ZSH_ZSHENV already unsets the nonce first.
- FISH_INTEGRATION_SCRIPT (line 481) takes the nonce via `set -gu`/`set -e` inside the `__termpolis_wrapped` guard.
- INTEGRATION_FILES has powershell, cmd, zsh (with siblings) and fish.
- integrationFile(bash) returns null.
- integrationArgs:
  - PowerShell: `['-NoExit','-Command', ". 'quoted'"]`;
  - fish: `['--init-command', "builtin source '...'"]`;
  - cmd: `/k doskey`.
- integrationEnv bash: PROMPT_COMMAND = `report; prior; mark`. The report currently reads `__termpolis_pn=${__termpolis_pn-${NONCE-}}; builtin unset NONCE; builtin export -n __termpolis_pn` — this is the leak to remove.
- integrationEnv zsh sets ZDOTDIR; fish sets nothing.
- lumopolisWay: bash 'defined'.
- needsScriptFile = integrationFile !== null.
- unixish() is at line 581.

terminalManager.ts:
- baseEnv has `TERMPOLIS_TERMINAL_ID: id` (line 294).
- shellKind/integrate/file/scriptPath at lines 309-310.
- promptNonce condition (line 315): `integrate && nonceShell(shellKind) && (scriptPath !== null || shellKind === 'bash')`.
- env spreads integrationEnv and PROMPT_NONCE_ENV.
- `marks = createPromptMarkFilter(promptNonce)`; promptFilters.set.
- args = `[...getShellArgs(executable), ...integrationArgs(...)]`.
- spawnHosted is used on win32 when the pty host is ready; both paths do `proc.onData(chunk => coalescer.push(marks.push(chunk)))`.
- endTerminal calls clearAgentProof(id) (line 469).
- terminalInputHolder at line 650 gets the tty from ptsName and calls inputHolder(proc.pty.pid, executable, tty, platform).
- getShellArgs (line 798) returns ['--login'] if lower endsWith 'bash' or 'zsh', so bash.exe on Windows gets none.
- ensureIntegrationScript writes into userData (with siblings).

accountSwitch.ts:
- typeIntoBox at line 608. Line 610: `if (!(await gate.write('agent', CLEAR_BOX_KEYS))) return 'withheld'` is the pre-clear when the box is not empty. Line 624: `await gate.write('agent', CLEAR_BOX_KEYS)` is the take-back when not shown.
- `bare` at line 368.
- typeLine has `where==='box'` CLEAR_BOX_KEYS at lines 824 and 889. These are after the gate's own probe landed in the box, and must also be gated per H8-6.
- `gate.proveLaunch(until)` at line 895.
- TAKE_BACK_FUTILE at line 769.
- stopped() at line 1083 uses gate.wrote.
- typeIntoBox caller at about line 1153: `typeIntoBox(io, id, EXIT_COMMAND[agent], idle, gate, exitMark)`.

shared/accountSwitch.ts:
- SwitchRefusal union at line 359, REFUSAL_SAYS at line 400, refusalWords at line 409.

signInSession.ts:
- ownPtyGate (line ~338) has `async proveLaunch(): Promise<void> {}`, `typed:''` and `left:''`.

3. Files and Code Sections (planned design, nothing implemented yet)

**shellAlone.ts**
- Add `-o lstart=` before `comm=`, run with env `{...process.env, LC_ALL:'C'}`.
- New regex: `^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(?:(\w{3}\s+\w{3}\s+\d+\s+\d+:\d+:\d+\s+\d+)\s+)?(.+?)\s*$`.
- `PsRow.start?: string`.
- The Unix holder adds `fg` (the tpgid) and `rows`, including on shell:true answers.
- Windows shell:true answers add `own`.

**agentProof.ts (rewrite)**
- Per-terminal state: `{spawn, epoch, claims: AgentClaim[], shellSet: number[]|null, accepted: boolean}`, with `AgentClaim {pid; start?; snapshot?: number[]}`.
- API:
  - `registerSpawn(id, spawn)`, `spawnMatches(id, spawn)`, `clearAgentProof(id)`, `proofEpoch(id)`.
  - `promptSeen(id)`: epoch++, and clears claims, shellSet and accepted.
  - `acceptedSeen(id)`.
  - `observeHolder(id, token{epoch, accepted}, h, shellPid)`:
    - kills claims absent from the answer, or with a start mismatch;
    - on Windows, sets shellSet only when the token's epoch is current, token.accepted was false, and the answer is shell-alone (includes the shell pid and length <= own).
  - `proofView(id)` returns `{claims, baseline: accepted ? shellSet : null}`.
  - `announceClaim(id, epoch, h, shellPid, pid)`:
    - Unix: walks ppid in the rows up to shellPid, needs a start, records `{pid, start}`;
    - Windows: needs a baseline, pid in h.pids and not in the baseline, records `{pid, snapshot: h.pids}`;
    - dedupes by pid; max 4.
  - `launchClaim(id, h)`: Unix only (the leader with child===true, plus its start). Windows records nothing.
- Pure `provenHolder(h, view): number|null`:
  - Unix:
    - claims alive (row present, same start);
    - exactly one distinct pid;
    - row.pgid === h.fg;
    - every other row in the fg group is an ancestor or descendant of the pid via the ppid chain (rejects `claude | less`, allows codex.js's node parent).
  - Windows:
    - a baseline is needed;
    - exactly one claim pid present, and it has a snapshot;
    - every h.pid is in baseline ∪ snapshot.

**switchGate.ts**
- The IO gets `agentProof?(id): ProofView` and `noteLaunch?(id, h)`, replacing agentPids and noteAgentPids.
- agentKey: compute the view after both answers; `pa = provenHolder(a, view)`, `pb = provenHolder(b, view)`; null or pa!==pb gives agent-unproven. Delete `holds`, or reimplement it.
- proveLaunch:
  - after each ask, stop without recording if `io.now() >= stop` or `lastPromptMark(io.outputFrom(id, launchedAt))` exists (a verified prompt since the Enter);
  - Unix calls io.noteLaunch(id, h); Windows records nothing.
  - Remove shellPids.
- promptRule replaces the ConPTY branch:

```ts
const head = io.conpty===true ? m.tail : ''
if (head===null || (io.conpty===true && head==='')) return 'screen-mismatch'
const line = screen.promptLine(head)
return line && line.oneLine && line.after==='' && (draft===null ? line.text.startsWith(head) : line.text===head+draft) ? null : 'screen-mismatch'
```

**terminalScreen.ts**
- `promptLine(head='')`: with a head, the anchor is the first candidate whose logical-line text (joined across wraps) starts with head. Candidates are, in order: the mark cell, then each non-wrapped row start after the mark row, up to the cursor row.
- No anchor returns `{text:'',oneLine:false,after:''}`; otherwise the existing loop runs from the anchor.
- Remove cursorLine and markRow, or leave them unused and update the tests.

**terminalManager.ts**
- Per-spawn `randomBytes(16).hex` goes into env `TERMPOLIS_TERMINAL_SPAWN`, and `registerSpawn(id, v)` is called.
- The filter gets an onMark callback:
  - 'prompt' calls promptSeen(id); on win32 when integrated, it triggers a throttled `terminalInputHolder(id)` (single flight per terminal, re-run if the epoch changed and no baseline yet) to fill the baseline;
  - 'accepted' calls acceptedSeen(id).
- terminalInputHolder captures the token before the ask and calls observeHolder after.
- Export `announceAgent(id, spawn, pid): Promise<'ok'|'no-terminal'|'unproven'>` and `noteLaunch(id, h)`.
- promptNonce requires scriptPath for every shell; drop the bash exception.
- bash with an rcfile: args become `['--rcfile', unixish(path)]` instead of `--login`. Add env `TERMPOLIS_BASH_LOGIN=1` when getShellArgs would have given --login.

**shellIntegration.ts**
- `createPromptMarkFilter(nonce, onMark?: (kind:'prompt'|'accepted'|'continuation') => void)`.
- Bash rcfile `termpolis-bash.rc` in INTEGRATION_FILES:
  - first: `__termpolis_pn="${NONCE-}"; builtin unset NONCE; builtin export -n __termpolis_pn 2>/dev/null`;
  - if TERMPOLIS_BASH_LOGIN is set: unset it, source /etc/profile, then the first readable of ~/.bash_profile, ~/.bash_login, ~/.profile;
  - else source ~/.bashrc.
- PROMPT_COMMAND's report only unsets the env nonce and runs export -n; it never copies it.
- PowerShell:
  - args become `['-NoProfile','-NoExit','-Command', ...]`;
  - the script takes the nonce out first, then dot-sources each existing $PROFILE.AllUsersAllHosts, AllUsersCurrentHost, CurrentUserAllHosts and CurrentUserCurrentHost in try/catch (errors to stderr), then wraps;
  - verify locally that $PROFILE is still set with -NoProfile and that PSReadLine still loads.
- fish:
  - a vendor file `termpolis-fish/fish/vendor_conf.d/termpolis-nonce.fish` takes the nonce and restores XDG_DATA_DIRS (from TERMPOLIS_FISH_XDG_DATA_DIRS if set, else erases it);
  - integrationEnv sets XDG_DATA_DIRS to `<data>/termpolis-fish:<existing or <fishprefix>/share:/usr/local/share:/usr/share>`;
  - skipped for Windows paths;
  - the init file only erases the env nonce (no fallback copy).
- zsh: no change, plus a test.
- Update lumopolisWay/needsScriptFile handling for bash.

**mcpServer.ts / index.ts / stdio-adapter.cjs / mock**
- The body becomes `{terminal, spawn, pid}`. noteAgent is async and returns 'ok' (200), 'no-terminal' or a wrong spawn (404), or 'unproven' (409).
- The adapter sends `spawn: env.TERMPOLIS_TERMINAL_SPAWN`, and skips the post if it is missing.
- The mock spawns a long-lived node MCP child (stdio piped, exits on stdin end). The child announces `{terminal, spawn, pid: process.ppid}`, and the mock logs the status.
- The Windows shims keep cmd.exe.
- Gate IO wiring in index.ts (lines 3915-3916): `agentProof: proofView`, `noteLaunch`.

**accountSwitch.ts (H8-6)**
- CLEAR_BOX_KEYS go out only when the box's text equals exactly gate.agentDraft (or the probe the gate typed), and it is non-empty. Otherwise send no key; the card shows `left`.
- This covers both the pre-clear at line 610 (a box not typed by the gate: no key, return 'withheld') and the take-back at line 624, plus typeLine lines 824 and 889.

**Tests to update** (they use agentPids/noteAgentPids):
- _switchTerminal.ts:574-575, and holderOf at line 594
- holdcR7Probes.test.ts:72-73
- switchGate.test.ts:105, 1265
- switchAuthorizer.test.ts:74
- switchExitEvidence.test.ts:71
- accountsChooserE2eMock.test.ts:133
- accountsSwitchIpc.test.ts:57-58
- agentProof.test.ts
- terminalScreen.test.ts (cursorLine)
- shellIntegrationSpawn.test.ts: integrationFile('bash') is null now; bash is started with `--login`
- shellAlone.test.ts and terminalManager.test.ts (ps args)

**New startup-child tests:**
- In shellIntegrationSpawn.test.ts: a fake HOME with .bash_profile/.bashrc, .zshenv/.zshrc and config.fish, each running a real child (e.g. `sh -c env > file`); assert there is no nonce.
- pwsh $PROFILE on Linux/macOS via XDG_CONFIG_HOME.

4. Errors and fixes
- No new errors this session. A bash `wc` on the wrong path for terminalScreen.ts returned exit 1; the file is in src/shared.

5. Problem Solving

Interpretations for the report:
- H8-7 baseline: the console answer is taken at the prompt mark and promoted at the C mark. Reason: the helper takes 0.5-1 s and the cmd shim is on the console within tens of ms, so an answer taken at the C mark would include the command and refuse every agent.
- H8-4: the anchor search, because ConPTY passes the mark before painting.
- bash login emulation via --rcfile.
- fish via vendor_conf.d.
- Unix group ancestry: the stricter reading of "no other possible reader".

COPY strings (unchanged, in REFUSAL_SAYS):
- no-hook, cmd-unsupported, agent-unproven, continuation and screen-mismatch.
- left: `Termpolis left this typed and not entered: "${left}". Remove it before you type there.`

Residuals:
- Earlier:
  - zsh full-row (accepted by the coordinator)
  - bash 3.2 long prompt
  - cmd refused
  - fish has no heredoc
  - zsh prompt_subst
  - right prompts and predictions
  - the 200 ms quiet spell
  - an unmarked PS2 after a full row
  - the faked real-PTY OS answer
  - the unused `_nonce` parameter
  - pre-existing tsc errors in tests
- New in R8:
  - the Windows pid-reuse window
  - a ConPTY empty tail, and the PSReadLine error repaint, refusing until the next prompt
  - bash login emulation (login_shell off, $0, no .bash_logout, /etc/bash.bashrc running before the rcfile and twice on Debian)
  - the rcfile being ignored if a wrapper adds --login (safe: no keys)
  - /etc/zshenv running first
  - fish user conf.d snippets running before vendor_conf.d; Windows fish gets no keys
  - lstart's 1 s granularity
  - a Windows MCP child or subprocess joining after the announce refuses
  - Windows has no parentage ("on the console, not in the baseline" stands in for "descendant")
  - one console read per prompt on integrated Windows terminals
  - an agent run through a non-exec wrapper whose pid is not in the fg group ancestry

6. All user messages

There were no direct human messages. All instructions came from the coordinator agent "main":
- the HOLD-C task (earlier)
- the R7 ruling, the systemd message, and the zsh full-row acceptance (earlier)
- the Codex R6 HOLD / H8 ruling message (verbatim in section 1)
- the H8-7 Windows ruling (verbatim in section 1), with "Address this before completing your current task."

7. Pending Tasks
1. Write named red tests for:
   - different-brackets
   - foreground-ambiguity
   - launch-after-fresh-prompt
   - conpty-hard-row
   - the startup-child leak, for each shell
   - pid reuse via a forged identity
   - a stale claim after a prompt
   - a wrong per-spawn value
   - take-back with user text
   - the H8-7 cases: no baseline, a baseline not alone, a pid joined after the announce, the announced pid missing
2. Implement the designs in section 3, and update every helper and test that uses the old APIs.
3. Run the local Windows real-PTY test (shellIntegrationSpawn.win.test.ts), typecheck and lint.
4. Commit (`-F`, LF endings, the Co-Authored-By line) and push to batch/holdc. Then:
   - the real-PTY workflow, 3 OS × 5, no retry;
   - soaks: `gh workflow run e2e-soak.yml --ref batch/holdc -f ref=<sha> -f os=<ubuntu-24.04|windows-latest|macos-latest> -f specs=e2e/account-chooser.spec.ts`; the Windows soak must pass with the agent key allowed;
   - mutants (update hc7_mut.py);
   - 100% changed-line coverage under suite.lock.
5. Report to main: the sha, run ids, the COPY strings, the interpretations and the residuals (including zsh full-row).
6. Keep a run_in_background command live at every turn end. b0fc9ik33 is live now.

8. Current Work

I finished reading all the code needed: switchGate.ts, shellAlone.ts, agentProof.ts, terminalScreen.ts, shellIntegration.ts, terminalManager.ts and the accountSwitch.ts take-back sites. The design is finalized. No edits have been made; the worktree is clean at 39ca66b9.

9. Optional Next Step

Start implementing, in this order:
1. shellAlone.ts: lstart, rows and fg.
2. Rewrite agentProof.ts, with the pure provenHolder and the claim logic.
3. switchGate.ts: agentKey, proveLaunch and promptRule.
4. terminalScreen.ts: promptLine(head).
5. terminalManager.ts and shellIntegration.ts: the bash rcfile, PowerShell -NoProfile with profile sourcing, fish vendor_conf.d, the filter onMark, the spawn value.
6. mcpServer, index, adapter and mock.
7. typeIntoBox and the typeLine box clears.

Write the named red tests alongside, per the coordinator: "Then: red tests for every Codex R6 probe, implement, real-PTY workflow on 3 OSes ×5, soaks, mutants, 100% of changed lines. Push and report the sha". H8-7(e) also applies: "The Windows soak with the real chain (PowerShell, then the cmd shim, then node, then an MCP child on the console) must PASS with the agent key allowed."

If you need specific details from before compaction (like exact code snippets, error messages, or content you generated), read the full transcript at: C:\Users\DavidEngelhart\.claude-codedev\projects\C--Users-DavidEngelhart-repos-termpolis\5663e9f3-fe4d-4958-a362-074cfee33d6f\subagents\agent-a581eef1e6e74b313.jsonl
Continue the conversation from where it left off without asking the user any further questions. Resume directly — do not acknowledge the summary, do not recap what was happening, do not preface with "I'll continue" or similar. Pick up the last task as if the break never happened.

The messages after this summary are the most recent messages from before compaction, kept verbatim. The summary was written without seeing them, so something it says has not happened yet may already have happened in them.

## Everything after that summary (last 250 entries)

  tool: {"file_path": "C:\\Users\\DavidEngelhart\\repos\\termpolis-holdb\\src\\main\\switchGate.ts"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-holdb && grep -rn \"agentPids\\|noteAgentPid\\|clearAgentProof\\|agentProof\" src --include=*.ts --include=*.cjs | grep -v \"^src/main/agentProof.ts\"; grep -rn \"agentPids\\|noteAgentPid\\|agentProof\" tests e2e --include=*.ts -l", "description": "Find agentProof usages"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-holdb && sed -n 660,700p src/main/mcpServer.ts; grep -n \"mcp/agent\" -n src/main/mcpServer.ts; sed -n 4680,4710p src/main/index.ts; grep -n \"announceAgent\" -A30 resources/*.cjs src/**/*.cjs 2>/dev/null | head -60; git ls-files | grep stdio-adapter", "description": "Read announce endpoint code"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-holdb && sed -n 230,256p src/mcp-adapter/stdio-adapter.cjs; sed -n 1985,2025p src/main/mcpServer.ts; grep -n \"announceAgent\\|module.exports\" src/mcp-adapter/stdio-adapter.cjs | head; grep -rln \"announceAgent\" tests", "description": "Read adapter announce trigger and route"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-holdb && grep -n \"ownConsoleProcesses\" -B3 -A25 src/main/shellAlone.ts | head -80; grep -n \"parseConsoleList\" -A15 src/main/shellAlone.ts | head -30", "description": "Read own console process logic"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-holdb && grep -rn \"agentCommand\" src/main/terminalManager.ts src/main/index.ts | head -30", "description": "Find agent command launch path"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-holdb && grep -rln \"agentCommand\" src/renderer | head; grep -rn \"agentCommand\" src/renderer --include=*.tsx --include=*.ts | grep -i \"write\\|send\\|type\\|ready\\|prompt\" | head -20", "description": "Find renderer agent launch typing"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-holdb && sed -n 125,240p src/renderer/src/lib/agentLaunch.ts", "description": "Read agentLaunch typing timing"}
  tool: {"command": "cd /c/Users/DavidEngelhart/repos/termpolis-holdb && sed -n 150,300p src/shared/terminalScreen.ts", "description": "Read promptLine and helpers"}
  tool: {"command": "cd /c/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/scratchpad && cat hc8_show.py | head -40; ls", "description": "Look at capture helper"}
  tool: {"command": "cd /c/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/5663e9f3-fe4d-4958-a362-074cfee33d6f/scratchpad && python hc8_show.py ps.json 2>&1 | head -c 5000", "description": "Show the real ConPTY capture"}
AGENT: You've hit your weekly limit · resets Dec 3, 11pm (America/New_York)

## Original brief this package was dispatched with (process rules still apply)

You are the implementer for HOLD-B, the second half of the integration holder for Lumopolis. Lumopolis is the 3D/2D code-world view inside the Termpolis Electron app (repo C:\Users\DavidEngelhart\repos\termpolis, main at b5a483cf). Termpolis 2.0 ships on 2027-01-01. Correct over fast, and zero flaky tests on 3 OSes.

## Scope
The numbered rows are in `.superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/deferral-audit.md`. Use the MAIN table rows (lines 9-120), not the appendix rows that share the same numbers.
- **#17** WP5 N1: when the annotation copy to the new key fails on first open (Linux), it is never retried.
- **#27** F9: the Code graph toast covers the Lumopolis pane on first open.
- **#37** WP5 M4/N3: after a rename, old claims can show on another building that later gets the old id. Fix it if that's cheap; otherwise give a reasoned ruling.
- **#50** WPA: exec and linked runs still use the old slow primer path. Fix it, or rule it out if linked runs aren't Lumopolis.
- **#87** WP1 F2/F3: the nested-repo re-sweep costs CPU, and file names with line breaks are mishandled. Fix both if that's cheap.
- **#92**, three cosmetic leftovers:
  - WASD doesn't cancel a bookmark flight.
  - An agent note can carry a "(from a test report)" excerpt.
  - The binPath.ts header says "everywhere".
- **#106** load-sensitive tests:
  - Root-cause and harden mainDisconnectAgentsExit, worldGitHttps and accountsChooserE2eMock. Lengthening a timeout or adding a retry doesn't count.
  - The weak card-close e2e guard.
  - The latent WorldCard observer gap.
  - The vitest worker count on Windows: the HOLD-A review found the laptop running out of memory with about 21 workers ("Fatal process out of memory: Zone"). Judge whether to cap maxWorkers locally without slowing CI.
- **#107** CI test-env items: the world-platform record opt-in, git-dot.spec:252, and the 4643 ms macOS intro.
- **#29** zsh hint (from HOLD-A): when main notices the shell integration never reported, the renderer drops "or type lumopolis" for that terminal. The HOLD-A implementer's proposal was accepted in principle; see hold-a-report.md.
- **N5 notice** (from HOLD-A, renderer side): see hold-a-report.md and hold-a-review.md.
- **"Outdated" hook status:** the Commit Shield UI should show when an installed hook block is an old version, instead of showing "installed". See hold-a-review.md, re-review 1.
- **#31, do it LAST:** world-responsive:850 settle flake. 165 tiles were still moving 30 s after open on a slow runner, so the world may never settle on a slow machine. It is a real item, not a timeout bump. The quality tiers and governor in WP-LOOK A2 (batch/look-a2, in review) may change this, so rebase on A2 once it lands before you finish #31. If A2 hasn't landed by then, do the rest, report, and leave #31 for a follow-up.

## Who else is working
- **A11Y** (batch/a11y) runs alongside you. It owns all dialogs, focus traps, Esc handling, live regions, keyboard access and contrast, including the shared useFocusTrap hook and #43. Don't touch any of that.
- **WP-LOOK A2** owns the world renderer: quality tiers, the governor, OrbitControls damping and the line close-up. The WASD cancel in #92 is in the camera controls, so keep that change small and expect to rebase.

## Process
1. **Worktree:** `git worktree add -q -b t40/holdb ..\termpolis-holdb origin/main`. Then, from PowerShell, `cmd /c mklink /J "C:\Users\DavidEngelhart\repos\termpolis-holdb\node_modules" "C:\Users\DavidEngelhart\repos\termpolis\node_modules"`. Prefix every shell command with `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`.
2. **Commits:** test first, then the fix. Use `git commit -F <file>`, and end each message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Write messages as `lumopolis: <plain sentence of what is now true>`. Keep each file's line endings; `git diff --stat` must show no whole-file rewrites.
3. **Coverage:** changed source lines must be 100% covered, and the world dirs are gated at 100%. Global gates are 97/96/95/96. Never lower a gate.
4. **Whole unit suite** before you push: `./node_modules/.bin/vitest run`. Read both "Tests" and "Errors".
   - Re-run any red file alone. Only a file that's red alone counts.
   - Never run two whole suites at once on this laptop: it runs out of memory.
   - The A11Y implementer also runs suites here. If you see the out-of-memory error, wait and re-run.
5. **Static checks:** `npm run -s typecheck:node`, `typecheck:web` and `typecheck:test` must all pass, then `npm run lint`.
6. **E2e can't run locally:** Electron is 30 here and 43.7.9 in CI.
   - Push to `origin batch/holdb`, then soak every spec you touch, plus world-platform and world-responsive: `gh workflow run e2e-soak.yml -R codedev-david/termpolis --ref main -f ref=<sha> -f os=<ubuntu-24.04|windows-latest|macos-latest> -f specs="..." -f copies='[1, 2]'`.
   - A pass means 0 failed and 0 retries.
   - A macOS capacity cancel gets a rerun.
7. **Flake fixes:** for each one, show it failing (or the race reproduced) before the fix, and loops passing after it, for example 50 alone plus loaded runs. Prove each guard by mutation.
8. **New words** a user sees must be plain English, marked PENDING SIGN-OFF in a code comment, and listed in a copy table.
9. **Report:** write `.superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/holdb-report.md` with each item's result (FIXED, RULED with the reason, or LEFT with the reason), the commits, soak ids, loop counts, mutations and the copy table. Your final message gives the final sha, soak ids and a short list.

## Hard rules
- This is a monitored corporate laptop with employer EDR. Never run:
  - credential-store reads (cmdkey, vaultcmd, keyring, DPAPI);
  - process or command-line enumeration (tasklist, wmic, Get-CimInstance Win32_Process);
  - network enumeration (netstat, Get-NetTCPConnection).
- Never read credential files: ~/.ssh, ~/.aws, .git-credentials, or the claude, codex and gemini auth files.
- Never put the words password, secret, token, credential, oauth, cmdkey or vaultcmd on a command line. If a flake fix seems to need any of this, stop and say so in your report.
- Never npm install.
- Push only to batch/holdb, never to main.
- Leave 127.0.0.1:47811 alone.
- Before removing any worktree, remove the junction first with `cmd //c rmdir 'C:\Users\DavidEngelhart\repos\termpolis-holdb\node_modules'`. Keep the worktree for fix rounds.