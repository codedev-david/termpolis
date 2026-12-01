# VISFLAKE: root-cause world-visual test 3, which fails its first try and passes on retry

## Symptom
- Test: `e2e/world-visual.spec.ts:805`, "3. this repository (Termpolis) keeps its labels apart and its clicks true". It calls `checkWorld('termpolis', path.resolve('.'), ['neon'])` with `test.setTimeout(420_000)`.
- It times out on its first try and passes on retry, failing at a different step each time.
- Seen on Windows, soak 45392764696 (3e7fdaa6, 3 of 6 copies): steps :650, :750 and :270.
- Seen on Linux, main CI runs 45316689545 (85d95ec2), 45323857321 (93bff27d) and 45371037343 (23977fb8): steps :386, :270 and :741.
- The release bar is zero flaky tests. We need the ROOT CAUSE and a fix. Do not raise the timeout, do not add a retry and do not shrink what the test checks.

## Questions to answer, with evidence
- Where do the 420 s go on a failing first try compared with the passing retry? Compile (the real repo, compiled cold), the checks, screenshots, waits, the resizes?
- Why is the retry faster? A warm compile cache, a world already saved, the OS file cache, or the app's own cache?
- Is a user-facing step slow, for example the compile of a large real repo or settling? If a user would feel it, fix it in the product. If the test does needless work, such as waits that are too long or serial steps it doesn't need, fix the test.
- Check the leftovers from earlier tests in the serial file: does test 3 inherit open panes, terminals or watchers?

## Method
- Read CI logs, artifacts and traces: `gh run view <id> --log --job <id>`, and `gh run download` for the traces and error-context of the runs above. Time each step from the trace.
- The spec logs `[world-visual]` lines, and the app logs compile timings. Use them.
- Laptop: `npm run build`, then `node node_modules/@playwright/test/cli.js test e2e/world-visual.spec.ts --grep "3\\." --retries=0`. The laptop has Electron 30.5.1 while the pin is 43. If that alone blocks it, say so and reason from CI.
- You may run soaks on GitHub with the existing "E2E soak" workflow (workflow_dispatch, ref main, the full sha of a hidden ref you push). Use `refs/batch/visflake` only.

## Where
- Worktree `C:\Users\DavidEngelhart\repos\termpolis-shell`. Run `git fetch origin refs/batch/b3`, then `git switch -c t23/visflake FETCH_HEAD`. That is batch 3 at 63f55ba7, which is about to land on main and which changes compile (WP4a).
- Commit there. Do not push to main.

## Rules
- Commit messages start with "lumopolis: " or "e2e: ", end with "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>", use LF line endings, and go through `git commit -F <file>`.
- Stage by explicit path. Never `git add -f`, never git stash, never commit postcss.config.js, src/renderer/src/index.css, tailwind.config.js or .superpowers/.
- Never npm install, never npx; run tools via `node node_modules/...`.
- Vitest: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER`, prepend `/c/Program Files/Git/cmd` to PATH, and run main* suites alone. Lumopolis files stay at 100% coverage.
- Main-process code stays async (no *Sync). The renderer is ES2020.
- Do not dispatch subagents.
- This is a monitored laptop: no process listing (tasklist, Get-Process, wmic, ps), no netstat, no reads of credential stores or other apps' credential files, and never put words like password, credential, token, secret, oauth or keyring on a command line.

## Report
Write `visflake-report.md` next to this brief, with the time breakdown, the cause and its evidence, and soak results, both first try and retries. Return only: status, the cause in one line, and commits.
