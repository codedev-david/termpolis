# A11Y work package: report

Branch `batch/a11y` (worktree `repos/termpolis-a11y`, branch `t39/a11y`), on main 5c163b46. Final sha: 35dcb6c14deeb7ff08013d3adb5af0625504c763.

Scope: deferral-audit rows #32 (Y1, Y3), #33 (Y2 = D9), #34 (Y4), #43, #55 (T5), #59, #60 (Y5–Y10, M2), and UI M8/M9.

## Verification of the Gemini findings

Gemini's review (`gemini-review-a11y.md`) was unverified. Each item was checked against the code at 5c163b46 before any fix.

| # | Gemini says | Verdict | Evidence | Fix |
|---|---|---|---|---|
| Y1 | 2D map items are `<li tabindex=0>`, no Enter/Space, no role, nested focusables | **PARTLY** | The items were `<li tabindex="0">` with a click handler only and no role, and a district `<li>` held its parts' `<li>`s, so focusables were nested. Enter did work through a key handler in WorldView. Space did nothing. | Every item is a `<button data-kind data-id>` in a plain `<li>`. A district's button is its heading, not its list. Same in the exported world. A `#4fc1ff` focus ring. |
| Y2 | In 2D or without WebGL, Ask is disabled and tours do nothing | **CONFIRMED** | `askSlot(shows2d ? null : viewer, …)`, so Ask had no player. Without WebGL the viewer is never made. The 2D tour showed every caption in one card (T3), with no highlight and no stepping. | See "Y2 and T5" below. |
| Y3 | Card tech chips are `<span>`, links `<a>` without href | **CONFIRMED** | `cards.ts` drew chips as `<span>` and part links as `<a>` with no href: not in the Tab order, not pressable by key. | Both are `<button>`s, still drawn as a pill and as dotted link text, with a focus ring, in the app and the exported world. A press that opens another card moves the focus to the new card's body. |
| Y4 | None of the 7 dialogs trap focus, set aria-modal, move focus in or restore it | **CONFIRMED** | No `aria-modal`. Tab left each dialog. Only WorldHome had its own `trapTab`. Esc in a home dialog closed the whole pane (#43). | `useFocusTrap` extended (focusin guard, `aria-modal` sibling exception, restore to the opener captured at render, pane fallback) and wired through a new `usePaneDialog` into Build it, Export, Documentation, the re-layout question (extracted to `RelayoutConfirm`), Design something new, Open a git repository and Use a token. Esc closes only the dialog on top. The re-layout question focuses Cancel and reads its question as its description. |
| Y5 | No live region for the answer, compile progress or a map failure | answer **REFUTED**, failure **CONFIRMED**, progress **PARTLY** | The answer region was already `aria-live`. A map that could not be made had no alert. Progress had a bar but no stage was said. | The failure is `role="alert"`. Each mapping stage is said once by a status region ("Mapping started", then "Mapping: <stage>"). |
| Y6 | No visible focus on the divider, Ask input, canvas host, Export items | divider **REFUTED**, rest **CONFIRMED** | The divider already had a focus ring. The canvas host set `outline: none`. Export items and the Ask row had none. | `focus-visible` outlines on the canvas host and Export items, `focus-within` border on the Ask row. |
| Y7 | Reduced-motion tours flash through, matchMedia read once, pulse and spin not suppressed | **REFUTED** | `createWorldViewer.ts`: the tour waits `TOUR_STEP_MS` between stops whatever the motion setting (only the camera move is instant). The reduced-motion query has a change listener. Every `animate-pulse` in World is `motion-safe:`. Font Awesome 7.2's CSS has its own `prefers-reduced-motion` rule for `fa-spin`. | None. |
| Y8 | At 200% zoom the Ask slot, Bookmarks and More popups clip | popups **CONFIRMED**, Ask slot **PARTLY** | The two toolbar menus had no max height. The Ask slot was capped in width only. | Both menus and the Ask slot get a max height from the measured stage, and scroll inside. |
| Y9 | `#6b7280` and `#f14c4c` on `#252526` fail AA | **CONFIRMED** | 3.17–4.22:1 and 4.29:1. | `#9ca3af` and `#f48771`. A test (`worldA11ySource.test.ts`) reads every `text-[#hex]` in the pane's components and fails under 4.5:1 (3:1 for an icon line) on both pane backgrounds. |
| Y10 | Ask input unlabelled, evidence chip name hides the part, 2 icons not hidden | input **REFUTED**, chip and icons **CONFIRMED** | The input had an accessible name. The chip's `aria-label="Evidence E1"` hid its visible text. | Icons `aria-hidden` (a test checks every `<i>` in World). The chip's name is its whole text. |
| M2 | The pane that could not open announces twice after an error | **CONFIRMED** | The failure div was `role="alert"` and its heading was also read. | One announcement (the heading described by its text), and Try again keeps the focus in the pane. |
| M8/M9 | The Ask bar, Design and Clone announce their states late or twice | **CONFIRMED** | Their status regions mounted only with text, so the first message was often missed. | Each keeps one status region from the moment it shows. The visible line is `aria-hidden`. |
| #59 | Voice: focus jumps to the terminal in sink mode; the cap note is not in the Ask bar | focus **REFUTED**, note already shown | `useVoiceInput.ts` guards each terminal focus with `if (!sinkRef.current)`; removing any one guard turns a test red. The cap note shows in the Ask bar (WP-VOICE). | It is now announced (M8). |
| T5 (#55) | No caption update for screen readers during a tour | **PARTLY** | The 3D card body was `aria-live`, so captions were read, but with no stop number and mixed with card text. The export had nothing. | See below. |

## Y2 and T5: tours and Ask on the 2D map

- A tour on the 2D map (with WebGL off, or the 2D map chosen) now steps. The card shows one stop with **Back**, **Next** and **End tour** in a `nav` named "Tour". Back and Next are `aria-disabled` at the ends, so the focus stays on the button pressed.
- The stop's parts are lit amber on the 2D map's list (a bar) and its picture (an outline), and the first lit item scrolls into view.
- Stops with no part on the map are skipped, as on the 3D map. A district lights with its buildings.
- The tour ends with its card: Esc, close, End tour, another part, a district, a technology chip. It also ends on a world with other parts and on leaving the 2D map.
- Ask works on the 2D map. A 2D player (`AskPlayer`, a `Pick` of `WorldViewer`) opens the cards an answer names, lights what it highlights or focuses, lights a flow's lines, and steps its tour. Fog and a drafted proposal have nothing to show on the 2D map.
- Each tour stop is said once by a status region, "Stop n of m: caption". This happens in the pane (both maps) and in the exported world. Meanwhile the card's body is `aria-live="off"`, so nothing is read twice.

## Engine edits for WP-LOOK (rebase notes)

WP-LOOK A2 is changing `src/renderer/src/world/**`. These are the edits it will meet:

- `engine/cards.ts`: the chip and link markup became `<button>`s (Y3). New `TourStop` and `tourStopText` (T5).
- `engine/createWorldViewer.ts`:
  - A new option `onTourStop(stop | null)`, called once per shown stop and with `null` when a tour that spoke ends. The stop count leaves out stops with no part shown.
  - `container.style.outline = 'none'` removed (Y6).
- `engine/fallback2d.ts`: items are `<button>` in a plain `<li>` (Y1).
- `src/world-export/controls.ts`, `boot.ts`: a `.wx-sr` status region that says the tour stop, and button focus rings.

## Deviations

- The exported world's no-WebGL tour still shows all captions in one card, as before. Ask works there. Stepping it would need the pane's 2D tour code in the export bundle.
- E2e cannot run on this laptop (Electron 30 here, 43 in CI), so the e2e checks were proven only by the CI soaks below.

## Commits (oldest first)

- `1276b083` lumopolis: every item of the 2D map is a real button in a plain list item, so each is one Tab stop with a button's role that Enter and Space press, and none holds another: a district's button is its heading's name, not its whole list of parts (A11Y Y1). The exported world's 2D map gets the same buttons, drawn as text, and a visible focus ring on every button of the exported page; the app's 2D map shows a #4fc1ff focus ring.
- `8c745b1a` lumopolis: a card's technology chips and its links to a part or a line are buttons, so Tab reaches each and Enter and Space press it; they are still drawn as a pill and as dotted link text, with a focus ring, in the app and in the exported world. When a press opens another card in its place, the card's body takes the focus, so the next Tab is on the new card and not at the top of the page (A11Y Y3).
- `0ca4e5fd` lumopolis: every dialog of the pane is modal in it - Build it, Export, Documentation, the re-layout question, Design something new, Open a git repository and Use a token. Each says so (aria-modal), takes the focus as it opens, keeps Tab and Shift+Tab on its own controls, and brings back a focus moved to the pane behind it, while the terminal beside the pane can still take it; Esc closes the dialog on top and only it. Closed, it gives the focus back to the control that opened it, also when that control was greyed while the dialog was up, or to the pane when it went with its menu; the home and the clone dialog still choose that control themselves. The re-layout question puts the focus on Cancel and reads its question as its description (A11Y Y4, #43).
- `1cfe3432` lumopolis: the pane reads and shows well to everyone - every text colour in it meets WCAG AA (the grey of a recent world's place and age and the red of an error lightened; a test reads every colour in the pane's components), a map that could not be made is read out as it shows and each mapping stage is said once, the keyboard's place shows on the map, in the Ask row and in the Export menu, a toolbar menu and the Ask bar never run off a short pane but scroll inside it, icons are hidden from a screen reader and an evidence chip's name holds all its text, and the pane that could not open says so once and keeps the focus after Try again (A11Y Y5, Y6, Y8, Y9, Y10, M2).
- `d05539b6` lumopolis: the Ask bar, Design and Clone each keep one status region from the moment they show, so a screen reader reads Thinking, a draft under way, a clone stopping or kept and the mic's 5-minute note as each comes, once; what shows is for the eye only. A spoken question drops the cap's note with its capture, as a typed one does, and the Ask bar reads the voice hook's cancel and notice as they are typed, with no casts (A11Y M8, M9, #59).
- `369c00fc` lumopolis: a tour steps through the 2D map and Ask plays its answers there, with WebGL or without - the card shows one stop at a time with Back, Next and End tour, the stop's parts are lit amber on the map's list and picture and the first lit item scrolls into view, and an answer opens its cards, lights what it names and plays its tour on the 2D map as on the 3D map. Each tour stop, on either map and in the exported world, is said once by a status region as "Stop n of m: caption" while the card's body is quiet; the count leaves out stops with no part shown. The tour ends with its card (Esc, close, End tour, another part or district), on a world with other parts and on leaving the 2D map (A11Y Y2 = D9, T5, #33, #55).
- `98f6fd48` lumopolis: the 50,000-district 2D map test expects each district and part as a button in a plain list item, as the 2D map now draws them (A11Y Y1)
- `35dcb6c1` lumopolis: the export e2e expects the focus back on the More button after the re-layout question opened from its menu, as the menu gave that button the focus as it closed, and on Re-layout when it sat in the row

## Mutation proofs

Every mutation below was applied, its tests were run, and the file was restored from a saved copy. All were killed (went red).

**Y1 and Y3**
- `item()` back to `<li tabindex="0">`: themesFallback red.
- A chip back to `<span>`, and a part link back to `<a>`: each turns the cards test red (re-run at 35dcb6c1, 1 failed of 2,149).

**Y4 focus trap (`useFocusTrap.test.tsx`)**

| Mutation | Result |
|---|---|
| remove `\|\| e.defaultPrevented` | 2 red |
| disable the focusin listener | 2 red |
| no aria-modal sibling exception | 1 red |
| remove the restore check | 1 red |
| remove the pane fallback | 1 red |
| opener read in the effect, not at render | red |

**Y4 dialogs (`paneDialogs.test.tsx`)**
- Remove `usePaneDialog` from each dialog: red.
- Remove `aria-modal` from each dialog: red.
- Remove `within: paneOf`: red.

**Y5, Y8, Y9, Y10 and M2**
- Y5: remove the failure alert: 2 red. Remove the stage status: 1 red.
- Y8: remove `menuMaxHeight`: red. Remove the Ask cap: red.
- Y9: the old grey `#6b7280` put back in WorldHome: the contrast test red (re-run at 35dcb6c1).
- Y10: the Notice's close icon without `aria-hidden`: the icons test red (re-run at 35dcb6c1).
- M2:
  - `takeFocus={false}`: 1 red.
  - `takeFocus` always on: 1 red.
  - `role=alert` put back: red.

**M8, M9 and #59**
- WorldAsk M1–M5: all red (4, 3, 2, 1 and 1 tests).
- DesignStart D1–D3: red.
- Clone C1–C2: red.
- #59: removing any `if (!sinkRef.current)` guard: 1 red.

**T5 and Y2 (`y2mut.py`)**

| Mutation | Result |
|---|---|
| T5-1 stop count counts skipped stops | 1 red |
| T5-2 no end said | 1 red |
| T5-3 wording prefix dropped | 6 red |
| T5-4 export region not status | 1 red |
| T5-5 pane region silent | 5 red |
| T5-6 card body never quiet | 2 red |
| T5-7 WorldCard ignores quiet | 1 red |
| Y2-1 Back guard removed | 1 red |
| Y2-2 Next guard removed | 1 red |
| Y2-3 Back `disabled` instead of `aria-disabled` | 1 red |
| Y2-4 Esc keeps the 2D tour | 2 red |
| Y2-5 Esc keeps lit parts | 1 red |
| Y2-6 no highlight drawn | 2 red |
| Y2-7 skipped stops kept | 3 red |
| Y2-8 district not expanded | 1 red |
| Y2-9 2D Ask gets no player | 4 red |
| Y2-10 cancelActions a no-op | 1 red |
| Y2-11 a parts change keeps the tour | 1 red |
| Y2-12 leaving 2D keeps the tour | 1 red |
| Y2-13 a highlight keeps the tour | 1 red |
| Y2-14 caption as markup (no escape) | 1 red |

## Tests

- Unit: the whole suite (`vitest run`, 32,691 tests) at 369c00fc had 15 red tests in 9 files. 14 were in the known load-timeout files and `accountsRealCli`, `realPtyLoad` and `worldGitSource`, and each of those files passes alone (accountsChooserE2eMock 35, codeIngest 27, mainDisconnectAgentsExit 6, worldGitHttps 6 + 3 skipped, gitSafetyHarness 32 + 1 skipped, the other three 101). The 15th was real: `tests/shared/world/mapPlacement.test.ts` still expected the old `<li tabindex="0">` items. It was fixed in 98f6fd48, and `tests/shared/world` passes (624). The world and export tests pass (1,525).
- Changed source lines are 100% covered. lcov shows 0 uncovered lines, branches and functions in every changed file.
- typecheck:node, typecheck:web and typecheck:test are clean, and lint has 0 errors (no warnings in changed files).
- New and changed e2e tests:
  - `world-export` 3b: Tab, Shift+Tab, a focus moved behind and Esc in Export, Documentation and the re-layout question.
  - `lumopolis-sources`: the same for Design something new and Build it, with Esc keeping the home (#43).
  - `world-view` 8: a 2D tour steps, is said and lit, and ends.
  - `world-scenarios`: the 2D map by keyboard (Tab, Enter, Space).
  - `world-ask` 6c: Ask on the 2D map opens the card there.
  - `world-platform` and `world-responsive`: selectors follow the button items.

## Soaks (copies [1, 2], pass = 0 failed, 0 retries, no "flaky")

All soaks ran `e2e-soak.yml` with copies `[1, 2]`. The specs were world-view, world-platform, lumopolis-sources, world-ask, world-export, world-responsive and world-scenarios. The export-page suite ran separately.

**Final, at 35dcb6c1:**

| OS | e2e specs | export-page |
|---|---|---|
| ubuntu-24.04 | 45812518218: success, 0 failed, 0 retries, 0 flaky | 45812533835: success, 0 retries, 0 flaky |
| windows-latest | 45812545309: success, 0 failed, 0 retries, 0 flaky | 45812559730: success, 0 retries, 0 flaky |
| macos-latest | 45812575965 attempt 2: success, 0 failed, 0 retries, 0 flaky (see below) | 45812597049: success, 0 retries, 0 flaky |

**macOS attempt 1 of 45812575965 is not hidden.** Shard (4, 1) failed `world-view.spec.ts` test 5, "typing stays quick while a project compiles": the p95 keystroke echo was 54.2 ms and then 57.1 ms on its retry, against a 50 ms budget. Its sister copy (4, 2) passed at 22.2 ms.
- The keys over budget all fell during recompiles. With no compile running, the max was 25.2 ms. That points to runner load.
- The test closes the world pane and types into a plain terminal. No file this work package changed is on that path.
- The same test passed on macOS at 98f6fd48: 20.3 ms and 21.9 ms (45809868832).
- Between 98f6fd48 and 35dcb6c1 only `e2e/world-export.spec.ts` changed.
- Attempt 2 at the same sha passed both copies, at 22.1 ms and 20.6 ms.

Even so, a budget miss on one copy of one macOS run counts against the zero-flake bar. The coordinator decides whether it needs its own row.

**Round 1, at 98f6fd48:**
- 45809848185 (ubuntu), 45809858385 (windows) and 45809868832 (macos) failed one test, on all three OSes: the world-export re-layout focus expectation. When Re-layout sat in the More menu, the test accepted only `world-relayout` or `world-view`. The menu really gives its own More button the focus as it closes (`done()` in WorldToolbar.tsx), so focus came back to `world-more`.
- Fixed in 35dcb6c1. The test now expects the More button when Re-layout was in the menu, and Re-layout itself when it sat in the row.
- Every other test passed.
- The export-page runs passed: 45809853847, 45809863088 and 45809873741.

## Copy table (PENDING SIGN-OFF)

| Where | Words | Heard or seen |
|---|---|---|
| Pane, mapping | "Mapping started" | heard |
| Pane, mapping | "Mapping: {stage}" | heard |
| Pane and exported world, tour | "Stop {n} of {m}: {caption}" | heard |
| Card, 2D tour | "Stop {n} of {m}" | seen |
| Card, 2D tour | "Back", "Next", "End tour" | seen |
| Card, 2D tour | nav name "Tour" | heard |
| Card, 2D tour | nav name "Tour: {title}" (fix round 1; an answer's tour, with no title, keeps "Tour") | heard |

## Fix round 1 (review I1 and the non-blocking items)

Final sha: e204bb978c264b229ff21e6339e798c763254216 (on main 5c163b46). Commits, oldest first:

- `d35c5cab` the fix and its unit tests (below).
- `0c4b74e9` the e2e 3c clicks the 2D part and the Ask box at spots the dialog leaves uncovered, and its checks are soft. A forced locator click lands at the element's centre, which can sit under the dialog, so the part click in an earlier mutant proved nothing.
- `8d13b7dc` the e2e scrim check is soft too, so a run without the fix reaches and names every later check.
- `d96252c6` the click spots are picked while the pane is live, keeping only points where a hit test lands on the element itself. On macOS the after-Cancel click at 8d13b7dc landed on a part clipped by the map's scroll area (soak 45832431923, line 381, both copies).
- `7f7825f7` the spots are a grid of points across each element, not only its centre, as a 2D part is a wide row.
- `e204bb97` Export is opened once to measure where it sits, and the 2D map is scrolled until a part shows beside it. On the macOS window the dialog covers every row of the map in view (mutant A8: 126 live points, none beside the dialog).

### I1: the pane behind a dialog takes no input

- While Build it, Export, Documentation, the re-layout question or the token dialog is up (`paneModal` in WorldView.tsx), the toolbar and every child of the stage except the dialog itself are `inert`, under a 50% black scrim (`world-pane-scrim`, z-index 9).
  - The stage children are the 3D and 2D maps, the notice, the card, the Ask slot and the legend.
  - The re-layout question moved to z-index 10 to sit over the scrim.
  - `inert` is set in a layout effect, because React 18 does not pass the attribute on.
  - When the dialog closes, all of it is live again.
- The scope is the pane only: the terminals, the tab bar and the rest of the window are untouched.
- Two pane dialogs are never up together:
  - Re-layout is greyed while Export or Documentation is up.
  - A palette "export" ask is dropped while any pane dialog is up (`openExport` returns false).
  - The toolbar is inert, so nothing in it can open a second dialog.
- The focus guard stays as a backstop. It still brings back a focus moved to the pane behind it, and it now lets any `role="dialog"` or `role="alertdialog"` opened beside it keep the focus.

**aria-modal and VoiceOver.** aria-modal is gone from all seven pane dialogs: Build it, Clone, Design something new, Documentation, Export, Use a token and the re-layout question. Inert gives the same modality, scoped to the pane. Each dialog keeps its role, its name and its focus trap.
- Why: on macOS, Chromium prunes the accessibility tree to an aria-modal dialog (`aria_modal_prunes_ax_tree`), which could hide the terminals beside the pane from VoiceOver. Inert does not take them out.
- I could not show that pruning in CI. Mutant B put aria-modal back on Export, and its run, 45826837193 on macos-latest, passed 3c's CDP check: through `Accessibility.getPartialAXTree`, the terminal's textarea read the same with the dialog up as before it.
- That does not prove there is no pruning, because the CDP tree may not be the tree VoiceOver walks. The choice rests on Chromium's documented macOS behaviour, and inert does not carry that risk.
- 3c pins what inert does instead: the Ask box leaves the accessibility tree, the terminal's node is as it was, and the terminal can still take the focus.

### Non-blocking items

- **pressedRef**: when a chip or link press leaves the card as it was, the flag is cleared at the next animation frame (cancelled on unmount), so a later card does not take the focus as if just pressed.
- **Tour name**: the 2D tour's nav is named "Tour: {title}" for a picked tour. An answer's tour has no title and keeps "Tour". The title stays across Back and Next. It is in the copy table and the PENDING SIGN-OFF comment.
- **Stale 3D tour stop**: `tourStop3d` is cleared when the 2D map takes over (graphics lost), so graphics that come back never show an old stop.
- The PENDING SIGN-OFF markers are left in place.

### Tests

- Unit:
  - WorldViewSources:
    - While each dialog is up, the pane is inert under a scrim (re-layout in the repo world, then Build it, Export and Documentation in the design world).
    - The dialog itself is not inert, and the pane is live again after each closes.
    - The same holds for the token dialog.
  - WorldView:
    - A palette ask while the re-layout question is up is dropped.
    - Re-layout is greyed while Export or Documentation is up.
    - A 3D tour stop is forgotten when graphics are lost and come back.
    - The 2D tour is named "Tour: First" at stop 1 and after Next.
  - WorldParts: the pressed flag is cleared by the next frame, and the tour is named by its title.
  - paneDialogs and useFocusTrap: no aria-modal, and an alertdialog opened beside the dialog keeps the focus.
- e2e `world-export` 3c, with Export up:
  - The scrim shows and lies over a 2D part.
  - A real click on that part opens no card.
  - A click on Re-layout (or on More when Re-layout is in its menu) opens no second dialog and no menu.
  - A click on the Ask box puts no focus there, "xyz" typed next does not reach it, and the focus stays in Export.
  - The Ask box is out of the accessibility tree, the terminal's node is unchanged, and the terminal can still take the focus.
  - After Cancel, a click at the same spot opens the part's card.
- 3b checks each dialog's role and that it has no aria-modal. lumopolis-sources checks the same for Design something new and Build it.

### Mutation proofs

**Unit.** Each mutation was applied and its tests run, then the file was restored. All were killed.

| Mutation | Red |
|---|---|
| stage children not inert | 2 (pane inert, token inert) |
| toolbar inert without `paneModal` | 2 |
| no scrim | 2 |
| token dialog left out of `paneModal` | 1 |
| re-layout question left out of `paneModal` | 2 |
| `openExport` without its guard | 1 (palette ask dropped) |
| Re-layout not greyed while Export is up | 1 (a first run survived; the new greyed test kills it) |
| the dialogs themselves made inert too | 3 |
| a 3D tour stop kept on losing graphics | 1 |
| the tour title dropped | 1 |
| the tour title lost on Next | 1 (a first run survived; an assert after Next kills it) |
| the card's "Tour: {title}" name off | 1 |
| the pressed flag never cleared | 1 |
| the focus guard letting only aria-modal, or only role dialog, keep the focus | 1 each |
| aria-modal back on Export | 1 |

**e2e** (`world-export.spec.ts`, on ubuntu-24.04 unless named otherwise). Each mutant was pushed to batch/a11y only until its soak had checked it out, and then the branch was put back.

| Mutant | Run | Result |
|---|---|---|
| A: fix reverted (stage, toolbar, scrim), d35c5cab test | 45826659124 | red at the scrim check |
| A2: A with the scrim check dropped | 45828108214 | red at "nor its menu". The forced part click passed because it landed on the dialog, which led to 0c4b74e9 |
| A3: fix reverted, 0c4b74e9 test | 45831702346 | red at the scrim check, still hard, which led to 8d13b7dc |
| A4: fix reverted, 8d13b7dc test | 45832358535 | red on the scrim, the scrim over the part, the part's card, the More menu and the Ask box in the tree. The Ask focus and typing checks passed, because the focus guard backstop still pulled the focus back |
| A5: A4 with the focus guard off too | 45833183018 | red in 3b ("took the focus back"), so serial mode skipped 3c |
| A6: A5 with 3b skipped | 45834208370 | red on every check of 3c, including the Ask focus, typing and focus-stays checks |
| A7: A6 on the d96252c6 test (macos-latest) | 45839240322 | red, but at "a part of the 2D map lies outside the dialog": no live part centre lay beside the dialog on macOS, which led to 7f7825f7 |
| A8: A6 on the 7f7825f7 test (macos-latest) | 45840371038 | red at the same place (126 live points, none beside the dialog), which led to e204bb97 |
| A9: A6 on the final e204bb97 test (macos-latest) | 45841293926 | red on every check of 3c: the scrim, the scrim over the part, the part's card, the More menu, the Ask focus, typing, focus-stays and the Ask box in the tree |
| A9 (ubuntu-24.04) | 45841299127 | red on every check of 3c, as on macOS |
| B: aria-modal back on Export (macos-latest) | 45826837193 | passed (see "aria-modal and VoiceOver" above) |

### Coverage, typecheck, lint, suite

- Coverage over `src/renderer/src/components/World/**` and `useFocusTrap.ts` (1,561 tests): 100% statements, branches, functions and lines.
- typecheck:node, typecheck:web and typecheck:test are clean, and eslint is clean on every changed file. The e2e spec is outside every tsconfig, so it was also checked on its own with `tsc --strict`.
- Whole unit suite: one run, alone, under `.superpowers/suite.lock`, which was released after the run.
  - 32,610 tests passed, 73 were skipped and 15 failed.
  - The 15 failures are in 7 files, all on the main-process side (real git, a PTY or a local git server), which this round does not touch.
  - Each of those files passes alone:

  | File | Alone |
  |---|---|
  | worldScenarios | 14 passed |
  | accountsChooserE2eMock | 35 passed |
  | codeIngest | 27 passed |
  | gitHookE2E | 19 passed |
  | gitSafetyHarness | 32 passed, 1 skipped |
  | mainDisconnectAgentsExit | 6 passed |
  | worldGitHttps | 6 passed, 3 skipped |

### Soaks at e204bb97 (copies [1, 2], pass = 0 failed, 0 retries, no "flaky")

| OS | e2e specs (7 world specs) | export-page |
|---|---|---|
| ubuntu-24.04 | 45841305603: success, 0 failed, 0 retries, 0 flaky | 45841312201: success, 0 retries, 0 flaky |
| windows-latest | 45841318430: success, 0 failed, 0 retries, 0 flaky | 45841324639: success, 0 retries, 0 flaky |
| macos-latest | 45841331260: success, 0 failed, 0 retries, 0 flaky | 45841337118: success, 0 retries, 0 flaky |

3c passed on both copies on every OS.

Earlier soaks, for the record:
- d35c5cab: ubuntu (45826903627, 45826909942) and windows (45826916161, 45826926405) passed. The macOS pair (45826933168, 45826939220) was still queued when the test changed and was cancelled.
- 0c4b74e9 (45831786930 to 45831817234): cancelled when 8d13b7dc replaced it.
- 8d13b7dc: ubuntu (45832405147, 45832411790), windows (45832420839, 45832426845) and the macOS export-page (45832436787) passed. The macOS specs run, 45832431923, failed 3c at line 381, the after-Cancel click on a part, on both copies. That click landed on a part the map's scroll area clipped, and the test was fixed in d96252c6 to e204bb97, as above. It was a test defect, not an app one: 3c's checks with Export up all passed there.
- d96252c6 (45839270449 to 45839300332) and 7f7825f7 (45840377293 to 45840408710): cancelled once mutants A7 and A8 showed their macOS spot pick would fail.
