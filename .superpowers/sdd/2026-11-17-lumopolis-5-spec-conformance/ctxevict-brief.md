# CTXEVICT: WebGL context eviction strands terminals and the map

Opened by the lead on 2026-12-01 from DRAG's finding. It ships in 2.0, and David's motto applies: fix the cause right the first time.

## The defect (from DRAG, verify it yourself)

Chromium holds about 16 live WebGL contexts per process. Past that it evicts the oldest for good: it sends `webglcontextlost` and never restores the context.

**What limits contexts today**
- `src/renderer/src/lib/webglBudget.ts` keeps up to 8 warm hidden panes.
- It keeps every visible pane, however many there are (lines 58-63). GridView shows every pane that isn't hidden.
- The map renderer (`threeRenderer.ts`) is outside the budget.
- The probes (`webglSupport.ts:20`, `createWorldViewer.ts:264`) lose their context at once and don't count.

**What a terminal does when evicted**
- @xterm/addon-webgl 0.19.0 waits 3 s for a restore that never comes, then fires onContextLoss.
- `TerminalPane.tsx:1262` then disposes the addon, and xterm falls back to its DOM renderer.
- The user sees the terminal blank or frozen for about 3 s, and slower afterwards.
- The pane never returns to WebGL, because the budget still believes it holds a context.

**What the map does when evicted**
- `createWorldViewer.ts:380` treats the first loss as transient.
- WorldView pauses behind the graphics-lost notice (around `WorldView.tsx:725`) with no timeout.
- Only a second loss drops it to the 2D map. So one eviction strands the map until it is closed and reopened.

## What done means

1. **No reachable layout evicts a context the app still needs.**
   - The budget must count every context the app holds, the map included.
   - It must bound the total below Chromium's limit with margin. Find the limit in Chromium's source for our Electron version and cite it.
   - When the bound is reached, visible panes beyond it get the DOM renderer up front. No blank, and no 3 s wait.
   - The policy decides which panes keep WebGL: the focused pane and the map first, then the most recently used. You propose it, I rule on it.
2. **If an eviction still happens** (another cause, a GPU reset, a driver), every holder recovers.
   - A terminal falls back without the 3 s blank.
   - The budget's books are corrected, so the pane can regain WebGL later.
   - The map either gets a restore or drops to 2D after a bounded wait. It never stays stranded.
   - Telling a permanent loss (eviction) from a transient one is part of your design. Cite how Chromium signals each.
3. **Tests**
   - **Reds:** at base, prove each failure on CI with real Electron:
     - more than 16 visible panes evicts a terminal;
     - an evicted terminal blanks for about 3 s;
     - the budget's books are wrong afterwards;
     - the map is stranded behind the notice.
   - **Green:**
     - the same layouts keep every context they need;
     - forced losses recover. Use WEBGL_lose_context, and its no-restore variant, to simulate eviction.
   - **Pins** for today's correct behaviour: the 8 warm hidden panes, and hardware-only gating.
   - Never loosen a test, limit or threshold.

## Process

- **Design note to the lead before any code:**
  - the census of contexts;
  - Chromium's limit, cited;
  - the keep and fallback policy;
  - the permanent vs transient signal;
  - the recovery paths;
  - the test plan.
- **Worktree:** `C:\Users\DavidEngelhart\repos\termpolis-ctxevict`, branch `t99/ctxevict` from origin/main `2350c23d`.
- **Coordinate with DRAG (agent aec5b6b5ed6c2e898) through the lead.** DRAG may make the map renderer a counted, releasable budget member as its F-OPEN-LT fix, so the map's budget membership is shared ground. Propose the interface in your design, and I will align the two.
- **Gates (as every package):**
  - red, then green on 3 OSes;
  - mutants with 0 survived and 0 invalid;
  - `node .github/scripts/changedcov.cjs <json> 2350c23d <head>`, output quoted verbatim with its exit code;
  - "pin:" in the name of any test that passes at base;
  - static;
  - CI-1 as a draft PR into main, closed after its run;
  - a final report under 300 words.
- **Lessons:**
  - Before dispatch, run a Node type-strip syntax check on every changed test file (a raw newline where `'\r\n'` belongs broke two files).
  - A renderer sabotage must prove in-run that it ran: a counter plus a bundle-differs check.
  - Always keep one PowerShell background waiter live while runs are pending. Never end a turn with nothing live.
