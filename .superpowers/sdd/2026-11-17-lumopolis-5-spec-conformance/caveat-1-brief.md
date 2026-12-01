# Caveat 1: every building and every line gets a description

**Why:** David, 2026-11-18: "we need every part of a project scoped and labeled with how it all works together", and these caveats must be fixed before 2.0 ships. The spec's Goal 2 (docs/superpowers/specs/2026-11-15-world-view-design.md §2) already says detail cards cover *every* building and connection.

**Today:** src/main/world/label.ts.
- `planBatches` gives each building at most `EDGES_PER_BUILDING` (4) lines. The rest keep `fallbackEdge` forever: on the Termpolis map, about 90 of 600 lines are described. Their cards say "Not described yet; the code alone does not say why." (cardFacts.ts `NO_WHY_YET`).
- A building that does not fit `MAX_PROMPT_CHARS` alone, even with no excerpts (long member list or long names), "asks nothing, now or on any later pass" (label.ts:520-523). It is never described.
- The re-shoot's pass described 54 of 60 buildings. Two batches of three failed. The retry-once (`labelWithRetry`) went in after that run and has never been seen working on the real map.

## Requirements

1. **Every line is described.** After the building batches, every line that no building batch carried goes into line-only batches.
   - Each batch holds a bounded number of lines: you pick N, around 8 to 12, so the prompt stays well under the cap.
   - Give each line its endpoints' names and members, its `via` identifiers, and boundary excerpts where they exist.
   - Reuse `buildLabelPrompt` / `LabelBatch` if they can carry a batch with zero buildings. Otherwise extend them minimally and bump `LABEL_PROMPT_VERSION` only if the prompt text changes.
   - Line-only batches run through the same `pool` / `LABEL_CONCURRENCY`, retry and cache paths.
   - The building batches' lines stay chosen as today, so their prompts and caches do not change.
2. **No building is too big to describe.** A building's prompt must always fit.
   - When it would not, shorten what the prompt lists. For example: show the first K members and "and M more files", cap boundaries and names, and drop excerpts first as today.
   - The never-asked path goes away. A single building that still cannot fit after shortening is a bug to test for, not a case to accept.
   - Keep the halves split for multi-building batches.
3. **Still-undescribed parts get a second chance in the same pass.** After the whole pool, collect every building and line still on its fallback whose batch failed with 'retry'.
   - Ask them once more in smaller batches (1 building, or half the line batch) before giving up.
   - Do not do this for 'timeout' failures; those wait for the next compile, as today.
   - Log one `[world label]` line with the counts left undescribed, so the next filming run can prove coverage.
4. **Cost stays bounded:**
   - one labelling run per project, as today
   - cached batches are never re-asked
   - an incremental re-label (a grouping with only changed buildings) asks only for lines touching those buildings
   - tokens counted as today (`LABEL_NO_MODEL_MS` rule)
5. **The labelling progress the pane shows**, if there is a count (look in worldHost/worldClient for how "labelling" progress is reported), counts line batches too, so it does not sit at 100% while lines are still being asked.

## Tests (TDD: each written first, seen failing for the right reason)
- A building with more than `EDGES_PER_BUILDING` lines: every line ends up with a model description (fake llm), and the extra lines go out in line-only batches of at most N.
- A line whose both ends are outside an incremental grouping is still not asked (unchanged).
- A building whose member list alone exceeds `MAX_PROMPT_CHARS` (for example 3,000 long file paths) is asked. Its prompt is ≤ the cap and lists "and M more".
- The second chance: a batch failing 'retry' twice is re-asked as single-building batches. A 'timeout' is not.
- Cached line batches are not re-asked on the second pass. Token counts follow the existing rules.
- Update existing tests whose call counts change. Never weaken an assertion just to pass.

## Done means
- 100% lines / branches / functions / statements on every touched Lumopolis file (tests/electron/world*, tests/shared, tests/renderer/world). Never lower a threshold and never add an exclusion.
- tsc (node and web) and eslint are clean.
- The world e2e passes locally (it uses the tw3.sh / tw4.sh build swap; restore with tw4.sh before committing).
- One commit (or a few) to main, message style `lumopolis: <plain sentence>`, staged by explicit path, trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. If the push is rejected, `git pull --rebase` then push; never force.
- Watch CI with `gh run list --json headSha,status,conclusion,workflowName` until your commit is green.
