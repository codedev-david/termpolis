# TERMQUERY: terminal queries answered exactly once, and never from a replay

## The bugs (found by HOLD-C, evidence at release/1.63.x 1ec60836; re-verify on origin/main)
Shells and TUIs ask the terminal questions and wait for the reply. Examples: .NET pwsh on Linux/macOS sends DSR 6 (`ESC[6n`) before every key and waits ~1 s; vim/neovim/fish also send DA1 (`ESC[c`), DSR 5, DECRQM and OSC 10/11 colour queries. The only answerer in Termpolis is xterm.js in a mounted TerminalPane, through `term.onData` (TerminalPane.tsx:1591). Nothing in main, ptyHost, remoteBridge or shared answers.

1. **No pane, no answer.**
   - Hidden swarm workers and the conductor (`hidden: true`, App.tsx:654, conductorManager.ts:128) never get an xterm: TabView.tsx:22, GridView ~103, terminalStore.ts:315-366.
   - With Settings open, App.tsx:1065 renders only SettingsPane and unmounts every TerminalPane.
   - pwsh on Linux/macOS there stalls ~1 s per key and reads junk. A worker account switch (SwarmWorkerAccounts.tsx:25, AccountMenu.tsx:85-87) types into exactly such a terminal.
2. **Stale answers on remount.**
   - A remount replays up to 32 KB of history (writeHistory, TerminalPane.tsx:237, called at :2004/:2007), and xterm answers every query in it again, with the cursor position at replay time.
   - The onData filter at :1594 drops only FOCUS_OUT, so these answers reach the shell as typed input.
   - Every remount does this: closing Settings, switching between split and tab view, and the like.

## Required outcome
- Every query gets exactly one answer, whether or not a pane is mounted. The answer must be correct: a cursor position matching the drawn screen, not a guess.
- No answer generated from replayed history ever reaches the pty.
- Investigate the phone path: does the Remote client also answer (a double answer)? Report it; the fix is in this repo only.
- Design it first and send the design to the lead before any code. Name who owns the screen model when no pane is mounted, how handover works with no double or missed answer at mount and unmount, and which query types are covered.

## Red
- Real-pty or fake-pty tests, red at base:
  - an unmounted terminal gets its `ESC[6n` answered;
  - a remount replaying history containing queries writes nothing to the pty;
  - a mount and unmount racing a query answers it exactly once.
- An e2e that opens Settings while a pwsh-like query loop runs, on Linux and macOS.

## Gates (standard)
Same as opendiff-brief.md's Gates section, except: the branch is `wip/termquery` from origin/main, there are no world soaks, and the matrix rows run on 3 OSes. The report stays under 300 words.
