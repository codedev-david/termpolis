# Lumopolis: fix the 10 bugs the real-app film run found (2026-11-18)

**Why:** a Playwright recording of the real app (built from main at 3bda338d) mapping the Termpolis repo itself found the
bugs below. The film for Termpolis 2.0 is about to be cut from this footage, and David's standard is
"100% to the design spec", "i want this thing solid". The headline moment failed on camera: asked
"What happens when I press Enter in a terminal?", the real agent answered "the project data doesn't explain... I can't
tell you" because the parts weren't described (bug 2). Fix them all, properly, at the root.

**Read first:**
- The video run report: `C:\Users\DavidEngelhart\OneDrive - MSI\Documents\Work\Termpolis\Supporting files\Lumopolis - Video run report - 2026-11-18.md`. It has the "Bugs and findings" section with the code pointers, and the run notes.
- The screenshots it cites, in the same folder (`Lumopolis - NN ... - 2026-11-18.png`). Look at them.
- The spec: `docs/superpowers/specs/2026-11-15-world-view-design.md`. It is the authority on the intended behaviour.

## The bugs

1. **A mapped repo never gets technology chips.**
   - `compile.ts` keeps a building's stack only when every entry is a glossary key (`stack.filter(known)`). On this repo, 0 of 60 buildings kept one.
   - Make mapped repos get real chips: map detected stacks to glossary keys, or extend the glossary.
   - Check: a mapped repo like Termpolis (TypeScript, React, Electron, Node.js, Three.js, SQLite…) shows chips on its building cards.
2. **Labelling covers few parts.**
   - With the real agent: 0 of 60 buildings had a "what it does", 8 of 60 had a how or why, and 3 of 600 lines had a how or why. Cards read "Not described yet".
   - The run notes are contradictory: a later run logged "what-it-does 60/60". So find out what is really happening. Possibilities: the prompt asks for too little, the output is truncated, items are dropped by validation (the evidence-citing rule from world-label-v3?), batches are skipped, results don't merge into the doc, or the card reads the wrong field.
   - Use systematic debugging and evidence. Do not guess.
   - Fix it so that a real labelling run on a repo like this one describes essentially every building, and a good share of the lines, within the token budget the spec sets.
   - If the spec's budget truly can't cover it, say so in the report with numbers.
   - You MAY run the real Claude Code agent against a small repo to verify. Keep the cost modest.
3. **Ask answers show markdown literally** (`- **TerminalPane** ...`).
   - Render a safe subset: lists, bold, italic, inline code and paragraphs, with no raw HTML injection.
   - Or make the prompt forbid markdown and strip it as a fallback.
   - Rendering the subset is preferred, because it keeps the sentence-by-sentence reveal and the action playback working.
4. **Legend cargo labels are cut mid-word** (`MAX_CARGO = 40` plain slice in `label.ts`).
   - Truncate at a word boundary with an ellipsis, or let the legend wrap.
   - No label anywhere should end mid-word.
5. **A double-click on the canvas selects page text** (the "Legend" heading stays highlighted).
   - Prevent text selection from canvas gestures, using user-select on the canvas container or preventDefault on the mousedown that starts a double-click.
   - Text in cards and answers must stay selectable.
6. **Explode is undone by a world reload, and the first double-click can miss.**
   - `load()` in `createWorldViewer.ts` clears the exploded building, the selection and the open card on every reload. Keep them across a reload when their ids still exist.
   - Also find out why a double-click on a building that isn't selected yet doesn't explode it (it missed 2 of 2 tries). It probably fights the click→select→camera-flight sequence. Make the first double-click work.
7. **District subtitles overlap** at the overview distance. Lay them out or cull them so neighbours never draw over each other: hide the lower-priority subtitle, or offset it.
8. **With labelling on, a live change waits for labelling.**
   - The watcher's recompile blocks on the labelling model before it saves: no toast within 90 s with the real agent, against 5 s with labelling off.
   - Spec §5.7 wants changes to land live. The structural update must save and draw at once; labels follow asynchronously and merge in when they arrive. They must not undo the user's view state; see bug 6.
9. **The change toast is hidden behind the Ask bar** (`.lw-toast`, z-index 2, bottom 16px). Move it so it is visible and never overlaps the Ask bar or the legend, and check it at 1920x1080 and at a small window.
10. **Home says "No worlds yet" right after mapping.** Recent worlds must list a world as soon as it has been mapped. Find why it isn't listed (not saved to the recents list? not refreshed?).

## Rules

- **TDD.** For each bug, write a failing test that reproduces it first, then fix.
- **Coverage.**
  - Lumopolis files stay at 100% lines, functions, branches and statements, with no exclusions and no ignore comments.
  - The repo gates (lines 97, functions 96, branches 95, statements 96) must hold. Never lower a threshold.
- **Checks.**
  - TSC for node and web is clean, eslint reports 0 errors, and the renderer stays ES2020 (no `.at()`).
  - The world e2e specs pass, at least world-view, world-visual and world-engine. Add e2e assertions where a bug is visual: toast visibility via `elementFromPoint`, no selection after a double-click, explode surviving a reload.
- **Spec.** Update it only if a fix genuinely changes designed behaviour, and say so.
- **Commits.** Commit directly to main in small logical commits, with messages like `lumopolis: <plain sentence>`. Push after each green local run.
  - Never force-push, never run npm install, and never create branches.
  - End every commit message with: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
- **This is a monitored corporate laptop.**
  - NEVER run process or network enumeration (pgrep, tasklist, Get-Process, wmic, netstat, Get-NetTCPConnection).
  - NEVER read credential stores or token files, and never put credential words in grep or rg command lines.
  - Wait on background jobs by PID with `wait`, or poll a file you wrote.
- **Environment.**
  - Before vitest, unset `PROMPT_COMMAND` and `TERMPOLIS_LIMIT_CHOOSER`, and put `C:\Program Files\Git\cmd` on PATH.
  - A flaky single test (mainIpcTerminal, worldAnnotations, mainDisconnectAgentsExit) should be re-run alone before you believe it.
- **No subagents.** Do the work yourself.

## Report

Write the report to `.superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/film-bugs-report.md`. For each bug, give the root cause, the fix, the test, and the commit. Add the coverage numbers and the e2e results. For bug 2, add the before/after labelling coverage counts from a real run.

Return only: status, commits, a one-line test summary, and concerns.
