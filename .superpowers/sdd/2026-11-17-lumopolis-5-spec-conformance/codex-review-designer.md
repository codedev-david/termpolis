# Codex review: Designer, tours and annotations (david-linux, 2026-11-23, at 9dc50530)

UNVERIFIED. Codex worked by static inspection only.

| # | Severity | Finding | Where |
|---|---|---|---|
| D1 | Important | An annotation save in the world host can roll back a design edit, because the two locks are separate. Fix: one owner for design writes. | worldHost.ts:948, designer.ts:263 |
| D2 | Important | A refinement can overwrite design changes made after its prompt was built. Fix: capture a revision with the prompt, check it under the lock before applying, and ask for a retry if it changed. | designer.ts:258, designPatch.ts:188 |
| D3 | Important | The Designer has no undo or redo. A removed populated district is persisted at once. | designer.ts:228 |
| D4 | Important | Renaming a single-file building's file gives the building a new id, and its annotations are orphaned. Fix: carry annotations forward through the rename mapping. | group.ts:796, annotations.ts:274 |
| D5 | Important | A late annotation reply for world A can replace the map after the person switched to world B. Fix: gate the reply on the active world key. | WorldView.tsx:618, :631 |
| D6 | Minor | `setRuntimeNames` with `names:[null]` normalizes to `[]` and clears the names. | designPatch.ts:106, :261 |
| D7 | Minor | The bounded prompt is built by dropping one row at a time and rejoining everything each pass, which is quadratic on the main thread. | designer.ts:125 |
| D8 | Minor | A recompile during a tour leaves the old caption on screen. | createWorldViewer.ts:608, :686 |
| D9 | Minor | The tour picker does nothing in 2D. | WorldView.tsx:587, :824 |
| D10 | Minor | Some IPC rejections show raw `Error.message`. | WorldView.tsx:335, :628 |

**Defences Codex confirmed:**
- patches apply to a copy and are run through validateWorld;
- 200 operations at most;
- the prompt is capped;
- designer writes are serialized per design in main;
- atomic writes;
- annotations merge across recompiles;
- tours are rebuilt per compile, with escaped captions.

**Ruling:** D3 (undo/redo) is parked until after 2.0. The spec has no undo or redo requirement; this is a feature, not a defect. Cost if wrong: a person who loses a district by mistake must rebuild it by hand. Flag this to David.

**Ruling:** D1, D2, D4–D10 will be verified and fixed by a DSN WP, dispatched after the UI agent (t12/ui, which touches designer.ts and WorldView.tsx) lands, so the two do not collide. D4 depends on the id work in WP5 (t8/wp5), so it goes after WP5 lands. Cost if wrong: a later start.
