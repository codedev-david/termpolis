# ASKFLAKE: root-cause the new Windows flake in world-ask 6b

## Symptom
- Test: `e2e/world-ask.spec.ts:336` "6b. Esc mid-answer cancels the question and ends the agent process".
- On main 23977fb8 (CI run 45371037343, job e2e-windows (4)), it was FLAKY: the first try failed and the retry passed.
- The failure is at line 345. "Thinking" was visible, but no new mock-agent `.pid` file appeared in pidDir within 30 s (Received 0). The poll is: `await expect.poll(() => pidsNow().filter(...).length, { timeout: 30_000 }).toBeGreaterThan(0)`.
- At baseline 0abe6cab (run 45339016482) it passed on all 3 OSes, in 2.7 s on Windows.
- The release bar is zero flaky tests, so this needs a ROOT CAUSE and a fix. Do not raise the timeout and do not add a retry.

## Leads (unverified)
Batch 2 (0abe6cab..23977fb8) changed how Ask launches its agent:
- **AGT** (22e31f1b and the 2 before it): a read-only agent launch, and an MCP check with a 60 s pass.
- **PRC**: agent runs go through the proc host (procHost.ts / procClient.ts / processTree.ts), and the Ask cancel path changed.
- **WP3**: the world:get/compile error shape.

Work out which change delays the spawn, or stops it, past 30 s on Windows, or leaves the first Ask in a state where the mock never starts. Also check whether the first try left something behind that the retry did not hit, such as a cold-start cost paid once per app launch.

## Method
- Download the CI artifacts or logs of run 45371037343 for e2e-windows (4): `gh run view 45371037343 --log --job <id>`, and the trace or error-context if uploaded (`gh run download`).
- Read the mock agent the e2e uses and how its pid file is written.
- Reproduce on the laptop if you can: `node node_modules/@playwright/test/cli.js test e2e/world-ask.spec.ts --repeat-each=10 --retries=0`, after `npm run build` in this worktree. The laptop's Electron is 30.5.1 against a pin of 43; if that alone blocks the e2e, say so and reason from code and logs.
- If you need Linux, the `mcp__termpolis__linked_machines` tool reaches david-linux (Gemini agent, write=true, waitSec ≤ 50, ONE job at a time; another agent also uses it). Linux is not where it failed, though.

## Fix
- Fix the cause in product code or in the test, whichever is actually wrong, with a unit test that pins it.
- If the cause is a product delay a user would feel (Ask taking 30 s to start), that is a product bug: fix it there.

## Where
- Worktree `C:\Users\DavidEngelhart\repos\termpolis-shell`, branch t22/askflake at 23977fb8.
- Commit there. Do not push to main. You may push a hidden ref `refs/batch/askflake` for Linux.

## Rules
- Commit messages start with "lumopolis: " or "e2e: ", end with "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>", use LF line endings, and go through `git commit -F <file>`.
- Stage by explicit path. Never `git add -f`, never git stash, never commit postcss.config.js, src/renderer/src/index.css, tailwind.config.js or .superpowers/.
- Never npm install, never npx; run tools via `node node_modules/...`.
- Vitest: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER`, prepend `/c/Program Files/Git/cmd` to PATH, and run main* suites alone.
- Lumopolis files stay at 100% coverage.
- Do not dispatch subagents.
- This is a monitored laptop: no process listing (tasklist, Get-Process, wmic, ps), no netstat, no reads of credential stores or other apps' credential files, and never put words like password, credential, token, secret, oauth or keyring on a command line. The test's pid files are fine to read. The same no-process-listing rule applies on Linux.

## Report
Write `askflake-report.md` next to this brief, with the cause and its evidence. Return only: status, the cause in one line, and commits.
