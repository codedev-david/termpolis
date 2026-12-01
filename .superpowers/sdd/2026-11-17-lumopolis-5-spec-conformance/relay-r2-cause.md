# RELAY round 2: cause report (before any run)

Heads: 1.63.3 = 0e283b58 (batch/relay-1633), main = 3b67ea9b (batch/relay-main). Same source patch on both.

## Cause
Round 1 put the by-id lookup inside the core `memorySearch` (swarmMemory.ts), so every caller got it, whatever its query or scope:
- `namedMemories` checked the project only for Claude notes and never checked `kind`, `agentId`, `taskId` or `strictProject`.
- So the label search (main, index.ts:2869: `strictProject`, `kind: 'decision'`, a query built from repository names) could take in another project's note of any kind through a file named like an id (IMPORTANT 1, main only: 1.63.x has no label search).
- And `memoryRelated` by id (query = the source note's content), the recall bench, the primers and anticipate all treated ids quoted in their text as "named", putting those notes first at score 1 (IMPORTANT 2, both lines).

## Fix (both lines)
1. `SearchOptions.namedIds?: boolean`, default off. Only two doors set it, both in index.ts: the MCP `memory_search` handler (the relay's path) and the `memory:search` IPC (the Memory panel and its tour). Labels, related-memory, primers, the recall bench, anticipate, the borrowed-notes search and the headless primers do not, so their ranking is exactly as before round 1.
2. On the opted-in path a named note must pass `passesFilter(e, { ...opts, crossProject: false })`, which is the ranked path's own scope check: entity stubs, `agentId`, `kind`, `taskId`, and project (including main's `projectKeys` and `strictProject`). This replaces round 1's entity-only and Claude-note-only checks. `crossProject: false` means a named id never crosses the project the caller set, even under `crossProject` (no door sets both today). Downvoted at -3 or below, superseded and held-back rows stay out as before.
   - **One difference from the brief, argued here:** the brief names `kind` and project scope. I also apply `agentId` and `taskId`, because they are the MCP tool's own scope arguments too ("the MCP tool's own scope arguments still apply"). The relay prompt passes none of the four, so it still finds its note. If you want only kind and project, say so before the runs.
3. At most 10 distinct ids are taken from a query, the first 10 in order. The token loop stops there.
4. The relay prompt adds: "If that id is not found, say so before doing anything else." It stays shell-safe: no quote, `$`, backtick, `!`, `%` or `^`.

**Cache:** `namedIds` is not added to `searchCacheKey`. Only the ranked part is cached, and it never reads `namedIds`. Named rows are worked out fresh on every call, after the cache. So the flag cannot change a cached result, and leaving it out keeps one cache entry shared by the doors and the other callers.

## Tests (red first)
- **Store** (`swarmMemoryNamedId.test.ts`; the round-1 tests now pass `namedIds: true`):
  - Without `namedIds`, an id in the query is ranked like any other text: the note is not looked up.
  - Label options with a foreign note's id as the query: not returned. On main this uses `strictProject` + `kind: 'decision'`; 1.63.x has no `strictProject`, so it uses project + kind.
  - `memoryRelated` on a note that quotes ids ranks as the same note without them.
  - On the opted-in path, project, kind, agent, task, `strictProject` (main) and `crossProject` each hide a foreign or out-of-scope note, and with no scope the note is found from any project. The round-1 test "kind, agent and task do not hide it" is replaced by these, as R2-2 rules.
  - The 11th id is ignored.
  - pin: a named row has score 1.
- **Doors** (`mainIpcMemory.test.ts`, the real index.ts handlers: fillVisible, visibleNotes, applyCorrections, withBorrowedNotes):
  - MCP `memory_search` with the relay's own prompt serves the note first, at score 1.
  - The `memory:search` IPC does the same.
  - The two exact-argument forwarding tests gain `namedIds: true`.
  - **Limit:** under the doors, the store is a stub that returns the named row only when `namedIds` is set, matching what the store test pins. That harness mocks `fs` wholesale, so the real store cannot run beneath the doors there. The door filtering itself is real, not simulated.
- **Relay:** the exact prompt pins in `relay.test.ts` and `TerminalPane.test.tsx` change to the new text.
