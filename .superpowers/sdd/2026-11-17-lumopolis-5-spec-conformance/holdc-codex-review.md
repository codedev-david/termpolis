# HOLD-C Codex Round 1 (david-linux job d07a14d72cfc13ab-90cce1363d09, 549b5aa4) — HOLD
Probes are in /tmp/hc1/tests/probe/hold-c.test.ts on david-linux (simulated terminal I/O). (a)-(d) from HOLD-B R3 pass. 709 tests pass in 8 files.
- MAJOR accountSwitch.ts:792 — a live Codex prints "No saved session found with ID" and then a cwd report with no composer showing. The fallback sends line-clear + Enter into Codex although the OS still sees it running. Probe :368.
- MAJOR accountSwitch.ts:398 — Claude exits normally and leaves its last frame above a plain bash/zsh prompt. With no OS answer or prompt report, the switch sends /exit to the shell, then refuses. A prompt drawn with an opening and a closing rule fails the same way even when it reports. Probe :387.
- MINOR limitLook.ts:175 — a launch-shaped paste seen before its echo, a scrolled-away composer, or wrapped Unicode input can replace a live Claude record with an overUnended Codex start and block switching. In the other direction, a matching draft in Claude's stale frame makes a real shell launch count as a Claude turn. Probe :403.
- MINOR accountSwitchRun.ts:156 — when the resumed Codex stays live after not-found, main records the target account (work) but the card says Codex may still be on personal. "Typed nothing more" is accurate. Probe :418.
- MINOR accountSwitch.ts:911 — if clearing a draft fails, the refusal says "nothing was typed" after the clear sequence was sent. Probe :436.

## Round 2 (Codex, job d07a14d72cfc13ab-b011e10a41be, 56462f2a) — HOLD
R1's five reproductions all changed as intended (11 of 61 R1 probes fail: 4 from the new `relaunched` field, the rest are now-intended outcomes). Probes /tmp/hc2/tests/probe/hold-c.test.ts (R1 copy) and hold-c-round2.test.ts.
- MAJOR src/shared/agentStatusDetector.ts:330 — an indented shell prompt, a shell prompt between rules, or a shell whose prompt has yet to repaint passes `boxAtFoot`; with no OS answer the switch sends /exit + clear to the shell. The indented prompt also lets a matching stale draft count as an agent turn (limitLook.ts:184). Probes :73, :132.
- MAJOR accountSwitch.ts:519 — Claude exits after /exit is written; a delayed composer echo still satisfies `boxShows` after a shell prompt appears below it -> the next Enter reaches the shell. Probe :79.
- MAJOR accountSwitch.ts:825 — no OS answer; a child shell's cwd report then Codex's delayed "Still working…" passes `promptDrawn` -> clear + Enter into live Codex. Probe :95.
- MAJOR accountSwitch.ts:663 — "It has exited" still sends the relaunch prefix and clears the composer while Claude is visibly live and there is no shell proof. Probe :87.
- MINOR mcpServer.ts:835 — normal Claude exit above bash/zsh switches with Termpolis's OSC 7 or an OS yes, but with only an OSC 133 prompt-start report returns unknown-exit; the matcher omits OSC 633. Probe :115.

## Round 3 (Codex, job d07a14d72cfc13ab-127e99936a5d, cbb3e149) — HOLD
Probe /tmp/hc3.8WBBLO/tests/probe/hold-c-round3.test.ts (8 cases, all reproduce). 67 authorizer tests pass; R2 rerun 60/74 (rest obsolete by H3-1).
- High accountSwitch.ts:692-710, 761-765; agySwitch.ts:131 — with no OS answer and no report, "It has exited" and agy Resume still write a command prefix + Backspaces; an echo outside a recognized box can then authorize clear+Enter. Probe :76, :83.
- High accountSwitch.ts:945-969 — the agent exits while the switch waits for an idle box; the retained frame sends /exit + Ctrl+U into the shell; only the exit Enter is re-checked. Windows caches "not alone" 1.5 s (shellAlone.ts:135). Probe :101.
- High accountSwitch.ts:398-424; mcpServer.ts:968 — prior shell integration + no OS answer: a live agent's nested shell emitting OSC 133/633 then `nested$ ` triggers clear+Enter; the matcher can't tell the emitter. Probe :89.
- Medium agentStatusDetector.ts:354; mcpServer.ts:975 — an indented real prompt under a retained menu is vetoed; a multiline prompt ending with OSC 133 B is rejected (nothing drawn after B). Probe :96, :110.
- Medium limitLook.ts:184 — typing `codex` while Claude's menu owns input can replace the launch record. Probe :116.

## Round 4 (Codex, job d07a14d72cfc13ab-eaaa66ae241d, 8cc236de..a05df3fd) — HOLD
- High switchGate.ts:163, mcpServer.ts:981 — genuine mark still authorizes shell Enter after a foreground program takes over: grammar accepts up to 3 nonblank rows, short program output counts as prompt text. Probe: verified prompt, echoed `sleep 60`, `waiting`; OS stub said program running, gate never asked.
- High switchGate.ts:168-176, shellAlone.ts:190-199 — authorize and write split by a promise continuation: agent Esc sent after a shell prompt arrived between final veto and write. Unix: stale `true` if foreground group changes between ps and pgrep.
- High shellIntegration.ts:76-93/:447 — nonce proves byte equality, accepts replay: bash initial env in /proc keeps the nonce after unset; rc/config/profile children start before removal; cat of a raw capture verifies again. Split chunks OK.
- High shellAlone.ts:65/:196 — OS check proves process presence, not foreground: unrelated foreground program (Unix) or attached background process (Windows) authorizes agent keys.
- High accountSwitch.ts:231-238/:892-898 — submit/paste check the lock per write; a slow OS query outlives the lock, admitting those writers or another switch. Ownership must hold through the final write.
- 8 suites / 622 tests pass; all direct switch writes route through the gate.

## Round 5 (Codex, jobs d07a14d72cfc13ab-1d50b3fb6ec4 [cut off] + -035b364e531f, a05df3fd..fe7169c3) — HOLD
(R5 first job cut off by the false content flag after writing probe /tmp/hc5/tests/probe/ — a bash draft left on the line, "echo USER-UNINTENDED; ", then gate.write('shell', ':') passes endsWith and Enter would submit both. Continuation job d07a14d72cfc13ab-035b364e531f.)
Real-PTY run on david-linux (Gemini job d07a14d72cfc13ab-1e21db7b05c8, bash 5.3.9, no zsh/fish): shellIntegrationSpawn.test.ts "bash: a long prompt and a long line, wrapped on a narrow pane (the screen rule)" FAILS 5/5 at :436 ("no the line running" after 20 s); bash plain mark test passes. The output carries systemd's OSC 3008 context sequences (type=shell / type=command, from /etc/profile.d) around the prompt and between the line and our C mark: modern Fedora/Ubuntu emit them, so the mark filter and screen rule must tolerate them.
Probes /tmp/hc5/tests/probe/hold-c-round5.test.ts (fixtures) and hold-c-round5-real.test.ts (real bash); 10 fail, 4 pass.
- High switchGate.ts:209 — endsWith(draft): a person's prefix left on the bash line is submitted with ours (real PTY printed USER-UNINTENDED). Fixture :38, real :35.
- High switchGate.ts:209 — suffix: cursor placed after `claude` hides "; echo USER" right of the cursor from promptLine(); gate writes Enter. :46.
- High terminalScreen.ts:249 — bash continuation (PS2) after a full row: the hard newline is read as a wrap; Ctrl+E Ctrl+U written. :52/:58.
- High switchGate.ts:205 — PowerShell hooked prompt with no accept mark passes with no draft comparison; echoed type-ahead "claude; Write-Output USER" gets Enter. :66.
- High shellIntegration.ts:615 / switchGate.ts:201 — cmd: the nonce is in the inherited PROMPT, so a copied mark lets an input reader get Esc; a reader showing only "C:\work>" after a genuine mark gets Enter after 200 ms quiet. :73/:83/:109.
- High shellAlone.ts:273 / switchGate.ts:349 — two consistent OS snapshots authorize an unrelated program (Windows: Esc; Unix: unrelated direct node child gets /exit). :91/:99.
- Medium — real probe asserts on raw CRLF; assert the write log right after gate.write. Wrap test (shellIntegrationSpawn.test.ts:427) holds its state with `sleep 4`, which the PTY outran.
- Checked OK: custom cmd and unhooked PowerShell refuse no-hook with 0 bytes; Read-Host after accept mark 0 bytes; every refusal return bypasses the writer, but bytes from an earlier authorized step can remain.

## Round 6 (Codex, job d07a14d72cfc13ab-2e028ea23bba, 39ca66b9) — HOLD
In-memory probes (read-only fs blocked /tmp/hc6r); R5 fixtures 11/13 pass (2 failures were fixture shape; rebuilt cases refuse); 36 holdcR7Probes pass.
- HIGH switchGate.ts:135/:372, shellAlone.ts:224: holds() accepts ANY recorded pid per snapshot -> snapshot 1 shows only pid 41, snapshot 2 only pid 42, key written; a snapshot with the proven pid plus another possible reader also passes. Probes new/different-brackets, new/foreground-ambiguity.
- HIGH switchGate.ts:410: proveLaunch records a pid that took the foreground after the launch exited and a fresh verified prompt returned; deadline not re-checked after the OS query. Probe new/launch-after-fresh-prompt got [42].
- HIGH mcpServer.ts:1994 / index.ts:4694 / agentProof.ts:15: announce body names terminal + pid; never bound to the adapter's real parent; no process creation identity -> claim survives pid reuse while the pane stays open (static).
- HIGH switchGate.ts:183: ConPTY rule accepts any cursor line at/below the mark's row matching tail+draft -> mark, PS> , hard CRLF, PS> passes empty-draft with no new mark. Probe new/conpty-hard-row.
- HIGH terminalManager.ts:312 / shellIntegration.ts:647: bash gets the nonce at spawn and clears it in the first PROMPT_COMMAND, after startup files ran -> a program started by .bashrc inherits it (confirmed with a dummy nonce on bash 5.3).
- MEDIUM accountSwitch.ts:617: typeIntoBox Ctrl+U cleanup without checking the box text -> user text typed before the echo check can be cleared (static).
