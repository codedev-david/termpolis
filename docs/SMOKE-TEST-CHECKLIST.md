# Termpolis Release Smoke Test Checklist

> **How to use:** Copy this checklist into a new GitHub issue (or print it) before each release. Work through every item with real agents and real shell sessions -- not mocks. Check each box as you go. If any item fails, file a bug and block the release until resolved. Mark items N/A if the feature or platform is not available in your test environment.

---

## Pre-flight

- [ ] Clean install: delete `session.json`, start fresh
- [ ] Verify app launches without errors
- [ ] Welcome screen appears
- [ ] Real-Claude relay suite passes against the installed Claude Code: `npm run test:real-relay` (uses the signed-in `~/.claude-codedev` profile; never answer a sign-in screen it stops on). It covers the background handoff note, the real quit and the new session. If it warns that Claude Code is newer than `CLAUDE_CODE_VERIFIED`, a pass means the newer version is proven: bump the constant in `src/shared/claudeScreenMarkers.ts`. A failure means Claude Code changed something the relay depends on, so fix that before releasing.

## Agent Launch (test with each installed agent)

- [ ] Launch **Claude Code** from sidebar -- directory picker opens, trust prompt auto-confirms, agent starts
- [ ] Launch **Codex** from sidebar -- trust prompt appears, agent starts
- [ ] Launch **Gemini CLI** from sidebar -- slower startup expected, agent starts
- [ ] Loading overlay appears and dismisses for each agent
- [ ] Agent detection: status bar shows correct agent badge for each running agent
- [ ] Not-installed agent: InstallHint modal appears with correct install instructions

## Terminal Features

- [ ] Create terminal via Add Terminal modal
- [ ] Copy/paste works (Ctrl+Shift+C / Ctrl+Shift+V)
- [ ] Context menu appears on right-click with expected actions
- [ ] Command autocomplete: type `git`, see suggestions
- [ ] Command fix: type `gti` instead of `git`, see correction banner
- [ ] Export terminal output to file
- [ ] Drag a file onto the terminal -- path is pasted
- [ ] Clickable URLs in terminal output open in browser
- [ ] Output pinning works
- [ ] Command history search (Ctrl+Shift+H) opens and filters correctly
- [ ] Command palette (Ctrl+K) opens and commands execute

## View Switching

- [ ] Switch to split view -- all terminals visible in grid layout
- [ ] Switch back to tabs -- correct content displayed per tab
- [ ] No "confused tabs" bug (each tab shows its own terminal content)
- [ ] Close a terminal in split view -- remaining terminals reflow correctly
- [ ] Close a terminal in tab view -- next tab activates
- [ ] Rapid toggle between split/tab view (5x) -- no freeze or visual corruption

## Swarm

- [ ] Open swarm dashboard (Ctrl+Shift+S)
- [ ] Wizard opens: select 2+ agents, describe task, review routing
- [ ] Launch swarm -- agents receive task prompts, split panes are created
- [ ] Dashboard shows agents, tasks, and messages updating
- [ ] Clear swarm works and cleans up all panes

## Session & Workspaces

- [ ] Save workspace with 2+ terminals
- [ ] Restore workspace -- all terminals reopen at correct directories
- [ ] Close app with agent terminals running, reopen -- agents re-launch at correct cwd
- [ ] Session restore shows Welcome screen during loading

## Settings & Themes

- [ ] All 7 themes apply correctly (visual check)
- [ ] Font size change takes effect immediately
- [ ] Keybinding customization works and persists
- [ ] Default shell change persists across restart
- [ ] Settings → Processes scans on open ("N processes scanned at …"); Termpolis and its own shells are not listed
- [ ] Processes (Windows): in a PowerShell terminal run `Start-Process "C:\Program Files\Git\bin\bash.exe" -ArgumentList '-c "sleep 999"' -WindowStyle Hidden`, close that terminal, wait 5 minutes, **Refresh** — it is under Leftover shells & tools, "parent exited", STUCK, with child processes; **Kill selected** → confirm → it is gone after the re-scan
- [ ] Processes (Windows): the same with `'-c "python -m http.server 8000"'` shows "serving port 8000" and no STUCK badge; kill it afterwards
- [ ] Processes (Windows): in a PowerShell terminal run `Start-Process node -ArgumentList '-e','setInterval(()=>{},1e9)' -WindowStyle Hidden`, close that terminal, wait 5 minutes, **Refresh** — it is under Leftover shells & tools, "parent exited", with no STUCK badge (a node from the Node.js install is marked stuck once it has run for an hour; one from any other folder never is); **Kill selected** → confirm → it is gone after the re-scan
- [ ] Processes (Windows): in a Git Bash terminal run `sleep 999 | cat`, wait 5 minutes, **Refresh** — nothing from that pipeline is listed; Ctrl+C it afterwards
- [ ] Processes (Windows): in a PowerShell terminal run `Start-Process cmd -ArgumentList '/c','claude'`, close that terminal, wait 5 minutes, **Refresh** — neither the Claude Code session nor its MCP servers are listed; exit it afterwards
- [ ] Processes (macOS/Linux): in a terminal run `nohup sleep 999 >/dev/null 2>&1 &`, close that terminal, wait 5 minutes, **Refresh** — it is not listed (an orphaned shell or tool is shown only while its tree holds git, a headless agent or an MCP server); `pkill -f 'sleep 999'` afterwards

## MCP Server

- [ ] MCP status indicator shows in status bar with the port in use (localhost:9315, or up to 9319 if taken)
- [ ] Claude Code can discover and use Termpolis MCP tools (run a tool call end-to-end)

## Linked machines

- [ ] **Codex edit job, network off, on each OS that will do the work (Windows especially).** Link two computers and give the asking one *edit* on the doing one. From the asking computer, have Codex run an edit job whose task is to fetch `http://127.0.0.1:9315/` (the doing computer's MCP port) and report the result: the job must fail to connect. On Linux and macOS Codex's sandbox (seccomp, Seatbelt) is expected to block it. On Windows it is not confirmed yet, which is why the pane calls a Codex edit job full access there; if the job connects, keep that copy. Use a test machine, not a managed work laptop: the check reaches a local service from a sandboxed process on purpose.

## Cross-platform (if available)

- [ ] **Windows:** all features above work
- [ ] **macOS:** all features above work
- [ ] **Linux:** all features above work

## Sign-off

- [ ] Version number is correct in About / title bar
- [ ] No console errors visible in DevTools (Ctrl+Shift+I)
- [ ] All automated tests passing (`npm test`)

---

**Tested by:** ___________________
**Date:** ___________________
**Version:** ___________________
**Result:** PASS / FAIL
