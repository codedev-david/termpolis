# WSMAC review (head 11d819d7, base 0fce00f8)

Spec verdict: PASS. Quality verdict: approved.

Findings: Critical 0 / Important 0 / Minor 3.

## What I checked

- Layout, Sidebar.tsx:160-262. `aside` is `flex flex-col h-full`. The icon toolbar is a fixed child. The new region (`flex-1 min-h-0 overflow-y-auto`, line 223) holds Lumopolis, AI Agents, Workspaces, Workflows, the Terminals header and the rows. The footer `p-2 border-t` is a sibling after the region, so it is pinned. `min-h-0` is what lets the region shrink below its content. There is one scroller. The rows' wrapper (`sidebar-terminal-list`) has no overflow or flex-1, so there is no double scrollbar. The only other `overflow-auto` in the file (line 292) belongs to the swarm/git overlay, which is unrelated.
- Behaviour. `TerminalTab`, `WorkspaceList`, `AIProfiles`, `WorkflowSidebarSection` and `LumopolisSidebarEntry` contain no scroll, sticky, scrollIntoView or drag code that depended on the old inner scroller. The one absolute-positioned item (the Lumopolis hint bubble, LumopolisSidebarEntry.tsx:54) sits inside the region. It could be clipped at the region's edge, but it was already inside the `aside` before. Rename, collapse and keyboard handling are per row and unaffected. I found no drag-and-drop code in the sidebar.
- Other tests and selectors. `sidebar-scroll` and `sidebar-terminal-list` are referenced only in Sidebar.tsx and Sidebar.test.tsx. The e2e specs use `aside button[aria-label="Close X"]`, `aside` and `text=` locators, and Playwright auto-scrolls to the target for clicks. `e2e/comprehensive.spec.ts:515` and `e2e/full-test.spec.ts:369` use `.overflow-y-auto').first()`. Before the change that was the sidebar list, and now it is the sidebar region, so the element is the same slot in the DOM. Neither spec relies on it scrolling anything meaningful. `docs-screenshots.spec.ts:317,523,544` reset or set `scrollTop` on every `.overflow-y-auto`. That only changes where the sidebar sits in the screenshots, not whether they succeed.
- Unit tests. I ran the three files and they pass (92/92). The new Sidebar test is a structural pin that fails on the old DOM.
- Coverage gate. No coverage config was touched, and the change adds only wrapper markup and one test, so nothing lowers the gate. The coverage run itself is CI-only and I did not run it.
- e2e 6a, e2e/workspaces.spec.ts. It sets the content height to 1000x460. The window's `minHeight` is 400 (src/main/index.ts:846), so 460 is reachable. It polls for innerHeight <= 470, uses no force-click, and tests with `elementFromPoint` for the topmost element at the ✕'s own centre. That is exactly what Playwright's "intercepts pointer events" check detects, and the report says it was red on the old product (soaks 45526521812 and 45526526272). Restore is in `finally`, via `setContentBounds(before)` plus a poll that innerHeight is back within 1px, so later tests keep their window size and the restore also runs after a mid-test failure. Test 7 is unchanged.
- User-visible text. None added or changed. Comments are plain.

## Findings

### Minor 1: whole-suite soaks were still running (process, not code)
The report says the three whole-suite soaks (45526682374, 45526686684, 45526692939) were unfinished. The layout change touches every spec, so these three runs are the only evidence for "nothing else regresses". My static grep found no dependent selector. Confirm the three runs are green with no retries before landing, per the report's "Resume here" steps.

### Minor 2: the Terminals header and rows now scroll away with the sections (Sidebar.tsx:223-241)
Failure scenario: the sidebar has 2 workspaces and 20 terminals. The user scrolls down the rows and the AI Agents and Workspaces sections scroll off. Before, those sections stayed put and only the list scrolled, at least on tall windows. It is the intended trade-off, and the report names it. A cheap follow-up if it bothers anyone: make the Terminals header `sticky top-0 bg-[#252526] z-10` so the count and collapse toggle stay visible. I would not block on it, and any extra z-index or overlap would need its own e2e hit test.

### Minor 3: unit-test regex is looser than it reads (tests/components/Sidebar.test.tsx, the `el.className` check)
`/overflow-(y-)?(auto|scroll)|flex-1/` also matches `flex-10` or `overflow-y-auto-foo`. The ancestors of a row are simple wrappers today, so nothing breaks. A word-boundary version (`\bflex-1\b`) would make it exact. Cosmetic.

## Verdict
The fix matches the spec: every row is reachable by scrolling, "+ Add Terminal" is pinned, and the test was not weakened or force-clicked. Approve, with the only gate being the pending whole-suite soak results (Minor 1).
