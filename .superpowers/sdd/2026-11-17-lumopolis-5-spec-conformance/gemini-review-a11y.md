# Gemini review: World pane accessibility (david-linux, 2026-11-23, at 5838418f)

UNVERIFIED.

| # | Severity (Gemini) | Finding | Where |
|---|---|---|---|
| Y1 | Critical | The 2D map items are `<li tabindex=0>` with only onClick. Enter and Space do nothing, there is no button role, and focusable items are nested. Fix: a `<button>` inside a plain `<li>`. | fallback2d.ts:11,54-58; WorldView.tsx:641-647,857-868; createWorldViewer.ts:545-553 |
| Y2 | Critical | In 2D, or without WebGL, the viewer is null, so Ask is disabled and Tours do nothing (= Codex D9). Fix: gate Ask on the document, and use a 2D viewer shim for Ask and tours. | WorldView.tsx:587-591,938-942; WorldAsk.tsx:156 |
| Y3 | Critical | The card's tech chips are `<span>` and its links are `<a>` with no href, so they cannot be reached by keyboard. Fix: `<button>` elements with focus-visible. | cards.ts:57-61,120; WorldCard.tsx:165-226 |
| Y4 | Critical | None of the 7 World dialogs trap focus, set aria-modal, move focus in, or restore it. Fix: use the existing useFocusTrap hook. | BuildIt/Clone/DesignStart/Document/Export/RepoAccess dialogs; WorldView.tsx:880-902 |
| Y5 | Important | No live region announces the answer, the compile progress or a map failure. | WorldAnswer.tsx:150-162; WorldEmptyState.tsx:24-63 |
| Y6 | Important | No visible focus on the pane divider, the Ask input, the canvas host or the Export menu items (1.30:1). | WorldPaneDivider.tsx:47; WorldAsk.tsx:207; createWorldViewer.ts:221; ExportMenu.tsx:30 |
| Y7 | Important | With reduced motion, tours flash through to the last step in 0 ms; matchMedia is read once; animate-pulse and fa-spin are not suppressed. | createWorldViewer.ts:179-188,608-622; useWorldAsk.ts:114-121; index.css:94 |
| Y8 | Important | At 200% zoom the Ask slot, Bookmarks and More popups clip with no scroll. | WorldView.tsx:845,938; WorldToolbar.tsx:326,395; WorldLegend.tsx |
| Y9 | Important | `#6b7280` muted text (3.17–4.22:1) and `#f14c4c` on `#252526` (4.29:1) fail AA. Fix: `#9ca3af` and `#f48771`. | WorldAsk.tsx:214; WorldHome.tsx:138; dialogs |
| Y10 | Minor | The Ask input has no aria-label, the evidence chip label hides the part name, and 2 icons lack aria-hidden. | WorldAsk.tsx:208; WorldAnswer.tsx:136; LumopolisNotice.tsx:57 |

**What Gemini confirmed is done well:**
- icon buttons are labelled;
- the pane focuses on open and restores focus on close, and `inert` is applied;
- toolbar ARIA and Escape handling;
- regions are scrollable by keyboard and the separator is accessible;
- the 3D view respects reduced motion;
- baseline contrast and the existing live regions.

**Ruling:** Y1–Y10 go to a new A11Y WP after the UI agent lands, because both edit WorldView.tsx and WorldAsk.tsx. Y2 merges with D9. Y4 is release-blocking ("enterprise quality"): a keyboard user can tab out of a modal. Cost if wrong: an a11y-only WP delays the release by about half a day.
