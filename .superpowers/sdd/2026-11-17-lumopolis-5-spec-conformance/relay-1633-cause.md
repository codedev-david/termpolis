# RELAY 1.63.3: cause report (Fresh session does not pick up the handoff)

Date 2026-11-30. Base read: origin/release/1.63.x @ 4e1c92f5 (line numbers below are from that sha unless marked "main").

## Which button David means
There is no compact/compress button in the pane header. The only header button in this area is the relay chip
(TerminalPane.tsx:2563-2600 on release; main 2639-2666): after Claude compacts it reads "Compacted." with a
**Fresh session** button (offer raised from `onAgentFirstPrompt` with `afterCompact`, TerminalPane.tsx:2137-2144),
and in a long session "Long session. A fresh one saves N% a turn." (depth offer). That is the button. Flow 2
(`useCompactionReprimer`, useAutoPrimer.ts:705-742 main) has no button: it reacts to Claude's own compaction and
re-primes memory; nothing in it is reported broken and it is not the button.

## The flow, click to first turn
1. Click -> `startRelay()` (TerminalPane.tsx:2174 release).
2. `requestHandoff` (lib/relay.ts:70-90) pastes HANDOFF_PROMPT ("Write a handoff ... with memory_write ... Reply only
   with its id.") and polls the pane output for `mem-<ms>-<seq>-<hex>` (relay.ts:28-35). Works: memory_write stores the
   note and returns its id (swarmMemory.ts memoryWrite, id minted at :1528 area, `lexicalIndex.add(stored.id,
   stored.content)` :1567).
3. `launchFromHandoff` (relay.ts:93-104) Ctrl+C x3, waits on shellAlone, types
   `claude <carried flags> "Continue from handoff <id>: call memory_search for it first."` (relay.ts:44). Works: the new
   session starts and receives that prompt (resume/continue flags are dropped by carryLaunchArgs, launchCarry.ts:195-215).
4. New session calls `memory_search` with the id as the query. **This is where it fails.**

## Root cause: memory_search cannot find a memory by its id, and nothing else can either
- `memory_search` (mcpServer.ts:387-403, handler :1489) -> index.ts `memorySearch` handler -> swarmMemory
  `memorySearch` (release :2261). The ranking is dense embedding + BM25 over **content only**: the lexical index is fed
  `stored.content` (:1567), never the id; the vector is the content's embedding. The id string is not in the note's
  own content, so neither signal ties the query to the note.
- What a query of an id DOES match: every transcript mirror that quotes it ("assistant: mem-...", the user's "Write a
  handoff..." turn, later summaries), because those rows carry the id in their content. They fill the top 10.
- No tool reads a memory by id: memory_related(id) uses the entry's content as a query and DROPS the entry itself
  (swarmMemory.ts memoryRelated, main :2560-2563); memory_graph/memory_correct take ids but do not return the note.
- The first-prompt primer (memory_primer source 'prompt', askPrimerSearch -> memorySearch) has the same blind spot, so
  the primer does not inject the note either.

### Live evidence (David's real brain, this session, read-only memory_search)
- `memory_search("mem-1796005404191-2207-42a899")` (the lead's real handoff from 11-30) returned 10 rows; **the note
  mem-1796005404191-2207-42a899 itself is not among them**. #1 is `assistant: mem-1796005404191-2207-42a899`
  (score 0.998, a transcript mirror), then four transcript summaries quoting the id, then unrelated code-index chunks.
- A transcript row (mem-1795654890261-8514-610e73) records David after a relay: "i am compressing a handoff to save
  tokens" then "use that memory handoff and keep working": exactly the reported symptom, he had to type it himself.

So the fresh session gets the id back in a transcript line, never the handoff body; Claude either reports it can't find
the handoff, or answers with what little it found and waits. It does not carry on.

### Secondary (wording)
The first prompt says only "call memory_search for it first" (relay.ts:44); it never says to carry on with the
note's next step. With the lookup fixed this mostly works ("Continue from..."), but nothing tells the agent to keep
going without asking.

## main vs release/1.63.x
lib/relay.ts and launchCarry.ts are identical. TerminalPane relay code is the same (only line offsets differ).
swarmMemory.memorySearch differs on main (WPA: short-path expansion, projectKeys aliases, abort signal) but the
content-only ranking and the missing id lookup are the same on both. The bug is on both lines.

## Proposed minimal fix
1. swarmMemory.ts `memorySearch`: any memory id (`mem-\d{10,}-\d+-[0-9a-f]{6}`) named in the query that resolves to a
   live entry in the hot window is returned FIRST (score 1), ahead of the normal ranked results (deduped, total still
   capped at `limit`). An id names one note exactly, so project/kind/agent/task relevance filters do not hide it;
   entity stubs and strongly downvoted (suppressed) rows stay out. main's read path still applies corrections
   (a retracted note is still dropped) and visibleNotes. This fixes the agent's memory_search AND the first-prompt
   primer, for every agent (Claude, Codex, agy), with no tool-description change (description budget is full).
   Inserted after the cache read, before the pool filters; ~15 lines.
2. lib/relay.ts:44 first prompt -> `Continue from handoff <id>: call memory_search for that id first, then carry on with
   its next step.` (still no quotes, $, backtick or ! inside, so shell-safe in bash/PowerShell/cmd).

Files touched: src/main/swarmMemory.ts, src/renderer/src/lib/relay.ts; tests: tests/electron/swarmMemory*.test.ts
(new red test: write a note, search its id, the note is result[0]; fails at 4e1c92f5) and tests/renderer/relay.test.ts
(launch-line wording).

## Risk
Low. Change only fires when a query contains a well-formed memory id that exists; every other query is byte-identical.
Watch: (a) the search cache: memoryWrite already bumps searchGen (:1587), so a pre-write miss is never served;
(b) an id from another project now surfaces when named explicitly (by design; the name is the scope); (c) evicted
(cold-shard) ids are not found by the pin (same as today; handoffs are minutes old).
