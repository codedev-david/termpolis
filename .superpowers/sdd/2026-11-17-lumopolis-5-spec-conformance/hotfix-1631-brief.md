# HOTFIX 1.63.1: the memory pointer still lands, unsent, on a new terminal's input line

## Report from David (2026-11-24)
"I keep getting this in the input line whenever I launch new terminals. I thought we fixed this behavior. We need to release a patch version 1.63.1 before the whole 2.0 release, fixing this bug."

Screenshot: `hotfix-1631-screenshot.png` in this folder (read it). The agent's input line (a `>` prompt) holds, unsent, with the cursor after it:
`Termpolis: memory — call the termpolis MCP tool memory_primer with cwd set to 'C:\Users\DavidEngelhart\SIMPLILEARN_CONTENT' and read it as background only — do NOT act on it ... Reply exactly "Memory loaded." then wait. ...`

David runs the released **v1.63.0** (the latest release, tagged 2026-11-14, commit 98eb3b5a). Note:
- Every terminal profile launches Claude Code. His `claude` shell function adds `--dangerously-skip-permissions`, and Termpolis wires a SessionStart memory-primer hook into the shared ~/.claude settings.json.
- So Claude already gets memory with nothing typed. Typing the pointer into it is wrong.

## What we know
- Text source: `src/renderer/src/hooks/useAutoPrimer.ts` (around line 108 on main).
- After v1.63.0, main gained two fixes that never shipped:
  - `1590638c` "memory: no launch pointer typed into a terminal's first input line" (the agentLaunchPending gate, and launchPrimed re-read right before the paste);
  - `6e460c01` "memory: a failed launch leaves its terminal unprimed; Past AI Sessions too".
- Other primer-related history to read: `git log -- src/renderer/src/hooks/useAutoPrimer.ts`, and the termpolis memory (memory_search "memory pointer input line").
- Main (origin/main) holds ~600 commits of unreleased 2.0 (Lumopolis) work. It must NOT be released.

## Task
1. **Root cause** for David's case, on v1.63.0 code (superpowers:systematic-debugging style; evidence, not guesses).
   - Which path typed the pointer? Termpolis-launched Claude via a terminal profile, Claude typed by hand, a restored session, a pane remount, or compaction.
   - Why was it left unsent?
   - Check every caller that writes primer text.
2. **Does main's code fix this exact case?** Prove it with a unit test that reproduces the screenshot's path: it fails on v1.63.0 code and passes with the fix. If main's fixes don't cover it, write the missing fix. It goes on main too, as a separate commit, after the hotfix.
3. **Build the hotfix** in worktree `C:\Users\DavidEngelhart\repos\termpolis-wp7`:
   - run `git fetch origin --tags`, then `git switch -c hotfix/1.63.1 v1.63.0`;
   - cherry-pick 1590638c and 6e460c01, plus anything they need, keeping it minimal;
   - add the new fix and its test if one is needed;
   - bump package.json (and package-lock.json's top-level version fields) to 1.63.1;
   - add the release notes the repo keeps per version: find how v1.63.0 did it (`git show --stat 98eb3b5a`: CHANGELOG, whats-new, docs). Wording plain and short, e.g. "Fixed: the memory message no longer appears on a new terminal's input line."
4. **Verify on the laptop:**
   - the 3 typecheck scripts;
   - eslint on touched files;
   - vitest on every touched test file (useAutoPrimer, agentLaunch, aiProfiles, PastAISessions*), plus any main* suites alone, under the vitest env rules;
   - coverage must not drop: the repo gates are lines 97, functions 96, branches 95, statements 96, and must never be lowered.
5. **Release mechanics:**
   - Read `.github/workflows/release.yml` and the Tests workflow.
   - Will a `v1.63.1` tag on a commit that is NOT on main build, sign (eSigner), publish and auto-update correctly? Check for any main-ancestry check, the draft-first gate, and whether Tests runs on the tag or the branch.
   - Is `latest.yml` / `app-update.yml` updated so 1.63.0 installs update to 1.63.1?
   - After 1.63.1, main's package.json must not stay below the released version. Propose what main should carry (e.g. 1.63.1 now, 2.0.0 at release), but don't change main.
   - Push the branch as `hotfix/1.63.1` to origin (a hidden-ish branch is fine) so CI can run on it, if Tests runs on branch pushes. Otherwise push `refs/batch/hotfix1631` and say how to get CI to test it.
   - Do NOT push a tag and do NOT push to main. The controller does both.

## Rules
- Commit messages start with "memory: " or "release: ", end with "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>", use LF line endings, and go through `git commit -F <file>`.
- Stage by explicit path. Never `git add -f`, never git stash, never commit postcss.config.js, src/renderer/src/index.css, tailwind.config.js, film-bugs-report.md or .superpowers/.
- Never npm install, never npx; run tools via `node node_modules/...`. The worktree's node_modules is main's: if a v1.63.0 tool version mismatch blocks a check, say so.
- Vitest:
  - `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER` first;
  - prepend `/c/Program Files/Git/cmd` to PATH;
  - run main* suites alone;
  - never run the full suite on the laptop.
- Main-process code stays async (no *Sync). Do not dispatch subagents.
- This is a monitored laptop:
  - no process listing (tasklist, Get-Process, wmic, ps), and no netstat;
  - no reads of credential stores or of other apps' credential files (~/.claude/.credentials.json and the like);
  - never put words like password, credential, token, secret, oauth or keyring on a command line.

## Report
Write `hotfix-1631-report.md` next to this brief. Cover:
- the root cause and its evidence;
- whether main's fixes cover it;
- commits, test results and the release-mechanics findings;
- the exact steps the controller should run to release.

Return only: status, the cause in one line, the hotfix head sha, and whether main needs an extra fix.

## ADDENDUM (David, 2026-11-24): fix #2 for the same 1.63.1 patch, the stale "out of usage" label
David's words: "When an account reaches a time window of usage, this label does not update when that time is expired, meaning when we can have usage again. Either this should update or we should not have this label there at all. Include this fix in that 1.63.1 as well."

- **Screenshot:** `hotfix-1631-limit-label.png` in this folder. The sidebar's Claude Code "Launch on" list shows `codedev  out of usage` with no reset time, although codedev's window has passed and it has usage again.
- **Code in v1.63.0:** `src/renderer/src/components/Sidebar/AIProfiles.tsx:326-328`. It renders `isAccountLimited(r, Date.now())` and `untilText(...)` at render time, so nothing re-renders the row when `resetsAt` passes.
- **Leads.** No reset time is shown, so check where codedev's record came from:
  - the limit has `resetsAt === null`, together with the "how long an account stays out of usage when no reset time is known" setting in `src/shared/agentAccounts.ts`;
  - `limitedOutside`, the failover hook's `~/.claude/.limited-<account>` marker files, which `src/shared/accountLimits.ts` and `src/main/accountsIpc.ts` read;
  - an expired limit that main never clears.
  
  Find out which of these it is, with evidence. It may be more than one. Check every place that shows this state, so they all agree: the sidebar row, `accountsView.ts`, `accountMenu.ts`, Settings ▸ Accounts, and the launch-ask sheet.
- **Required behaviour:**
  - The moment an account's window ends, every label drops "out of usage" by itself, with no restart or click. A timer set to the next `resetsAt` is fine; a fast poll is not.
  - An account with no known reset time must not show "out of usage" forever. It expires after the configured default and then clears the same way.
  - A marker from the failover hook counts only for the 5 h window the hook writes it for. Check the marker's mtime or contents.
  - Main's stored record is cleared or ignored once expired, so the launch path, the ask sheet and the chooser also treat the account as free again.
- Write tests for each case, using fake timers for the self-update.
- **Wording:** keep the existing sentences. No new user-facing wording without David's sign-off: if a sentence must change, keep the old one and list the proposal in the report.
- **Main:** if main has the same bug (it does at `AIProfiles.tsx:328` today), the fix also goes onto main as a separate commit after the hotfix, through the controller. Say whether it cherry-picks cleanly onto origin/main.
