# WP1 — Source discovery: every file a person can see gets mapped (+ scenario fixtures)

Part of the Lumopolis 2.0 edge-matrix work (spec docs/superpowers/specs/2026-11-15-world-view-design.md). It is the first of several edge work packages and runs on main.

## Read first
- `.superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/edge-matrix.md`
  - "Work packages", item 1 (WP1);
  - "Scenario fixture set (proposal)";
  - every matrix row the WP names (P07, P09, P10, P12, P16, P17, F02, F03, F04, F25, X08) and the scenario rows that use them.
- The matrix is an AUDIT, not the truth. Re-verify each named row against today's code (main HEAD) before you change anything. Record per row: confirmed, already fixed, or wrong, with file:line.

## Scope
1. **Fixture generator.**
   - Create `tests/e2e/fixtures/worldScenarios.ts`, with `makeScenario(name, baseDir): Promise<string>`, per the proposal table.
   - Build ALL table entries now, so that later WPs can reuse them. Gate `huge` behind `WORLD_SCENARIO_HUGE=1`, and generate `twenty-mb-file` at runtime.
   - Add a tiny wrapper so `tests/` integration tests can use it.
   - No network. Commits use `-c user.name=t -c user.email=t@t`.
2. **WP1 changes**, as the matrix lists them:
   - `git -c core.quotepath=false ls-files -z --cached --others --exclude-standard`, parsed for NUL-separated output;
   - for a non-git folder, a walk with a built-in ignore list, capped at 20,000 files, with a plain "showing the first N files" note in the pane;
   - submodules shown as one external part, or recursed into: pick one, record a Ruling in your report, and test it;
   - IGNORED_DIRS extended as listed;
   - when git is missing, a plain "needs Git" message instead of an error or an empty world.
3. **Tests.**
   - Unit: the ingest parser for quoted and `-z` output.
   - Integration: the snapshot over the fixture repos.
   - e2e: start `e2e/world-scenarios.spec.ts`. Open the `unicode-names`, `non-git`, `untracked`, `vendored` and `submodule` fixtures through the same path the Open-folder button uses (`world:map-project`), and assert:
     - the expected buildings exist (vendored folders absent);
     - no console errors.
   - Later WPs add rows to this spec, so make it table-driven.

## Constraints (binding)
- **New user-facing wording:** none ships without David's sign-off. List every new or changed string in the report as old → new, with the reason.
- **Code:**
  - The renderer and the exported page are ES2020: no `.at`, no `findLast`.
  - Lumopolis files keep 100% unit coverage. Repo gates are 97/96/95/96 and are never lowered.
  - tsc is clean, and eslint shows 0 errors.
  - No new MCP tools. Keep the endpointActivityGuard and installer-update gates green.
- **Monitored corporate laptop:**
  - Never run process or network enumeration.
  - Never put credential-like words in shell commands or grep patterns.
  - Never set CI=true. Never npm install.
- **Vitest:** `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER`, and prepend `/c/Program Files/Git/cmd` to PATH. Run the main* suites alone.
- **e2e:**
  - Builds use the Tailwind 3 stand-in. Run `bash C:/Users/DAVIDE~1/AppData/Local/Temp/claude/6c3e0b63df8cb4f2/6355b06f-46c4-49bb-9195-9ad9d43ad305/scratchpad/tw3.sh` before building, and `tw4.sh` after.
  - NEVER commit postcss.config.js, src/renderer/src/index.css, tailwind.config.js, film-bugs-report.md or .superpowers/.
  - One e2e run at a time on this machine. Acquire the lock with `until mkdir /c/Users/DavidEngelhart/repos/termpolis-e2e.lock 2>/dev/null; do sleep 60; done`, and `rmdir` it the moment the run ends.
- **Commits:**
  - Commit and push directly to main. No branches, no PRs, never force-push.
  - Stage by explicit path. Never `git add -f`.
  - Use `git commit -F <file>`. The message is "lumopolis: <one sentence>" and ends with "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>". LF line endings.
  - Wire the new e2e spec into CI so it runs on Windows, macOS (the Lumopolis job) and Linux. After pushing, watch Tests until it is green.
- Do not dispatch subagents. Do not touch WorldView.tsx, threeRenderer.ts, WorldToolbar.tsx or the exported-page controls: a parallel branch is rewriting them. If WP1 needs a pane notice, render it through the existing notice mechanism. If that truly needs a WorldView edit, keep it minimal and name it in your report.

## Report
Write `.superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/wp1-report.md` with:
- the row-by-row verification;
- the changes, by file;
- the Rulings;
- the tests;
- the CI run id;
- the wording list;
- your concerns.

Return only: status, commits, a one-line test summary, and concerns.
