# Independent review: the exported page (Codex on david-linux, 2026-11-23, main at 9dc50530)

This review is unverified. Each finding must be checked against the code before it is fixed. There are no Critical findings.

## Important

**E1. WebGL lost after startup leaves the 3D view blank.**
- There is no `webglcontextlost` handler on the export's city canvas.
- Fix: stop the 3D loop and switch to the 2D map.
- Where: `src/world-export/boot.ts:38`, `controls.ts:442`, `src/renderer/src/world/engine/threeRenderer.ts:2362`.

**E2. The 2D map drops the selected proposal.**
- A proposal's added buildings are not drawn, a proposal's removals still show, and the proposal selector is missing when the page falls back to 2D at startup.
- Fix: build both views from the same proposal and layer state.
- Where: `fallback2d.ts:32`, `controls.ts:449`.

**E3. Large ungrouped worlds make startup quadratic.**
- 50k buildings in 50k districts with no district positions take about 2.5e9 checks twice: for the district centers (`mapPlacement.ts:28`) and the district lists (`fallback2d.ts:23,52`).
- The hidden 2D map is built eagerly, before 3D (`controls.ts:246`).
- Fix: index buildings by district in one pass, and build the 2D DOM on demand.

**E4. No `DecompressionStream`, so no world.**
- Safari before 16.4 and Firefox before 113 show the "damaged data" message and never reach the 2D fallback.
- Where: `src/world-export/blocks.ts:38`, `boot.ts:63`.

## Minor

**E5. A cargo swatch accepts extra CSS declarations.**
- For example, `cargo.color = "red;display:none"`.
- The validator accepts any string. Fix: reuse the legend's color allowlist.
- Where: `validate.ts:277`, `cards.ts:62`, `controls.ts:113`.

**E6. Ask cannot find names written entirely in non-Latin scripts.**
- For example, `שלום` gives zero tokens. Emoji-only names fail the same way.
- Fix: keep Unicode letters, numbers and marks, plus an exact-name path.
- Where: `src/shared/world/askIndex.ts:76`, `askBox.ts:147`.

**E7. The export rewrites a literal backslash in a POSIX filename.**
- `a\b.ts` becomes `a/b.ts`.
- Where: `src/shared/world/exportSanitize.ts:84`, `:271`.

## Verified OK by Codex

- No script breakout, and no untrusted `javascript:` link.
- The CSP is consistent with the page: it allows the inline runtime and WASM, and blocks fetches.
- No leak on resize or theme change.
- The `.at()` calls in the bundle are Three.js `Ray.at`, a method, not `Array.prototype.at`.

## Routing (controller)

- E1, E2 and E3 → WP2 (owns `threeRenderer.ts` and `fallback2d.ts`; may touch `world-export/controls.ts` and `mapPlacement.ts`).
- E5 → WP3 (owns `validate.ts`).
- E4, E6 and E7 → the EXP agent (branch t11/exp).

**Ruling (E4).**
- Do not add a dependency: no npm install on this laptop, and fflate is only a transitive dependency of three.
- The page states and enforces a floor of Chrome/Edge 80+, Firefox 113+ and Safari 16.4+.
- When `DecompressionStream` is missing, the page shows a clear "browser too old" message instead of "damaged data". The wording needs David's sign-off.
- Why: these browsers are from 2023 or later. Cost if wrong: readers on old Safari can't open an export.
