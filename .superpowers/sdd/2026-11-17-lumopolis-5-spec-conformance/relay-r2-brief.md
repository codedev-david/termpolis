# RELAY round 2 brief (lead ruling, 2026-11-30)

Review: Opus R1 (relay-review.md), LAND AFTER FIXES, 0 BLOCKING, 2 IMPORTANT. Codex is not run yet: david-linux is offline. It runs on the R2 heads once that machine is back.

I checked IMPORTANT 1 at 3b67ea9b. `memorySearch` adds the named rows whatever the options (swarmMemory.ts:2330-2334). `namedMemories` checks the project only for Claude notes (:2303). So the Lumopolis label search (index.ts:2869: strictProject, kind 'decision', a query built from repository names) can take in any project's note of any kind. Confirmed.

## Must fix (both lines, same patch)
- **R2-1: the id lookup is opt-in.** Add `SearchOptions.namedIds?: boolean`, default false. Set it only where an agent or a person types the query:
  - the MCP memory_search handler (the relay's path);
  - the UI memory search.
  
  Every other caller keeps today's ranking exactly: labels, related-memory, the primer, recall bench, anticipate and headless primers. Add it to searchCacheKey only if it can change a cached result. Named rows are not cached, so say which you chose and why.
- **R2-2: on the opted-in path, a named id also obeys `kind` and `strictProject`/project scope when the caller sets them.**
  - The MCP tool's own scope arguments still apply. If an agent passes project X and names a note from project Y, the note is not returned.
  - The relay prompt passes no scope, so it still finds its note.
  - If you think it should behave differently, argue it in the cause report before changing anything.
- **R2-3: cap named ids at 10 per query** (first 10 in order).

## Tests (red first, with run ids)
- label search (strictProject + kind) with a query that is a foreign note's id: not returned. Red at 3b67ea9b.
- related-memory over content that quotes ids: ranking unchanged versus no ids. Red at both heads.
- MCP memory_search with an id: still first. Through the real handler, not simulated (Opus gap "door-level filtering only simulated").
- named row has score 1 (pin).
- project/kind scope on the opted-in path; the 11th id is ignored.

## NITs
- The relay prompt adds: "If that id is not found, say so before doing anything else." Keep it shell-safe, and update the word-for-word pin.
- The others (id split rules and unnormalisable project) are noted in relay-review.md. No change.

## Then
- Mutants on every new branch (0 invalid).
- Changed-line coverage at each final sha, run through `.github/scripts/changedcov.cjs` once it is on main (WP6 is landing it). Until then, quote changedcov.py output in full.
- Static, the 3-OS suite on both lines, and CI-1 for both.
- A cause report before the runs, and a report under 300 words.
