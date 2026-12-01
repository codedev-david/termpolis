# WSMAC: workspaces.spec.ts test 7 on macOS

Status: DONE_WITH_CONCERNS. The fix is pushed and the target soaks passed on all three OSes. The whole-suite safety-net soaks were still running when this session was cut off (see "Resume here").

Branch: `t26/wsmac`, worktree `C:\Users\DavidEngelhart\repos\termpolis-wsmac`, pushed to `refs/batch/wsmac` at head **11d819d7ed145ea5a7804ec4ecd9af8117f04af2** (base `origin/main` 0fce00f8, the SHA of the failing soak).

## Verdict: product bug

This was a product bug, not a test bug. On a window as short as the macOS runner's, the sidebar squeezed the terminal list to 0px. The rows were still laid out but clipped to nothing, so a real user could not click a terminal row, its close button or its edit button. The list was not even visible. Playwright reports exactly this case as "element is visible, enabled and stable" plus "intercepts pointer events": the button's own box is non-empty, but the boxes of the Terminals header (`px-3 py-1.5 flex items-center justify-between`) and the footer (`p-2 border-t`) sit on top of it.

## Root cause

In `src/renderer/src/components/Sidebar/Sidebar.tsx` the `<aside>` is a flex column. The terminal list (`flex-1 overflow-y-auto`) was the only child that could shrink: an overflow container gets an automatic min-height of 0, while the sections above it keep their content height. Those sections are Lumopolis and its hint, AI Agents with three agent cards, Workspaces and Workflows. With two saved workspaces they total about 530px. Whatever height the window has left goes to the list, and on the macOS runner that is nothing.

## Evidence

All numbers come from a temporary diagnostic in test 7, commit 037bf892 (since dropped from the branch), soak runs 45521785780 (mac), 45521790373 (win) and 45521794889 (linux):

| OS | Screen | Window content | Terminal list (top+height) | Rows' scrollHeight |
|---|---|---|---|---|
| macOS | 1024x768, work area 1024x677 (menu bar + Dock) | 1024x674 | **596+0** | 72 |
| Windows | 1024x768, work area 1024x720 | 1024x720 | 588+55 | 72 |
| Linux (xvfb) | 1280x1024 | 1200x800 | 604+118 | 118 |

- The 1200x800 BrowserWindow is clamped to the work area on macOS and Windows. On macOS the list is 0px tall, so the click is intercepted every time, which matches "both copies, both tries" in soak 45510664706.
- Windows is already clipped (55px for 72px of rows). It passes only because row 1's close button (at y=598, 16px tall) still sits inside the 55px. Linux has room to spare.
- The trace snapshot from 45510664706 (shard 4, copy 1, retry 1) shows the terminal-list container with no ref, which fits a zero-size box.
- Existing CI evidence: the Tests run 45475556087 on main passed test 7 on `e2e-windows (4)` and `e2e-full (4)` (Linux) in 5.6s. So the failure was macOS-only only because of the window size, and the bug is latent on every OS.

## Fix

Commit 11d819d7: everything between the toolbar and "+ Add Terminal" is now one `flex-1 min-h-0 overflow-y-auto` region (`data-testid="sidebar-scroll"`). The rows sit in a plain `data-testid="sidebar-terminal-list"` div with no scroller of its own, and the footer stays pinned below the region. At any window height every row can be scrolled to, and "+ Add Terminal" is always on screen. The test was not changed and has no force clicks: test 7's click passes as written.

## Pins

- e2e, commit 608ba379: new test `6a` in `e2e/workspaces.spec.ts`. It sets the window content to 1000x460 on every OS, scrolls each row's close button into view, and checks with `elementFromPoint` that the button is the topmost element at its own centre. It also checks that "+ Add Terminal" ends inside the window, then restores the window size. **It was proven red on the old product**: pin-only soaks 45526521812 (ubuntu) and 45526526272 (windows) both failed with "the ✕ of WS-Terminal-1 must be the topmost element at its own centre".
- unit, also in 11d819d7: `tests/components/Sidebar.test.tsx` asserts that the scroll region has `flex-1 min-h-0 overflow-y-auto`, that it holds the sections, the Terminals header and the rows, that there is no nested scroller or flex-1 between a row and the region, and that "+ Add Terminal" sits outside it. It fails on the old Sidebar and passes on the new one. Locally, `Sidebar.test.tsx`, `cov-sidebar-agents.test.tsx` and `WorkspaceList.test.tsx` pass (63/63). The act() warnings in that output predate this change. tsc (web) is clean, and eslint shows only an old no-explicit-any warning at line 119.

## Commits (refs/batch/wsmac)

1. `608ba379` e2e: workspaces pins that each terminal row's close button takes the click in a short window
2. `11d819d7` sidebar: the sections and the terminal rows scroll as one region, so a short window no longer squeezes the terminal list to nothing

## Soaks

| Run | Ref | OS | Copies | Specs | Result |
|---|---|---|---|---|---|
| 45521785780 / 45521790373 / 45521794889 | 037bf892 (diagnostic) | mac / win / linux | [1] | workspaces | diagnostic only (mac red as expected) |
| 45526521812 | 608ba379 (pin, old product) | ubuntu-24.04 | [1] | workspaces | failure on 6a, expected |
| 45526526272 | 608ba379 (pin, old product) | windows-latest | [1] | workspaces | failure on 6a, expected |
| **45526612863** | 11d819d7 | macos-latest | [1,2,3] | workspaces | **success**, 13/13 each copy, no retries |
| **45526618012** | 11d819d7 | windows-latest | [1,2,3] | workspaces | **success**, 13/13 each copy, no retries |
| **45526625816** | 11d819d7 | ubuntu-24.04 | [1,2,3] | workspaces | **success**, 13/13 each copy, no retries |
| 45526682374 | 11d819d7 | macos-latest | [1] | whole suite | RUNNING at checkpoint |
| 45526686684 | 11d819d7 | windows-latest | [1] | whole suite | RUNNING at checkpoint |
| 45526692939 | 11d819d7 | ubuntu-24.04 | [1] | whole suite | RUNNING at checkpoint |

## Concerns

- The sidebar layout changes for every spec. The three whole-suite soaks are there to catch a spec that leaned on the old inner scroller, and they had not finished.
- Visually, the sections now scroll away with the list when the sidebar overflows, and only the toolbar and "+ Add Terminal" stay fixed. That is the intended trade-off: before, the list simply vanished.

## Resume here

1. `gh run view <id> --json conclusion` for 45526682374, 45526686684 and 45526692939. For each one, also check `gh run view <id> --log | grep -E "retry #|flaky| [0-9]+ (passed|failed)"`.
2. If all three are green with no retries: done, and 11d819d7 is ready to land.
3. If one fails, check whether the failing spec depends on the sidebar structure (the old `aside .flex-1.overflow-y-auto` list, or scroll position). If it does, fix it in the worktree and push to `refs/batch/wsmac`. If it is a known unrelated flake, note it here.
