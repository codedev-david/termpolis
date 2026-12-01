# MACSWARM review (worktree termpolis-macswarm, head 0fce00f8, base 28d88a03)

## Spec Compliance: ✅

1. Converted presses (S, B, K, Shift+B/C/F/H/K/M/P/S/X, /): all are app shortcuts. App.tsx:393 uses `primaryModifier(e)` for Ctrl+K, Ctrl+Shift+A/B/J/D/Y/M/P/S and Ctrl+/. The configurable bindings (sidebar Ctrl+B, history Ctrl+Shift+H, terminal search Ctrl+Shift+F, copy Ctrl+Shift+C, Ctrl+Shift+K, clear Ctrl+Shift+X) go through `matchesKeybinding` (keybindings.ts:243), which accepts `ctrlKey || metaKey`, so Meta works on mac. No Ctrl+Tab, Ctrl+1..4 or other literal-Ctrl press was converted.
2. Kept as Control: Ctrl+C and Ctrl+U are shell keys; Ctrl+V is already `Meta+V` on darwin; Ctrl+Shift+Q matches the docs (DOCUMENTATION.md:85 and :2008) and `matchesKeybinding` accepts either modifier; e2e/manual/ untouched. No other `Control+` presses remain outside those.
3. No assertion, timeout or retry changed. In clipboard-paste.spec the only change is the poll source (terminalText to terminalLogicalText), with the same 15000 timeout and the same MARKER.
4. `__termpolis_terminal_lines` exists (TerminalPane.tsx:322-338). It rejoins wrapped rows, drops trailing blank lines, and takes no argument for the active terminal. The test calls it that way and joins with an escaped '\n' (0fce00f8). A marker has no newline, so the wrapped-row case now matches.
5. Only 26 e2e spec files changed (85 insertions, 76 deletions). No src or docs changes.

⚠️ Cannot verify (not run, per instructions): Windows/Linux behaviour is inferred from ControlOrMeta being Control there. The soak 45510664706 evidence was taken from the report, not re-read.

## Strengths
- Root cause is correct and fixed in the tests only; the product stays untouched.
- The kept-Control exceptions are reasoned and match the product (SIGINT, platform-aware paste, documented Ctrl+Shift+Q).
- The logical-lines helper reuses an existing read-only hook, so no product change was needed.

## Issues
- Critical: none.
- Important: none.
- Minor:
  - e2e/clipboard-paste.spec.ts:216 keeps `Control+Shift+Q` while its neighbours (:208, :225) use ControlOrMeta. This works on mac, because `matchesKeybinding` accepts ctrl or meta, but the mixed use is only explained by the docs. Fix (optional): add a one-line comment saying Q stays Ctrl per the docs.
  - Several specs still carry comments or test names saying "Ctrl+K" or "Ctrl+Shift+S" (agent-swarm.spec.ts:78, app.spec.ts:212). They are harmless wording and were left alone to keep the diff small.

## Assessment: Approved
