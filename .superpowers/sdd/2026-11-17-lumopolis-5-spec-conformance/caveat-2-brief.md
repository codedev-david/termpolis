# Caveat 2: every line says which way it runs; a big building says why it is big

David, 2026-11-18, verbatim: "lets have a note in the oversize building stating why, we should call out if the communication runs both ways or not". These must ship before 2.0. Make two commits, one per part.

## Part A: direction on every line card

**Today:**
- `compile.ts:334` and `:641` always set `twoWay: false` on code-world edges, so "(both ways)" never shows (cards.ts:108, cardText.ts:65).
- A one-way line says nothing about direction.
- Design worlds: designPatch.ts:244 sets `twoWay: false`. A plan an agent writes through `world_propose` may set it.

**Requirements:**
1. **Compile:** a built line is `twoWay: true` when the reverse line (to→from) also exists in the same world. Set it on both lines. Keep both lines and their ids, so the label cache and layout do not change. Do the same for a proposal's or design's lines when the reverse is among them. Keep an explicit `true` an agent wrote.
2. **One shared helper in src/shared/world/cardFacts.ts**, for example `direction(doc, e)`. It returns the direction sentence both cards use, so the HTML card (renderer engine cards.ts) and the agent's text card (main cardText.ts) cannot differ. Three honest cases:
   - **Both ways:** the reverse line exists (or twoWay is true). Example: "Both ways: Renderer reaches Main, and Main reaches Renderer." Make the reverse line's endpoint a clickable link, the way `nodeLink` works, so a person can open the other line.
   - **One way, with replies:** only from→to exists, but the code shows request-and-reply boundaries on it. Example: "One way, with replies: Renderer asks and Main answers."
     - Decide which `via` kinds qualify only from what the detectors actually record. Read src/main/world/detectors/*: does ipc distinguish invoke/handle from send/on? HTTP client, MCP?
     - Do not guess. If a kind cannot tell a request from a push, it does not qualify.
   - **One way:** otherwise. Example: "One way: only Renderer starts it; Main never reaches back."
   - For a planned line (no code), say only what the plan says: "Both ways (planned)" or "One way (planned)".
3. Show it as its own clearly labelled row ("Direction") near the top of the line card, replacing the bare "(both ways)" suffix. The agent text card gets the same sentence.
4. **Optional:** if the renderer animates flow particles along a line, a both-ways pair should visibly flow both ways. If that is not cheap, leave it and say so in the report.

## Part B: a note on a big building that says why it is big

**Today:**
- group.ts caps a project at `DEFAULT_MAX_BUILDINGS` (60). It does this by folding the smallest buildings into their densest neighbour (step 4 of its header comment). It also merges dense clusters (step 3).
- Floors cap at 12 (label.ts `MAX_FLOORS`); the rest go to an "other" floor.
- A building can end up with hundreds of files, and its card never says why.

**Requirements:**
1. **group.ts records, per building, how it grew.** Keep it to plain facts the code knows:
   - what it started as: a process entry, a channel service, a name family or a folder
   - how many clusters merged into it for density
   - how many smaller buildings were folded in by the cap, and that the cap is 60
   Carry this through compile into the WorldDoc's Building as an optional field. Update shared/world/types.ts and validate.ts, and keep old stored docs valid (the field is optional).
2. **The card shows a "Why it is this big" note** when the building is big. Pick the rule and state it in the report. A reasonable rule: it holds at least 2x the project's median files and at least 20 files, or anything was folded in by the cap. The note states only facts, for example:
   "212 files. It started as the src/main folder's name family "terminal", 5 dense clusters merged into it, and 14 smaller groups were folded in because Lumopolis shows at most 60 buildings per project. Double-click to see its floors."
   If the floors hit the cap, also say how many files are on the "other" floor.
3. The note goes in both cards through one cardFacts helper (same rule as Part A).
4. Never claim a reason the grouping did not record.

## Tests (TDD: each written first and seen failing)
- **Compile:** a reverse pair gives twoWay true on both lines. A single line stays false. An explicit design twoWay true is kept.
- **The direction helper:** each of the three cases, the planned wording, and the reverse-line link in the HTML card.
- **The agent card:** cardText shows the same sentences.
- **group.ts:** the growth facts for a cap-folded building, a density-merged one and a plain one. They are deterministic.
- **Size note:** shown or hidden per your rule, with exact text for one case, and an old doc without the field loads.
- Update existing tests that assert "(both ways)".

## Done means
- 100% lines / branches / functions / statements on every touched Lumopolis file. Never lower a threshold or add an exclusion.
- tsc (node and web) and eslint are clean.
- The world e2e passes locally (tw3.sh / tw4.sh swap; restore before commit).
- Commits to main named `lumopolis: <plain sentence>`, staged by explicit path, with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. If the push is rejected, `git pull --rebase`; never force.
- CI is green (`gh run list --json headSha,status,conclusion,workflowName`).
