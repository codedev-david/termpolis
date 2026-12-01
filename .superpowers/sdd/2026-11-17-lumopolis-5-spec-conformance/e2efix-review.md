# e2efix review (0abe6cab..7e5213c7, 3 commits)

### Spec Compliance

- Spec compliant for items 1 and 2 and for the constraints (no timeout raised, no retry added, ES2020 clean, no process enumeration in app runtime code).
- Item 3 (world-responsive test 3): the change is correct, but the root cause is a hypothesis, not a measurement. See Important 1.
- Cannot verify from the diff: the Linux runs (h1-h3). The report is the only evidence.

### Strengths

- Item 1 is fixed at its source. The New Terminal dialog is the only dialog in `components/` with a `fixed inset-0` overlay and no Esc handling. `AddTerminalModal.tsx:36-40` adds a handler of the same shape as `HistorySearchModal.tsx:13-17` and `PastAISessions` (listener on window or document, removed on unmount). It has a unit test, and test 8 now fails at the step that left the dialog open (`world-platform.spec.ts` `toHaveCount(0)`).
- Item 2: the root cause is shown by a before/after repro with a clean `[shutdown]` quit in the app's log. The fix does not touch timeouts.
- `global-setup.ts:52-56` escapes the regex metacharacters, and `execFileSync` runs no shell, so spaces in the path need no quoting. The launch argv is `path.resolve('out/main/index.js')` in both `e2eLaunchArgs` (`launch.ts:54`) and `probeAppVersion` (`launch.ts:285`). The pkill pattern is therefore the same string as the argument the app is started with. All 82 `electron.launch` callers go through `e2eLaunchArgs` or pass `--user-data-dir` themselves (checked by grep).
- The report states plainly that the mechanism for item 3 is unconfirmed, and that old main kills runs on the shared box.

### Checks run, per named risk

**047b0a02, matching on the checkout's path**
- On Linux and macOS it matches only this checkout's `out/main/index.js`, and a path with spaces or metacharacters is handled (see Strengths). Electron's child processes die with the main process.
- Gap: the pattern is unanchored. `/tmp/e2efix/out/main/index.js` would also match `/home/david/tmp/e2efix/out/main/index.js`, and `index.js.map`. See Minor 1.
- Gap: two simultaneous runs of the same checkout still kill each other. This is the same class of bug, only narrower. See Minor 2.

**047b0a02, nothing stopped on Windows**
- Safe for the single-instance lock. `e2eUserDataDir` makes a fresh `mkdtemp` dir per label per run (`launch.ts:43-50`), so a leftover app cannot hold the next run's lock.
- Safe on the CI runner. Every Windows job in `test.yml` is `windows-latest`, a fresh VM.
- Residual risk on a long-lived Windows dev machine: a leftover Electron may keep node-pty's native files open, and a later `npm ci` or rebuild can then fail with EBUSY. The old `taskkill` hid this. See Minor 3.

**047b0a02, stress-test and memory-leak cleanup**
- Both still clean up their own apps: `stress-test.spec.ts:53-54` and `memory-leak.spec.ts:122-123` call `quitApp` in `afterAll`, and `memory-leak.spec.ts:115` also calls it mid-spec. Per `launch.ts:304-315`, `quitApp` bounds the quit and falls back to `killTree` (taskkill /T on Windows, a process-group SIGKILL elsewhere).

**3ad304b0, Esc handler**
- Consistent with the other dialogs (window or document keydown, removed on unmount).
- It cannot fire while the dialog is closed. Both parents mount it conditionally (`Sidebar.tsx:253`, `App.tsx:1289`), so the listener only exists while the dialog is open. The unit test covers removal after `unmount`.
- Focus return: nothing handles it, as in the sibling dialogs. The dialog has no autofocus, so focus stays where it was (usually the `+ Add Terminal` button, which stays mounted). The change does not worsen this.
- A native `<select>` popup that is open consumes its own Esc in Chromium, so the dialog stays open. The dialog has no other dropdown.
- If an xterm textarea has focus while the dialog is open, Esc closes the dialog and also reaches the pty. The sibling dialogs behave the same way, so Minor 4.

**7e5213c7, two-frame wait**
- It cannot hang. The wait is bounded at 5 s by `setTimeout`, and `steady` is bounded by its own `end`.
- It cannot pass without settling. On expiry the sample returns `no frame <performance.now()>`, which never equals the previous sample. `same` resets to 0, so four equal samples need four drawn-frame samples. A page that never draws gives `steady` = false, which is a soft failure with `no frame` in the log. The audit does not run on stale layout.
- Cost: the worst-case overshoot of `steady` grows from about 1 s to about 5.25 s per call. `settleBudget` bounds the call, but a page that cannot draw now burns more of the test budget before it fails.
- `layoutSignature` has two callers, both through `steady` (`world-responsive.spec.ts:239`, `export-page/responsive.page.ts:73`). The export-page browsers draw headless, so they are unaffected.

### Issues

#### Critical (Must Fix)
None.

#### Important (Should Fix)
1. `e2e/helpers/layoutAudit.ts:370-390` (item 3): the fix is a read of the code, and the mechanism was never measured. The frame-gap instrumentation (8f7ead64) never ran, and d1 and d2 did not catch the failure. The only test-3 failure on the box came before the fix. After it there are 3 clean runs, and at a roughly 1-in-5 flake rate three passes happen about half the time anyway. The change is strictly more conservative and I found no way for it to hide a failure, but "root-caused" is not shown. Before accepting it, run test 3 alone about 10 times with `--repeat-each=10 --retries=0` at 7e5213c7 on an otherwise idle Linux box. A frame-gap log from one 5K run, or the same plus a failing run at 0abe6cab, would settle it. Also note the macOS CI flake "answer with the empty note at 768x1024: the pane settled" on cfb86bc1. It has the same shape (a settle miss), and whether this change covers it is unknown.

#### Minor (Nice to Have)
1. `e2e/global-setup.ts:53`: the pkill pattern is unanchored, so it matches any longer path ending in the same text, and `index.js.map`. Anchor the pattern, for example `(^| )<path>( |$)`.
2. `e2e/global-setup.ts:52-56`: a second Playwright run in the same checkout, started while one is going, still kills the first run's app. Add a comment saying so, or add a per-run marker.
3. `e2e/global-setup.ts:52`: on a long-lived Windows machine a leftover app is never stopped, and it may later hold node-pty files open (EBUSY on rebuild). CI is unaffected. Worth one comment line.
4. `AddTerminalModal.tsx:37`: the handler does not check `e.defaultPrevented`, and Esc with xterm focused also goes to the pty. This matches the sibling dialogs, so it is optional.
5. `tests/components/AddTerminalModal.test.tsx`: the new test covers Esc, a non-Esc key and unmount. It does not cover a changed `onCancel` prop (the effect re-subscribes with the new callback), though both parents pass a new arrow each render.

### Assessment

**Spec compliance:** compliant for items 1 and 2. Item 3 is complete as code, with an evidence gap (Important 1).

**Task quality:** Needs fixes. No code change is required. Important 1 asks for a repeat run of test 3 at 5K (or the frame-gap log) so the root cause is shown, not inferred. Approve once that run is clean.
