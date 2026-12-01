# Lumopolis edge-case audit: the scenario matrix

David, 2026-11-18, verbatim: "i want all edge cases and situations handled so this visualization world for stepping inside the software is perfect. test 100% in many many scenerios."

Line coverage is already 100%. What is missing is **scenario** coverage: situations a real person will hit that no test sets up. Your job is read-only. Find every one of them, check whether the code handles it and whether a test proves it, and write the matrix. Implementers will fill the gaps afterwards, one at a time.

## Scope: the whole Lumopolis surface
- src/main/world/**, src/shared/world/**, src/renderer/src/world/**, src/renderer/src/components/World/**
- the world IPC and MCP handlers in src/main/index.ts (search `world:` and `world_`)
- worldHost / utility process, e2e/world*.spec.ts, tests/**/world*

## Areas to sweep (seeds only; find more)
1. **Project shape.**
   - empty folder; a folder with one file; no src/; only tests
   - a monorepo with packages/ and apps/; a nested git repo or submodule; a non-git folder
   - a huge repo (50k+ files, 1 GB+); a repo with only unsupported languages
   - generated or vendored code (node_modules, dist, .venv) and whether it is skipped
   - binary-only files, minified bundles, one 20 MB source file
2. **Paths and the file system.**
   - spaces, unicode, emoji and non-UTF-8 file names
   - Windows long paths (>260), UNC and network drives, case-only renames
   - symlink and junction loops; unreadable files or folders
   - a folder deleted, renamed or moved while the world is open or compiling
   - files changing during a compile; git root vs the subfolder you opened
   - a read-only userData; disk full when saving a world
3. **Compile lifecycle.**
   - cancelling mid-compile; two compiles of the same project at once; compiles of two projects at once
   - closing the pane or quitting the app mid-compile; the utility process crashing or being killed
   - a compile that times out; recompile after edits (incremental); a stale stored world from an older schema version
   - a corrupt stored world JSON; a world for a folder that no longer exists
4. **Labelling and the model.**
   - no agent CLI installed; signed out; rate limited or quota hit
   - every call fails; a mix of failures; slow responses; a malformed or partial model reply
   - prompt injection in code comments or file names (the label must stay data, never instructions)
   - the cache hit, miss and invalidation paths; switching provider between runs; offline
5. **Grouping and layout.**
   - one district; 60+ districts; the building cap hit
   - a building with one file, and one with thousands
   - cycles; self-edges; lines to externals; an isolated building with no lines; a project with no lines at all
   - ids colliding after slugging; deterministic layout across runs and platforms; very long names
   - the overlay ring and planned parts beside outer districts
6. **Rendering and interaction.**
   - no WebGL (the 2D fallback); a WebGL context lost and restored
   - a tiny window, an ultrawide or 4K window, high-DPI, resizing mid-animation
   - keyboard-only navigation, screen-reader labels, prefers-reduced-motion
   - rapid clicks or double-clicks; dragging off-window; zoom limits; camera inside a building
   - Esc rules; cards for every node kind, including externals, design-only and fog
   - tours on a tiny world; search with no results; very long card text; HTML in names (XSS in cards)
7. **Design worlds, conversation and agents.**
   - an empty design; invalid patches; an agent proposing contradicting edits
   - Build it on a folder that already has a world; plan vs built reconcile with zero overlap
   - voice unavailable; world_* MCP tools called with bad args, a huge payload or an unknown world id
8. **Multi-window and multi-project.**
   - the same world open in two places; switching worlds quickly
   - the recent list with deleted projects; the home with no worlds; many terminals with different cwds
9. **Platforms.** Path separators, case sensitivity, macOS and Linux file watching, Windows drive letters, git missing from PATH.

## For each scenario, record
| id | area | scenario | expected behaviour (what a reasonable person expects) | handled? (yes / partly / no + file:line) | proven by a test? (test file:name or "none") | severity if wrong (crash / wrong data / confusing / cosmetic) | test level to add (unit / integration / e2e) |

Verify "handled" by reading the code, not by guessing from names. Where a scenario is genuinely impossible (the code path cannot be reached), say why in one line.

## Output
- Write the matrix to `C:\Users\DavidEngelhart\repos\termpolis\.superpowers\sdd\2026-11-17-lumopolis-5-spec-conformance\edge-matrix.md`.
- End it with the gaps grouped into implementable work packages: about 4 to 8 packages, each with its files, its scenarios and its tests, ordered by severity.
- Also propose a **scenario fixture set**: a small generator (in tests/ or e2e/fixtures) that creates synthetic repos for the shape and path cases, so the e2e can open each one.
