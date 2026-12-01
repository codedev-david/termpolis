# Termpolis 1.63.3: Known limits line for the release notes

Approved by the lead on 2026-11-30, verbatim. The last sentence (the `cmd /c` / PowerShell wrapper gap of the orphaned-runtime change) was added the same day on the lead's ruling, after the line was first approved. The sentence after it (the standard-install guard) was added the same day on the lead's wording, with the Constrained Language Mode non-ASCII case folded in. The sentence after that (the `\\?\` form) was added the same day on the lead's ruling, verbatim except that `\\?\` is in a code span so the release notes' Markdown keeps both backslashes.

The release notes are generated: release.yml creates the draft with `gh release create "$TAG" --generate-notes --draft` (release.yml:59), so this line is not in the repo. **Paste it by hand into the v1.63.3 draft release after release.yml has created the draft and before the draft is published.**

---

Known limits: On a PC where Windows' process details service (WMI) is slow, a scan can wait up to 3 minutes (counted once PowerShell is running) before it shows a basic list instead. The tab counts the wait, and Cancel stops the scan at once. In locked-down PowerShell (Constrained Language Mode) there is no basic list: a scan that WMI never answers fails after 5 minutes unless you press Cancel, and characters outside plain ASCII in process names and command lines show as `?`. On Windows, Processes lists a node, Python or other runtime whose own parent has exited, but not one still running under a `cmd /c` or PowerShell wrapper that lost its parent. On Windows, an orphaned runtime outside a standard Node.js, Python or uv install, or one whose path Windows won't report (in locked-down PowerShell this includes any path with characters outside plain ASCII), is listed as a leftover but never marked stuck; select it to end it. A process whose path is reported in `\\?\` form is listed but not marked stuck when it runs from Program Files. On 1.63.3, a memory search scoped to a folder misses notes filed under a different spelling of that folder (its 8.3 short name). Fixed in 2.0.

---

Sources:
- the 3-minute WMI wait: CIM_WAIT_MS at src/main/stuckProcesses.ts:230;
- the 5-minute backstop: SCAN_TIMEOUT_MS at stuckProcesses.ts:231;
- the counter, Cancel and basic-list note: src/renderer/src/components/SettingsPane/ProcessesSettings.tsx:74-84, 252-276, 494-496;
- the docs: docs/DOCUMENTATION.md:315;
- measured on a real runner in PR #51 Tests 46430801608 ("WMI delayed 86400 s: basic list of 145 processes in 182.8 s").
- the wrapper gap: the orphan pass in src/main/stuckProcesses.ts lists a `cmd /c` or PowerShell wrapper only while its tree holds git, a headless agent, an MCP server or a shell, and the runtime under it still has a live parent (the wrapper).
- the 8.3 spelling (added 2026-11-30 on the lead's RELAY R2 ruling (a)): release/1.63.x keys a project by its spelling as given (projectKeyOf in src/main/projectKey.ts lowercases and swaps separators only), so a short and a long spelling of one folder get different keys in memoryWrite and memorySearch. Main spells short names out in both (hasShortPart/expandShortPath, WPA).
- the standard-install guard: runtimeInstall and RUNTIME_INSTALL_RES in src/main/stuckProcesses.ts (release/1.63.x at 138f458a; 1b12dae5 lacked the -32/-arm64 suffix on the all-users python.org pattern); the path is WMI's ExecutablePath, and Constrained Language Mode replaces non-ASCII with `?`, so such a path never matches. Proved on a real runner by stuckProcessesWindowsProof (the runner's hostedtoolcache node is listed, never stuck, and Kill all stuck skips it).
- the `\\?\` form (added 2026-11-30 on the lead's ruling): the Program Files Node.js and all-users python.org patterns in RUNTIME_INSTALL_RES are anchored at the drive letter, so a `\\?\C:\Program Files\...` path does not match; pinned by stuckProcesses.test.ts at 9460e9e1 and the mutants orph-path-unanchored and orph-path-unanchored-python. The end-anchored patterns match either form. Follow-up on main: strip a `\\?\` or `\\.\` prefix before matching.
