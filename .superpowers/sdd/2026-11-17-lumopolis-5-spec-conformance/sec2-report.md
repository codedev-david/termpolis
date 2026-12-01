# SEC-2 report: session permission handlers narrowed to an allowlist

Ruling: progress.md line 582. Branch `refs/heads/batch/sec`, one commit **e6209a2c** on origin/main 2dc91edb
(worktree `C:\Users\DavidEngelhart\repos\termpolis-sec`, local branch `t35/sec`). Not merged to main.

## The problem

In `src/main/index.ts` (createWindow), both handlers granted everything to any page:
`setPermissionRequestHandler((_wc, _p, cb) => cb(true))` and `setPermissionCheckHandler(() => true)`.

## What replaced them

New module `src/main/permissionPolicy.ts`, installed by `installPermissionPolicy(session, deps)`:

- It is installed on the window's session in createWindow, and on **every** session through
  `app.on('session-created')`. That handler is registered in the single-instance branch before `whenReady`,
  so the default session is covered too.
- **Origin gate.** A permission is granted only when all of these hold:
  - the webContents is the Termpolis window's;
  - it comes from the main frame;
  - the requesting URL is the app page;
  - the security and embedding origins are the app origin.
- **What counts as the app page.** Dev builds compare the dev-server origin. Packaged builds compare the same
  file, as host plus decoded path, case-folded on Windows; the origin of a file is opaque, `file:///`.
- **Check handler.** A check with no webContents (a worker) is refused.
- **Denial log.** A refused permission logs one line, `[permissions] denied <permission> <request|check>: <reason>`,
  to console.warn, which goes to the app log.
  - The line never contains a URL.
  - The permission name is sanitised.
  - Each line is logged once, with at most 64 different lines, so a page cannot flood the log.
- **On error.** If deciding throws, the permission is refused.
- **Camera flag.** `setGestureCamera(on)` / `gestureCamera()` is the main-side flag that WP-GESTURE will set.
  It is off by default.
- **e2e seam.** Under `NODE_ENV=test` only, the flag is exposed as `globalThis.__termpolisGestureCamera`.

## Every permission found, and the verdict

There is only one window and one session. There is no BrowserView, WebContentsView, `<webview>`, iframe or
`session.fromPartition` on any branch. The world viewer is a pane in the main window, and an export opens in the
OS browser through `shell.openPath`, outside Electron.

| Permission | Used by | Verdict |
|---|---|---|
| `media`, mediaTypes `audio` | voice input `hooks/useVoiceInput.ts` (getUserMedia); MicTester.tsx (enumerateDevices + getUserMedia); the WorldAsk / DesignStart mic checks | **Allowed** |
| `media`, `video` | nothing yet: hand control (WP-GESTURE) | **Allowed only while `setGestureCamera(true)`**; refused by default ("the camera is only for hand control, which is off") |
| `media` with no kinds, an empty list or an unknown kind (screen or tab capture) | nothing | Refused ("not a microphone or camera") |
| `clipboard-sanitized-write` | navigator.clipboard.writeText/write: Copy for Teams and the export copy (`lib/exportTerminal.ts`, a ClipboardItem), AppLogModal, FileDiffModal, PairingModal, LinkedPairing fallback | **Allowed** |
| `clipboard-read` | Monaco's context-menu Paste in the Shell Config editor (navigator.clipboard.readText) | **Allowed** |
| `notifications` | `lib/limitWatch.ts` osNotify (web `new Notification`) | **Allowed** |
| geolocation, fullscreen, pointerLock, openExternal, midi/midiSysex, hid, serial, usb, display-capture, idle-detection, window-management, fileSystem, storage-access, and the rest | not used (no requestFullscreen, no pointer lock, no mailto/tel links, no device APIs) | Refused ("not on the allowlist") |

The terminal paste and copy, `clipboard:*` IPC, and main-process `Notification` all go through main's own
modules, which need no session permission.

## Tests

### Unit tests

**`tests/electron/permissionPolicy.test.ts`** (new, 53 tests, 100% statements, branches, functions and lines of
`permissionPolicy.ts`) covers:
- the allow table and the deny table, for requests and for checks;
- each media kind and the camera flag;
- a foreign webContents, a subframe, and a foreign requesting URL, security origin or embedding origin;
- missing details;
- dev-server and file pages, Windows case-folding, and malformed escapes;
- the exact log lines, never a URL, the dedupe and the 64-line cap;
- a deps function that throws, which refuses;
- a null session.

**`tests/electron/mainIpcTerminal.test.ts`** replaces the old "grants the microphone" grant-all test with three
tests:
- **Wired policy:** mic granted; camera refused; another webContents or a foreign URL refused; clipboard check
  granted; geolocation and a null webContents refused; the test hook turns video on and off.
- **Dev-server page:** the page served from the dev server is granted.
- **`session-created`:** that handler puts the policy on a new session.

### Local checks

- typecheck:node, typecheck:web and typecheck:test are clean.
- eslint shows 0 errors on the changed files; the new files have 0 warnings.
- The main vitest project gave 21346 passed and 7 failed, in 4 real-git or PTY files: codeIngest,
  gitSafetyHarness, worldGitHttps and accountsChooserE2eMock. All 7 were timeouts under full-suite load. The 4
  files re-run alone gave 99 passed, 0 failed. None of them loads the permission code.

### e2e

**`e2e/permission-policy.spec.ts`** (new) launches **without** `--use-fake-ui-for-media-stream`. That switch
answers media requests itself and never calls the session handler, which voice-capture and voice-noise-gate still
use, so they cannot prove the handler. The spec keeps only `--use-fake-device-for-media-stream`. It proves, in the
real runtime:
1. the voice mic button reaches Listening through the handler;
2. getUserMedia audio is granted, while video and audio+video are refused (NotAllowedError); permissions.query
   gives microphone granted and camera denied;
3. clipboard-read, clipboard-write and notifications are granted (Notification.permission `granted`);
   geolocation is denied and getCurrentPosition fails with error code 1;
4. the main-side camera flag turned on allows video and audio+video; turned off again, video is refused and
   audio still works.

## Soak (ref e6209a2c, copies [1, 2], 4 shards each)

Specs in every run:
- permission-policy
- voice-capture and voice-noise-gate
- clipboard-paste
- copy-survives-repaint
- linked-machines
- monaco-shell-config
- app

| OS | Run | Result |
|---|---|---|
| ubuntu-24.04 | 45651092154 | success: 49 passed per copy, 0 failed, 0 flaky, 0 retries |
| windows-latest | 45651108731 | success: 49 passed per copy, 0 failed, 0 flaky, 0 retries |
| macos-latest | 45651124529 | success: 49 passed per copy, 0 failed, 0 flaky, 0 retries |

The 2 skips in each copy are app.spec's own `test.skip` cases: "Swarm Dashboard modal opens" and "MCP server
health check". All 4 permission-policy tests passed in both copies on every OS.

## Notes for later work

- **WP-GESTURE:** call `setGestureCamera(true)` when hand control starts and `setGestureCamera(false)` when it
  stops. The camera is refused at all other times.
- **New permissions:** a new feature that needs another permission adds it to `GRANTED` in
  `permissionPolicy.ts`, along with a row in that file's header comment and in the unit table.

## Fix round 1 (review sec2-review.md, 7 Minors)

Commit **b3e801d2f00bf12a407e49ba3db96b60a8bb33c5** on `batch/sec`, on top of e6209a2c. Each fix was test-first:
the unit test was written, seen to fail, then the code changed.

- **M1: legacy screen capture asked for with the microphone.**
  - Electron does not expose it to main. `details.mediaTypes` names only DEVICE_AUDIO_CAPTURE and
    DEVICE_VIDEO_CAPTURE kinds. So `getUserMedia({audio: true, video: {mandatory: {chromeMediaSource: 'desktop'}}})`
    reaches the request handler as `['audio']`, and the same video asked for on its own reaches it as `[]`.
  - `securityOrigin` is the page's origin either way, and there is no field for `chromeMediaSource`. Main
    cannot tell this request from a microphone request.
  - The fix is in the page. `src/renderer/src/lib/mediaGuard.ts` is installed first by `main.tsx` (through
    `installMediaGuard.ts`), before any other module runs. It replaces `MediaDevices.prototype.getUserMedia`
    with a wrapper that cannot be replaced or removed (writable false, configurable false).
  - The wrapper takes a `structuredClone` of the constraints, so a getter or a proxy cannot show it one thing
    and Chromium another. It rejects with `NotAllowedError` ("Screen capture is not allowed in Termpolis") if
    `chromeMediaSource` or `chromeMediaSourceId` appears anywhere, or if the constraints nest deeper than 8
    levels. Otherwise it passes the copy on.
  - The prefixed callback-style `navigator.webkitGetUserMedia` is refused outright.
  - Its limit: a subframe has its own unguarded getUserMedia. Main refuses every request that is not from the
    main frame, so a subframe gets nothing. The e2e proves this.
  - The comment in `permissionPolicy.ts` about media kinds is corrected and points to the guard.
  - The main-side refusals are unchanged: a request with no kinds, a `screen` or desktop kind, and the camera
    while hand control is off.
- **M2: the check handler is as strict as the request handler.**
  - A check is refused if `isMainFrame !== true`, or if `requestingUrl` is missing or is not the Termpolis page.
  - `securityOrigin` and `embeddingOrigin` must be the app's origin when they are given.
  - The old unit test "origin alone decides" became "is as strict as a request".
  - The soak proves Electron 43 passes both fields for the media, clipboard and notifications checks: the
    page's checks are still granted.
- **M3: devices.**
  - `bluetooth`, `hid`, `serial` and `usb` are refused by name, with their own reason ("a Bluetooth, HID,
    serial or USB device is never shared").
  - `installDeviceRefusals(session)` goes on the window's session and on every `session-created` session. It
    does four things:
    - `setDevicePermissionHandler` always says no;
    - `setBluetoothPairingHandler` answers `{confirmed: false}`;
    - `select-hid-device` and `select-usb-device` are cancelled with `callback()`;
    - `select-serial-port` is cancelled with `callback('')`.
  - `refuseBluetooth(webContents)` goes on every webContents through `web-contents-created`. It calls
    `preventDefault` and then `callback('')` on `select-bluetooth-device`. Without that handler Electron picks
    the first device.
  - Each method is set only when the session has it.
- **M4: install paths with `%`.**
  - `fileUrlOf(path)` builds the page URL the way `loadFile` does: `url.format` escapes only `?` and `#`, then
    Chromium encodes spaces and non-ASCII and keeps a lone `%`. `pathToFileURL` also escapes `%`, which would
    not match.
  - The comparison decodes safely: a lone `%` becomes `%25` before `decodeURIComponent`, and a malformed
    sequence falls back to the escaped text, so the check no longer throws.
  - Tests cover install paths with `%`, `%41%2`, `%E0%A4%A`, spaces, `#`, `?`, `\u00e9` and `\u65e5\u672c`, as
    POSIX and Windows paths. Each is checked against the URL Chromium would load, and against
    `pathToFileURL` where the path has no `%`.
- **M5: e2e.** Four serial tests were added to `e2e/permission-policy.spec.ts`:
  - **5:** a real `navigator.clipboard.writeText` then `readText` round trip, with non-ASCII text. It runs with
    CDP focus emulation, so it never takes the keyboard. Main's clipboard is checked to hold the text, then put
    back.
  - **6:** an iframe injected through `page.evaluate` is refused the microphone (`NotAllowedError`).
    `permissions.query` in the frame says `denied` for microphone and clipboard-read, while the page still says
    `granted`.
  - **7:** the legacy capture is refused in the real page. This covers desktop video with the microphone,
    `screen` with a source id, and desktop audio, and checks that the guard's descriptor is not writable or
    configurable.
  - **8:** Settings > Voice: the microphone tester's device list shows each fake microphone by its own name,
    never empty and never the "Microphone N" placeholder.
  - Screen capture through `getDisplayMedia` stays out: Termpolis sets no display-media handler, so Electron
    refuses it already.
- **M6:** `__termpolisGestureCamera` is exposed only when `NODE_ENV === 'test'` and `!app.isPackaged`. A
  unit test boots both ways: an unpackaged build gets the hook, a packaged build gets `undefined`.
- **M7:** at the cap, one last line is logged: `[permissions] 64 denials logged; further denials are not
  logged`. After that, nothing is logged until `resetPermissionLog`.

### Checks

- `typecheck:node`, `typecheck:web` and `typecheck:test` all pass.
- eslint reports 0 errors on the changed files. The warnings in `src/main/index.ts` (144) and the one in
  `mainIpcTerminal.test.ts` are the same as before.
- Coverage of `permissionPolicy.ts` and `mediaGuard.ts` together is 100%: 146/146 statements, 109/109 branches,
  30/30 functions and 117/117 lines.
- Unit files:
  - permissionPolicy and mediaGuard: 83 passed;
  - mainIpcTerminal, run alone: 153 passed;
  - mainIndexBranchesB: 26 passed.

### Soak (ref b3e801d2, copies [1, 2], the same 8 specs)

| OS | Run | Result |
|---|---|---|
| ubuntu-24.04 | 45660026823 | success: 53 passed per copy, 0 failed, 0 flaky, 0 retries |
| windows-latest | 45660038363 | success: 53 passed per copy, 0 failed, 0 flaky, 0 retries |
| macos-latest | 45660047395 | success: 53 passed per copy, 0 failed, 0 flaky, 0 retries |

That is 49 tests as before plus the 4 new permission-policy tests (5 to 8), which passed in both copies on every
OS. The 2 skips in each copy are app.spec's own `test.skip` cases, as before. The page's own media, clipboard
and notification checks were still granted under M2's stricter check, so Electron 43 passes `isMainFrame` and
`requestingUrl` for them.

## Fix round 2 (re-review sec2-rereview.md: 1 Important, 7 Minors)

Commit 91b2e57e0df87b30069c4eb4c1752b5c6effb981 on `batch/sec`.

- **I1:** the packaged-build test in `mainIndexBranchesB.test.ts` now sets `process.resourcesPath` to a temp
  folder for the boot and puts the original descriptor back in `finally`, the way the test at :507 does. The
  file passes (26 tests), and the whole main project exits 0 with no "Unhandled" in the output.
- **m1:** the select-hid-device, select-serial-port and select-usb-device listeners are gone, because Electron
  cancels those requests when nothing listens. These stay:
  - the device-permission handler, which says no;
  - the Bluetooth pairing handler, which answers `{ confirmed: false }`;
  - the select-bluetooth-device cancel. Electron's typings (electron.d.ts, `select-bluetooth-device`) say that
    with no listener, or with one that does not call `preventDefault`, "the first available device will be
    automatically selected". The code comment cites this.

  The unit tests check that no chooser listener is added to the session.
- **m2:** the comments in `mediaGuard.ts` and `permissionPolicy.ts` now say what the guard does and doesn't do:
  - It refuses the legacy desktop constraint when the page asks for it the ordinary way.
  - A script already running in the page can get around it, but that script has the preload API too, so the
    guard takes away no power it already had.
  - Nothing Electron gives main identifies screen capture.
  - The claim that a subframe is covered by main is gone.
- **m3:** `createAppPage` records the main window's committed URL: `getURL()` on the window's first
  `did-navigate`, as long as it is the same kind of page (a file page for a file build, the same origin for
  the dev server). `appPageUrl` returns that URL, and the computed one until it arrives. `createWindow` calls
  `appPage.track(mainWindow.webContents)` before the load.
  - The unit test uses `\\server\share\Termpolis\resources\app.asar\out\renderer\index.html`. Before the
    navigation, Chromium's spelling `file://server/share/...` does not match the computed URL, because
    `new URL` gives the UNC path an empty host. After the navigation it matches and is granted, and another
    file on the share is still refused.
  - Other tests cover a page of another kind being ignored, a computed URL that throws, and a null webContents
    or one without events.
  - mainIpcTerminal checks the same thing through `createWindow`: `once('did-navigate')` is registered, and the
    committed UNC URL is granted.
- **m4:** `installDeviceRefusals` remembers its sessions in a WeakSet, and `refuseBluetooth` does the same for
  its webContents. The unit tests check that a second call adds nothing, and that re-creating the window twice
  does not call `setDevicePermissionHandler` or `setBluetoothPairingHandler` on its session again.
- **m5:** e2e test 6 frames the app page itself (`<page URL>?permission-frame`), which has the same origin as the
  page. The test asserts that the frame is at that URL and has not started. `main.tsx` starts nothing when
  `window.top !== window.self`: no log bridge, no settings writes, no render. Without the preload the frame has
  no IPC either.
  - How I proved the rule is what the test exercises:
    - Main gets the frame's own committed URL as `requestingUrl`. That is the app page plus a query, which
      `isAppPage` accepts, so the URL rule passes it. It also gets `isMainFrame: false`, so only
      `isMainFrame === true` refuses it.
    - A new unit test feeds exactly those details. With `isMainFrame: true` they are granted, and as a subframe
      they are refused.
    - I disabled both `isMainFrame === true` checks in `permissionPolicy.ts` and ran the unit tests. Five failed,
      the new binding test among them. I then restored the file and confirmed it was unchanged.
    - I could not run the same mutation through e2e here, because the worktree's local electron-vite build fails
      on the fontawesome CSS through the node_modules junction. The reasoning: with the rule gone, the frame's
      microphone request and clipboard check would be granted, and test 6's `NotAllowedError`/`denied`
      assertions would fail.
- **m6:** a unit test asserts the exact lines for the framed request and check:
  - `[permissions] denied media request: not from the Termpolis window`
  - `[permissions] denied clipboard-read check: not from the Termpolis window`

  It also checks that neither line contains a URL or path. The earlier exact-line tests for geolocation, the
  camera and the 64 cap still pass.
- **m7:** `installMediaGuard` returns `true` without changing anything when `getUserMedia` is already
  non-writable and non-configurable. The test installs the guard three times: there is no throw, the guard is
  the same, and it still refuses desktop capture.

### Checks

- `tsconfig.node.json`, `tsconfig.web.json` and `tsconfig.test.json` all typecheck clean.
- eslint reports 0 errors on the changed files. The warnings (144 in `src/main/index.ts`, 1 in
  `mainIpcTerminal.test.ts`) are the same as before.
- Coverage is 100% on both files:
  - `permissionPolicy.ts`: 124/124 statements, 100/100 branches, 28/28 functions, 100/100 lines.
  - `mediaGuard.ts`: 42/42 statements, 34/34 branches, 6/6 functions, 32/32 lines.
- Unit files: permissionPolicy 79 passed, mediaGuard 13, mainIpcTerminal (alone) 155, mainIndexBranchesB 26.
- Full runs:
  - The main project, with `--maxWorkers=4`, exits 0: 731 files passed and 7 skipped, 21384 tests passed and 72
    skipped. "Unhandled" does not appear in the output.
  - The renderer project exits 0: 397 files and 10793 tests passed, with no "Unhandled".
- The first main run, with the default worker count, had four git-heavy files time out under load (codeIngest,
  gitHookE2E, memoryPrimerHook, worldScenarios). After that the vitest pool died with EPIPE. Run alone, those
  four files pass (84 tests). The run with 4 workers above is the clean one.

### Soak (ref 91b2e57e, `e2e/permission-policy.spec.ts` only, copies [1, 2])

| OS | Run | Result |
|---|---|---|
| ubuntu-24.04 | 45669636464 | success: 8 passed per copy, 0 failed, 0 flaky, 0 retries |
| windows-latest | 45669663275 | success: 8 passed per copy, 0 failed, 0 flaky, 0 retries |
| macos-latest | 45669697104 | success (after rerunning one job): 8 passed per copy, 0 failed, 0 flaky, 0 retries |

On macOS, empty shard job e2e (2, 1) never got a runner: it had no steps and was cancelled after 24m47s in
GitHub's arm64 queue. The spec runs in shard 1, and it passed in both copies. I reran the cancelled job, it
succeeded, and the run is now green.

## Re-review 2 items (rebased onto origin/main 62294909, now d344b8c4)

- **R2-m1:** `createAppPage` records the committed URL only when it names the same file as the computed one
  (`samePage`, `fileOf`). The comparison:
  - uses the decoded path, case-folded on Windows, and ignores the query and hash;
  - treats a UNC server as the same file whether it is the URL's host (`file://server/share`) or the path's
    first segment. new URL spells it `file://///server/share`, and `file:////server/share` also matches;
  - for the dev server, still compares the origin.

  When the window commits any other page, the tracker logs one line with no URL in it ("the window committed a
  page that is not the Termpolis page; grants stay with the computed page URL"), keeps the computed URL, and
  watches the next navigation. A computed URL that cannot be built records nothing.

  The tests were written first, and three failed before the change:
  - a `splash.html` committed first is refused and logged once, and the real page after it is recorded and
    granted;
  - the same file in several spellings is accepted, while another file, folder, server, share or scheme is
    refused;
  - a computed URL that throws records nothing.

  mainIpcTerminal checks the splash-then-page order through `createWindow`.
- **R2-m2:** the test exists. In `tests/electron/permissionPolicy.test.ts`:
  - :467, "a subframe at the app page itself is refused by the main-frame rule alone, with one exact line each",
    asserts the exact media request and clipboard-read check lines and that neither has a URL or path;
  - :456, "refuses a denied request and logs one line naming the permission and why, never a URL", asserts
    `[permissions] denied geolocation request: not on the allowlist` exactly.
- Checks after the rebase:
  - the three typechecks and eslint on the changed files are clean;
  - permissionPolicy and mediaGuard pass 94 tests at 100% coverage (177/177 statements, 145/145 branches);
  - mainIndexBranchesB, run alone, passes 26 tests with exit 0;
  - mainIpcTerminal passes 155 tests;
  - "Unhandled" appears in none of the output.

  No soak was run, as you said: only main-side logic that the unit tests cover changed.
