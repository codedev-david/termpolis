# A11Y review: batch/a11y at 35dcb6c1 (base main 5c163b46)

Reviewer: independent code review. Worktree `C:\Users\DavidEngelhart\repos\termpolis-a11y`, read only, nothing edited, committed or pushed.
Scope: report items Y1-Y10, M2, M8, M9, #43, #59, T5. That is 8 commits, 52 files, +1552/-302.

## Verdict

**NEEDS FIXES**: one blocking issue (I1). Everything else holds up:

- Focus trap, focus return, keyboard reach, roles, live regions, contrast and the 2D list buttons are correct.
- The tests prove the behaviour. Coverage on every changed source file is 100%.
- Typecheck and lint are clean.
- All six soaks are green at 35dcb6c1.
- The diff cannot touch the terminal typing path.

## Blocking issues

### I1: pane dialogs say they are modal and take focus back, but the pane behind still takes mouse clicks. Mouse users' typing lands in the dialog.

- Where:
  - `src/renderer/src/hooks/useFocusTrap.ts:91-97`: the new `focusin` guard.
  - `src/renderer/src/components/World/WorldView.tsx:1144`: `dialogOpen` only greys Export and Build it in the toolbar (WorldToolbar 419/431).
  - `src/renderer/src/components/World/worldTargets.ts:52`: `dialogCls` is an absolutely placed box with no scrim.
  - The pane dialogs this hits: ExportDialog:182, BuildItDialog:65, DocumentDialog:84 and RelayoutConfirm:23.
- What's wrong:
  - While Export, Build it, Document or the Re-layout confirm is open, the map, the 2D list, the toolbar, the Ask row and the card stay live under the pointer. Nothing is `inert`, and no scrim covers them.
  - Before this branch, clicking the Ask box with Export open simply focused the Ask box. Now:
    1. The `focusin` guard sees focus land in the pane outside the dialog.
    2. It moves focus back to the dialog's last focused control, or to the dialog box itself.
    3. The user sees the caret flash in the Ask box, but what they type goes to the dialog. Space or Enter can tick a checkbox or press Export…/Save…/Build.
  - Clicks still act on the background, because the click target is set by the pointer, not by focus:
    - a 2D list item or a building opens a card behind the modal dialog;
    - Re-layout opens a second `aria-modal` dialog beside the first (the two exempt each other in the guard);
    - toolbar menus open.
  - So mouse use has regressed, and the dialog is not really modal. Keyboard and screen-reader paths are fine.
  - The repo already handles this case elsewhere: the home dialogs use a scrim plus `inert={home && homeDialog}` (WorldView 1232), and SignInNeededNotice takes `inert={tokenOpen}` (WorldView 1313). The pane dialogs are the only modal dialogs without it.
- Fix:
  - While `dialogOpen || confirmRelayout || tokenOpen`, set `inert` on the pane's toolbar, the stage (canvas host and 2D fallback), the Ask slot and the WorldCard/evidence box. Put a scrim under the dialog the way the home does.
  - Keep the `focusin` guard as a backstop for screen-reader virtual cursors.
  - This also stops Re-layout opening on top of Export.
- Tests to add (WorldView or paneDialogs):
  - With Export open, the Ask input, the toolbar and the `world-fallback` list sit inside an inert subtree, or have `closest('[inert]')`.
  - A click on a 2D item while Export is open opens no card.
  - A click on Re-layout while Export is open opens no second dialog.
  - Note that jsdom does not apply `inert` to clicks, so assert the attribute and run the click test in the e2e spec.

## Non-blocking items

1. **`aria-modal` on pane-local dialogs and VoiceOver.**
   - Headless Chromium 148 on Windows, checked with a CDP AX-tree dump on my own scratch page: `aria-modal` does not prune the content outside the dialog, so the terminal textarea is still reachable.
   - Safari and VoiceOver on macOS may hide everything outside an `aria-modal` dialog, terminals included. That contradicts the design note "the terminal can still take the focus" (useFocusTrap test, "a dialog inside a pane").
   - Not checked on a Mac. Check with VoiceOver before release, or drop `aria-modal` on pane dialogs and rely on the guard and inert (I1).
2. **Two `aria-modal` dialogs can be up at once.** Re-layout from the toolbar while Export is open (Re-layout is not greyed by `dialogOpen`). The I1 fix covers this. Otherwise, add `confirmRelayout`/`dialogOpen` to the toolbar's disabled set.
3. **WorldCard `pressedRef` can stay true.**
   - It is set on a chip or link press and cleared in `useLayoutEffect([html])`.
   - If a press does not change `html` (for example a tech chip whose glossary card is already shown), the flag carries over to an unrelated later render, and focus may jump to the card body.
   - Fix: clear the flag on the next frame or in the press handler's `finally`.
4. **The tour card drops the tour title.** The old `tourCard` showed it. The new nav shows only "Stop n of m". Was that intended? If not, keep the title as the nav's `aria-label` (e.g. "Tour: {title}").
5. **`tourStop3d` can go stale.** If WebGL pauses (`glPaused`) mid-tour, `shownStop` switches to the 2D state, but `tourStop3d` keeps the last 3D stop. It is shown again if WebGL comes back without a new `onTourStop`. This is minor and cosmetic. Reset it when `glPaused` flips.
6. **Export page with no WebGL** still lists every caption (deviation declared in the report). It is fine as recorded.
7. **`renderFallback` runs on every WorldView render.** This is pre-existing, and the new `data-lit` effect adds DOM writes after each render. It is not an a11y issue. Worth memoising later.
8. **The copy needs sign-off.** The WorldCard comment carries "PENDING SIGN-OFF (A11Y Y2)" for "Stop {n} of {m}", "Back", "Next" and "End tour". Get it signed off before merge, or drop the marker.

## Copy table

New or changed user-visible strings, including accessible names and live-region text.

| String | file:line | Where seen / heard | Note |
|---|---|---|---|
| "Build it" (dialog name) | World/BuildItDialog.tsx:65 | Screen reader, Build it dialog | OK |
| "Open a git repository" | World/CloneDialog.tsx:176 | Screen reader, clone dialog (home) | OK |
| "Design something new" | World/DesignStart.tsx:71 | Screen reader, design start (home) | OK |
| "Drafting your design…" (status) | World/DesignStart.tsx:101 | Announced once while drafting | OK |
| "Drafting your design…" (visible, aria-hidden) | World/DesignStart.tsx:103 | Visible pulse text | OK: hidden from AT so it is not read twice |
| "Generate Lumopolis documentation" | World/DocumentDialog.tsx:84 | Screen reader, Document dialog | OK |
| "Export Lumopolis world" | World/ExportDialog.tsx:182 | Screen reader, Export dialog | OK |
| "Confirm re-layout" | World/RelayoutConfirm.tsx:23 | Dialog name | OK |
| "Re-layout places every part again from scratch and forgets the current arrangement. Continue?" | World/RelayoutConfirm.tsx:29 | Visible plus description | Clear. "places every part again" reads a little stiff; "lays out every part again" would read more naturally |
| "Cancel" / "Re-layout" | World/RelayoutConfirm.tsx:36, :42 | Buttons (Cancel takes focus) | OK |
| "Use a token" | World/RepoAccessDialog.tsx:59 | Dialog name | OK (same as the visible title) |
| "Evidence {chip}" | World/WorldAnswer.tsx:142 | Evidence chip name in Ask answers | Accurate. "Show evidence: {chip}" would say what the press does |
| "Thinking…" / mic notice (status) | World/WorldAsk.tsx:300 | Announced while thinking | OK |
| "Tour" (nav name) | World/WorldCard.tsx:291 | Landmark on tour cards | Consider "Tour: {title}" (non-blocking 4) |
| "Stop {n} of {m}" | World/WorldCard.tsx:292 | Visible on tour card | Pending sign-off marker |
| "Back" / "Next" / "End tour" | World/WorldCard.tsx:293-295 | Tour buttons (aria-disabled at the ends) | OK |
| "Stop {n} of {m}: {caption}" | world/engine/cards.ts:164 (tourStopText), WorldView.tsx:1357, world-export/controls.ts:569 | Announced per stop, app and export page | OK |
| "Lumopolis could not map this project." | World/WorldEmptyState.tsx:52 | Inside the new role=alert failure | OK |
| "Mapping: {stage}" / "Mapping started" | World/WorldEmptyState.tsx:95 | Status while mapping | OK. Stage names come from main, so check they read as words, not ids |
| "No worlds yet. Pick one of the choices above to make your first." | World/WorldHome.tsx:217 | Home list, empty | Colour change only |
| "Something stopped Lumopolis from loading. Your terminals are fine." | World/WorldPaneBoundary.tsx:57 | Pane failure, now the heading's description | OK |
| "Close" | World/worldPane.tsx:301 | Failure fallback, takes focus | OK |
| Tech chips `{tech}` with glossary title, part links `{name}`, edge links `{summary}` | world/engine/cards.ts:58, :63, :64, :123 | Card body, now buttons | OK: names unchanged, role now button |
| "Map of {title}" | world/engine/fallback2d.ts:96 | 2D SVG image name | Unchanged in this diff |

## Evidence checked

- **Diff read in full**, every file group:
  - useFocusTrap, usePaneDialog, RelayoutConfirm and all pane and home dialogs;
  - WorldView (Esc cascade, tour2d, lit2d, map2dPlayer, status regions, menuMaxHeight);
  - WorldCard, WorldAsk, WorldEmptyState, WorldPaneBoundary, WorldAnswer, WorldToolbar and ExportMenu;
  - engine cards, createWorldViewer and fallback2d;
  - world-export boot and controls;
  - Accounts/Sheet, whose use of useFocusTrap behaves the same as before.
- **Focus behaviour reasoned through, and backed by tests:**
  - The opener is captured at render, so focus returns to a control that went grey while the dialog was up.
  - If the opener was unmounted, focus goes to the pane, and with no pane to the terminal.
  - `restore:false` for the clone, design and token dialogs.
  - Nested traps step once on Tab (`defaultPrevented`).
  - A sibling `aria-modal` is exempt from the guard.
  - The Esc cascade closes the innermost layer first.
  - Re-layout puts focus on Cancel.
- **Mutation check, by reasoning against the assertions** (no scratch run, because each one kills a named test):
  - Removing the `focusin` listener fails useFocusTrap "brings the focus back when a click or a screen reader moves it to the pane behind".
  - Reading the opener in the effect instead of at render fails "...greyed while the dialog is up".
  - Dropping the `defaultPrevented` guard fails "steps only once on Tab when traps are nested" and "leaves a Tab another handler already took".
  - Changing fallback2d `item()` back to `<li tabindex>` fails themesFallback.test.ts:71 (`tagName === 'BUTTON'`) and :77/:128, plus WorldView.test.tsx:2196.
- **Coverage:** a targeted vitest run of 26 test files, 1008 tests, all passed. `--coverage.include` named the 28 changed src files. The result is 100% statements (4123/4123), 100% branches (2698/2698), 100% functions (899/899) and 100% lines (3108/3108), and every file is at 100%.
- **Typecheck:** node, web and test configs all exit 0.
- **Lint:** 0 errors. The only warnings in changed files are the existing `react-refresh/only-export-components` warnings in WorldAnswer, WorldHome, WorldToolbar and worldPane.
- **Soaks:** all six are `conclusion: success`. Each log shows `git checkout ... 35dcb6c14deeb7ff08013d3adb5af0625504c763` / "HEAD is now at 35dcb6c". The run metadata's headSha is main, because the runs were dispatched from main with a ref input.
  - 45812518218, 45812533835, 45812545309 and 45812559730: e2e shards pass, and none print a "failed" or "flaky" summary line.
  - 45812575965 (macOS): attempt 1 failed in shard (4,1) only; attempt 2 is green in every shard.
  - 45812597049: export page green.
- **Terminal typing path:** the diff cannot touch it.
  - The typing e2e (e2e/world-view.spec.ts, about lines 250-257) closes the card and the pane before typing.
  - The only new document-level listener is the `focusin` guard. It exists only while a pane dialog is mounted, and it ignores targets outside the pane, so a terminal is never one of them.
  - The macOS attempt-1 shard failure is therefore runner load, not this diff. Not blocking.
- **AX check:** a headless Chromium 148 CDP accessibility-tree dump of a scratch page. `aria-modal` does not prune outside content there. VoiceOver is untested (non-blocking 1).

---

# Re-review 1: fix round 1 at e204bb97 (base main 5c163b46, diff `35dcb6c1..e204bb97`)

## Verdict

**APPROVE.** I1 is closed and there are no new blocking issues. The non-blocking items below can go in a later round or be accepted as they are.

## Blocking issues

None.

## I1: closed

- **What is inert while a dialog is up** (`paneModal`, WorldView.tsx:1156):
  - `paneModal` is `dialogOpen || confirmRelayout || (repoUpdate !== null && tokenOpen)`.
  - The toolbar is inert through its existing `inert` prop (WorldView.tsx:1256).
  - A layout effect on the stage makes every stage child inert except `role="dialog"` or `role="alertdialog"`. That covers the 3D canvas host, the 2D fallback, the frame-rate readout, the legend, the notice stack (so the sign-in notice too), the tour-said status, the card, the evidence box and the Ask slot.
  - The only stage-level dialogs are RelayoutConfirm and RepoAccessDialog, and they stay live. Export, Build it and Document are siblings of the stage, so they are never inert.
  - Nothing else sets `inert` directly on a stage child, so the effect resetting it after every render clobbers nothing.
- **The scope stops at the pane:**
  - The pane root is positioned in both layouts (`worldPaneStyle`: relative when docked, absolute as an overlay), so the scrim (`absolute inset-0`, z 9, `aria-hidden`) covers the pane only.
  - The stage has no z-index, so it makes no stacking context. RelayoutConfirm (now z 10) and RepoAccessDialog (`dialogCls` z-10) sit above the scrim.
  - Terminals are untouched. 3c checks this in the real app: the terminal's AX node is the same as before, and it takes the focus.
- **No two dialogs at once:**
  - Re-layout is greyed while `dialogOpen`.
  - The whole toolbar is inert, so Export, Build it, Re-layout and More can't open anything.
  - `openExport` returns false on `paneModal`, so a palette ask is dropped.
  - The sign-in notice is inert, so the token dialog can't open over Export.
  - The only role=dialog/alertdialog elements in the pane are the seven dialogs. The widened guard exemption (useFocusTrap.ts:94) therefore lets nothing else keep the focus.
- **Focus after close when the opener sat in the inert region:**
  - useFocusTrap restores in a passive `useEffect` cleanup. That runs after the layout effects that clear `inert` (the toolbar's and the stage's) and after the opener is re-enabled. So the Export button, greyed and inert while the dialog was up, takes the focus back.
  - e2e 3b proves it in the real app, and passed in both copies on ubuntu, windows and macOS:
    - focus is back on `world-export` after Export closes;
    - focus is back on Re-layout, or on More when Re-layout sat in the menu, after the re-layout question closes.

## Dropping aria-modal

- **It is correct.** The ARIA APG treats `aria-modal` as optional when the content outside the dialog really is inert. Here the content that matters (the pane) is inert and out of the AX tree, which 3c checks for the Ask box through CDP.
- **The dialog keeps its context.** Each dialog keeps `role="dialog"` (or `alertdialog`), an accessible name and the focus move on open. Screen readers say "dialog" and its name on entry from the role and the focus, not from `aria-modal`. Without `aria-modal`, a virtual cursor can leave the dialog, but only to the terminals and the rest of the window. That is the intended "modal in the pane only".
- **It matches the home.** The home dialogs (Clone, Design something new) also have no `aria-modal` now. They sit over a scrim (`world-home-scrim`) with the home behind them and the toolbar inert. No `aria-modal` is left on any element under components/World; the one hit in WorldView.tsx is a comment.
- **Not verified:** a real VoiceOver pass on macOS. The implementer's CDP check on macOS could not show pruning either way, which they say themselves. The choice rests on Chromium's documented macOS pruning, and inert does not have that risk. I agree with it.

## e2e 3c soft checks

- **A failed soft check still fails the test.** Playwright's `expect.soft` records the failure, carries on, and marks the test failed at the end. Mutant A9 shows it: 0584ca9c reverts the stage inert, the toolbar inert, the scrim and the focus guard, and skips 3b. Runs 45841293926 (macOS) and 45841299127 (ubuntu) both conclude `failure`, with 3c marked failed in both copies. The failures named are:
  - a scrim covers the pane;
  - the scrim lies over the part;
  - a click on a part of the 2D map opened no card;
  - nor its menu;
  - the Ask box took no focus;
  - nothing typed reached the Ask box;
  - the focus stayed in Export;
  - the Ask box is out of the tree.
- **Preconditions are hard checks.** A part spot beside the dialog, an Ask spot, and the dialog taking the focus are all hard `expect`s, so a geometry miss fails loudly instead of passing for nothing.
- **It proves that clicks outside the dialog do nothing:**
  - Real `page.mouse.click` at points picked while the pane was live, outside the dialog's box, and hit-tested to land on the element itself. A positive control follows: after Cancel, a click at the same spot opens the card.
  - This covers a 2D part, Re-layout or More, and the Ask box plus typing into it.
- **Weak spots, non-blocking:**
  - "Re-layout opened no second dialog" did not fire in A9, because greying Re-layout was not reverted. The unit test "Re-layout is greyed while Export or Documentation is up" proves that path.
  - A9 reverts the focus guard together with inert, so the Ask-box focus checks do not isolate inert alone. The scrim and card checks do, and each unit mutation was killed on its own (report table).
  - The 3D canvas is not clicked in 3c. The scrim covers it, and the hit test shows the scrim on top.

## Non-blocking items (new)

1. **Closing the token dialog in the world view puts the focus on the pane, not on "Use a token".**
   - What I saw: in a scratch copy (my temp dir, now removed) I added a probe test to WorldViewSources. "Use a token" was focused and pressed, then Cancel was pressed. `document.activeElement` was then the `world-view` pane.
   - Why: RepoAccessDialog uses `usePaneDialog(dialog, false)`, and its comment says the opener gives the focus back. SignInNeededNotice does that only for its busy and stopping cases, not when the token dialog closes. The code path is the same at 35dcb6c1, so this round did not regress it. The focus is not lost to body.
   - Fix: in WorldView `closeToken`, or in an effect on `tokenOpen` going false, focus the notice's token button, which is live again by then. Or give RepoAccessDialog a `restore` prop set to true in the world view.
2. **Copy sign-off.** "Tour: {title}" joins the PENDING SIGN-OFF (A11Y Y2) marker in WorldCard.tsx. It needs signing off before merge, like the rest of that list.
3. **Earlier items.** The first review's non-blocking items 4 (tour title) and 5 (stale 3D tour stop) are fixed. Item 3 (pressedRef) is fixed with a next-frame clear, which is cancelled on unmount. Items 6 and 7 stand as before.
4. **The tour-said status goes quiet behind a dialog.** The tour-said `role="status"` and the notices are inert while a dialog is up, so a live announcement made meanwhile is not read. Acceptable, since nothing tours while a dialog is up.

## Copy table (fix round 1)

| String | file:line | Where seen / heard | Note |
|---|---|---|---|
| "Tour: {title}" (nav name; "Tour" for an answer's tour, which has no title) | World/WorldCard.tsx:309 | Landmark name on the 2D tour card | Good. Pending sign-off |

There are no other new user-visible strings. The `aria-modal` removals change no names.

## Evidence checked (re-review 1)

- **Diff read:** `35dcb6c1..e204bb97`, 17 files. All of src was read in full, plus the e2e 3b and 3c changes, the unit tests for inert and the scrim (WorldViewSources), and the report's Fix round 1 section.
- **Worktree:** at e204bb97, with a clean status.
- **Coverage:** a targeted vitest run of 26 files and 1015 tests, all passing. `--coverage.include` named every src file changed in `5c163b46..e204bb97`. The result is 100% statements (4142/4142), branches (2719/2719), functions (904/904) and lines (3121/3121).
- **Typecheck:** the node, web and test configs all exit 0.
- **Lint:** eslint on the files changed in this round gives 0 errors and 0 warnings.
- **Soaks:** all six conclude `success` at attempt 1, and each log shows "HEAD is now at e204bb9". None prints a failed or flaky line, and 3b passed in both copies on each OS.

  | Run | OS | Result |
  |---|---|---|
  | 45841305603 | ubuntu-24.04 | 3c ran and passed ×2 |
  | 45841318430 | windows-latest | 3c ran and passed ×2 |
  | 45841331260 | macos-26 | 3c ran and passed ×2 |
  | 45841312201, 45841324639, 45841337118 | ubuntu, windows, macOS | export-page jobs, 53/66/66 passed |

- **Mutants:** 45841293926 and 45841299127 both conclude `failure`, and both checked out 0584ca9c ("mutant A9 ... not for merge"). That commit is the revert described above, on top of e204bb97.
- **Terminal typing path:** still untouched. The round adds only pane-scoped inert and a scrim inside the pane.
