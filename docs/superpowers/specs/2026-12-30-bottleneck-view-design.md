# Lumopolis: possible bottlenecks (2.0)

**Why:** David wants the map to show where a codebase may be slow or badly shaped, as part of the 2.0 launch.
**Honesty rule:** code alone cannot prove something is slow. Every finding says "possible" and shows the file and line, or the parts, it rests on.

## What it finds
1. **Call in a loop:** a database or web call inside a loop body (one trip per item).
2. **Circular dependency:** buildings that depend on each other in a ring, from resolved file imports.
3. **Heavily depended on:** a building many others depend on, judged against the rest of the same project.
4. **Long chain:** a long run of buildings that each depend on the next; rings count as one step.

## How
- The loop check runs on the text the boundary pass already reads (`compile.ts scanFile`), stored per file in the stage cache. No second read.
- The other three are a pure function over the grouping and the resolved imports, run once per compile, linear in files and links.
- The result is an optional field on `WorldDoc`, capped, with a count of what was left out. Older worlds lack it and still open.
- Loop findings must not enter the structure hash: an edited loop must not regroup the map.

## What the person sees
- A toolbar button opens a list, worst first. Choosing one focuses and highlights its parts and shows the evidence.
- Opening the list puts a violet sign over each part named in it, on the 3D map (2026-12-31). A box in the list takes them away for good.
- A building's card names its own findings.
- Nothing is drawn or animated until the list is used. A resting map stays at rest (rule A2.1).

## Approaches considered
- **Per-function call graph:** more precise, but the world does not load symbols, and loading them costs memory on every map. Rejected while memory is the open problem.
- **Ask the model to review the code:** no fixed evidence, slow, costs tokens. Rejected.
- **Detectors plus the links already held (chosen):** cheap, repeatable, testable.

## Not in this piece
Measured slowness. That comes from the cloud layer (Application Insights), which can later mark a possible finding as seen in real use.

## Proof
Unit tests per check, including near misses. Timing on a large listing. A Playwright test of the list in the real app, and the freeze and memory tests rerun with it on.

## Found while building
- The world resolved imports for JS/TS, Python, Go, Rust, Java and Kotlin, not C#, so checks 2 to 4 said little about a .NET repository. C# links are now read too (`langImports.ts`): a `using` opens a namespace, and the type names a file uses say which of its files it needs.
- C# links not seen: extension methods, fully qualified names written in the code, `<Using Include>` in a project file, and `.cshtml` and `.razor` files.
- A loop making several calls is one finding, not one per call: otherwise a single loop filled the list.
- The loop check follows a call one step, within one file. A helper in another file is missed.

## Asking and exporting

- **Asking:** a question carries up to eight findings, those about the selected parts first, marked as only possible. They
  give way before the detail of a selected or matched part does, and outlast the detail of what is merely in view.
- **Exporting:** an exported page or file does not carry the findings (`src/shared/world/exportSanitize.ts` drops them), so a
  map sent to someone else does not list the code's weak spots. Kept that way for 2.0.
