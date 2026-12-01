# WPS: Git safety. A planted .git folder never runs a program on its own.

This is part of the Termpolis 2.0 (Lumopolis) release work, on main. The controller has ruled it a **release blocker**.

The issue predates Lumopolis: the git dot, the change rail, the status bar and the ContextPanel have always run git without these flags. Lumopolis added the world-head `status` and the CI `diff-tree`.

## The problem
Read `.superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/wp1-round2-rereview.md`, section 4, "Security sweep". It has the spawn table, the measured attack vectors, and a recommended fix.

In short:
- 45 git spawns in `src/main` run in a user's project folder without the full safety flags.
- 25 of them can be made to run a program by a planted `.git/config`, a hook, or a committed `.gitattributes`.
- The worst is the git dot and rail, `status --porcelain -b -z` (index.ts:2257 / :2239). Opening a terminal in, or `cd`-ing into, such a folder runs the program on every poll, with no user action.
- The threat is a repository that arrives WITH its `.git` folder: an extracted archive, a shared or network folder, a USB copy. On Windows, `safe.directory` does not help.

The reviewer measured these vectors with git 2.56.1:
- `core.fsmonitor`;
- `filter.<x>.clean` and `filter.<x>.process`. These run on `status` even with all four current safety flags set;
- the `post-index-change` hook;
- `diff.external` and `diff.<x>.textconv`;
- `log.showSignature` together with `gpg.program`.

## Requirements (binding)
1. **Automatic and display-only commands never run a program configured by the repository.** That is the git dot, rail, status bar, ContextPanel, MCP `get_git_status`, the Lumopolis world head and CI lookup, labels, and every user-clicked diff, show or log that only displays output.
   - "Configured by the repository" means its local `.git/config` (including anything it pulls in through `include`/`includeIf`), its hooks, its `.gitattributes`, and its `info/attributes`.
   - Per the reviewer: prefix read-only commands with `-c core.fsmonitor=false`, `-c core.hooksPath=<null device>` and `-c log.showSignature=false`. Add `--no-ext-diff --no-textconv` to display diffs, shows and `log -p`.
   - Neutralise filter drivers on read-only commands. Choose a mechanism and record a Ruling, after measuring the options: reading the repo-local `filter.*` names and blanking each, `GIT_CONFIG_PARAMETERS`, `diff-index` plus `ls-files`, or something better. Reading config never runs a program; confirm that for the method you choose.
2. **Real repositories keep working.**
   - A git-lfs repository (filters in the user's GLOBAL config, as `git lfs install` sets them) shows correct status: no false "modified" files, and the change counts match plain git.
   - Filters and hooks the user installed globally are trusted. Only repository-supplied ones are neutralised.
   - Repo-local filters that a user set themselves (for example `git-crypt unlock`) may display in a degraded way on display commands, such as binary diffs. They must never be broken on mutating commands. Document this.
3. **User-initiated mutating commands keep the user's real behaviour.**
   - `add`, `reset`, `checkout`, `apply`, `reset --hard`, `commit`, `pull` and `push` keep their filters, hooks and the helper config.
   - Blanking a clean filter on `add` would commit raw content into an LFS repository. That is data corruption and must not happen.
   - Do not add a trust prompt or any new UI. If you conclude one is needed, write the case and proposed wording in the report for David instead.
4. **One chokepoint.**
   - Put the read-only prefix in `safeGitAsync` (gitCommand.ts) and `cachedGit` (gitCache.ts), or in one builder both use, keyed on the subcommand.
   - Lumopolis's `gitLogin` `safetyFlags` and the repoFileList builders should share or extend the same source.
   - Correct the wrong comments at index.ts:4541-4544 and :2776.
5. **A guard test,** in the style of endpointActivityGuard, that fails if any git spawn in `src/main` builds a read-only argv without the prefix, or a display diff without `--no-ext-diff --no-textconv`.
6. **A real-git attack harness,** as an integration test run on all three CI OSes.
   - In a temp repository, plant each vector. Each planted "program" is a script that writes a marker file, `.cmd` on Windows and `sh` elsewhere.
   - Drive every automatic and display path through the real functions, not through argv strings.
   - Assert that no marker file ever appears.
   - Include the positive cases: a real-LFS-style global filter keeps status correct, and a mutating `add` still runs the global clean filter.

## Tests and proof
- The harness and guard above. Unit tests for the builder.
- The existing git e2e (git-dot, change rail, ContextPanel) stays green.
- The coverage gates hold: 97/96/95/96 overall, and Lumopolis files at 100%.
- The report lists every spawn site from the reviewer's table with its new state: prefixed, by design, or not reachable. It also lists any site the reviewer missed.

## Constraints (binding)
- **New user-facing wording:** none ships without David's sign-off. List every new or changed string as old → new.
- **Code:**
  - Main-process work stays async. No new MCP tools. Keep the endpointActivityGuard, installer-update and mainThreadScan gates green.
  - The renderer is ES2020.
- **Monitored corporate laptop:**
  - Never run process or network enumeration.
  - Never put credential-like words in shell commands or grep patterns. Search for "helper", not the other word.
  - Never set CI=true. Never npm install.
  - Planted-program test scripts must only write a marker file inside the temp folder: nothing else, and no network.
- **Vitest:** `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER`, and prepend `/c/Program Files/Git/cmd` to PATH. Run the main* suites alone.
- **e2e:**
  - Before building, run `bash C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/6355b06f-46c4-49bb-9195-9ad9d43ad305/scratchpad/tw3.sh`, and run `tw4.sh` after.
  - NEVER commit postcss.config.js, src/renderer/src/index.css, tailwind.config.js, film-bugs-report.md or .superpowers/.
  - Hold the lock and run in one foreground command: `until mkdir /c/Users/DavidEngelhart/repos/termpolis-e2e.lock 2>/dev/null; do sleep 60; done; <run>; rmdir /c/Users/DavidEngelhart/repos/termpolis-e2e.lock`. Release it even on failure.
- **Commits:**
  - Commit and push directly to main. No branches, no PRs, never force-push.
  - Stage by explicit path. Never `git add -f`.
  - Use `git commit -F <file>`. The message is "lumopolis: <one sentence>", or "git: <one sentence>" for non-Lumopolis sites. It ends with "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>". LF line endings.
  - After pushing, watch Tests until it is green.
- **Scope:**
  - Do not dispatch subagents.
  - Do not touch WorldView.tsx, threeRenderer.ts, WorldToolbar.tsx or the exported-page controls.

## Report
Write `.superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/wps-report.md` with:
- the site table and the new state of each site;
- the Rulings, including the filter mechanism and the measurements behind it;
- the harness results per vector, per OS;
- the LFS check;
- the tests;
- the CI run id;
- the wording list;
- your concerns.

Return only: status, commits, a one-line test summary, and concerns.
