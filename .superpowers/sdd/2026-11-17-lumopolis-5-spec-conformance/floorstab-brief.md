# FLOORSTAB: unchanged files keep their floors when a building gains or loses a file

## The bug (ruled by the lead 2026-12-01, found by GROUPCAP-3)
When a building's membership changes (compile.ts:466-474, `!sameMembers`), the building gets fresh labels (compile.ts:517-520). `fallbackFloors` (label.ts:313-324) then reassigns floors from scratch, so files that did not change jump to other floors. Building positions are kept by id (layout.ts:150-154); floors are not. A user who adds one file sees the other files in that building move. Re-verify every line number on origin/main first.

## Required outcome
- When a building gains or loses files, every file still in it keeps its floor, unless that floor no longer exists. If it no longer exists, name the rule that places its files and justify it.
- A model relabel may RENAME floors. It must not reassign unchanged members between floors.
- `fallbackFloors` becomes incremental: it takes the previous floor assignment, keeps it for surviving members, and places only the new files.
- Bounded floors: if keeping everyone pushes a floor past its cap, state the rule for that case (e.g. the new file goes elsewhere; split only the overfull floor), and test it.
- Deterministic: the same input and the same previous world give the same floors on all 3 OSes.

## Red
- Witnesses 787 and 788 from GROUPCAP-3 go in `floorstab-witnesses/` beside this brief; the lead is asking GROUPCAP-3 to write them. Until they land, build reds from your own reading of the code. Use the witnesses as soon as they appear.
- Unit reds, red at base on 3 OSes:
  - add one file to a building, and no other member changes floor;
  - remove one, the same;
  - a model relabel that renames floors keeps members together;
  - the cap-overflow case;
  - a first build with no previous world gives exactly today's result (pin, proven to pass at base).

## Gates (standard)
Same as opendiff-brief.md's Gates section, except:
- the branch is `wip/floorstab` from origin/main;
- the matrix rows run on 3 OSes;
- the world soaks run in slot 3 only, when the lead announces it.

Single unit, static, mutant and macOS runs may go now. Design first: send the lead the rule (keep, place, overflow, relabel) before any code. Report under 300 words.
