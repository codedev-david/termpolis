# SEC-2 re-review: fix round 1 (t35/sec, b3e801d2 on e6209a2c)

## What I ran

- `git diff e6209a2c b3e801d2` and `origin/main...b3e801d2`, then read permissionPolicy.ts, mediaGuard.ts, installMediaGuard.ts, main.tsx, the index.ts wiring, the e2e spec and the unit tests.
- Unit tests and coverage (local, with the env prep): `tests/electron/permissionPolicy.test.ts` and `tests/renderer/mediaGuard.test.ts` give 83/83 passing, and 100% statements, branches, functions and lines on both files (146/146, 109/109, 30/30, 117/117).
- `tests/electron/mainIpcTerminal.test.ts`: 153/153 pass.
- `tests/electron/mainIndexBranchesB.test.ts`: 26/26 pass, but the run exits **1** with an unhandled rejection. See I1.
- Soak runs 45660026823, 45660038363 and 45660047395 are "E2E soak" runs. Their run metadata says main 2dc91edb, but their checkout step fetched `ref: b3e801d2…`, so they did test this branch. Permission-policy tests 1-8 show passing on every shard whose results are visible in the log. The logs contain **no `[permissions]` lines**, because main's console output is not captured there.
- Bypass experiment: I built mediaGuard.ts with esbuild into the scratchpad and loaded it in a page under the local Electron 30.5.1, with `--use-fake-device-for-media-stream`. The request handler only recorded each request and always denied, so no real capture could happen. Results are in M2.
- Chromium vs Node URL parsing of the install path: I ran Playwright Chromium on Windows against Node's `URL`. Results are in M3.

## Original findings

| # | Status | Notes |
|---|---|---|
| M1 legacy screen capture with the mic | Fixed for the app's own code paths | mediaGuard refuses any `chromeMediaSource`/`chromeMediaSourceId`, mandatory, optional or advanced, at any depth up to 8, and refuses deeper nesting. It checks a structuredClone and passes the same clone on, which defeats getters and proxies. Desktop video alone (mediaTypes `[]`) is refused in main as `media-unknown`. Remaining gap: page script can get around the guard (M2), and the comments overclaim. |
| M2 check looser than request | Fixed | decideCheck (permissionPolicy.ts:176-184) now needs `isMainFrame === true`, the app page URL and app origins, so it is as strict as decideRequest. It refused no legitimate check: e2e 1-8 pass, including test 8, where MicTester's device labels depend on the media check being granted. Workers and cross-origin subframes are refused, and the app has neither. |
| M3 Web Bluetooth open | Fixed, with a defect in the sibling serial handler (M1 below) | `select-bluetooth-device` is cancelled on every webContents via `web-contents-created` (index.ts:4374), and the `refuseBluetooth` signature matches Electron 43. `setBluetoothPairingHandler` and `setDevicePermissionHandler` signatures are correct. Windows created later are covered: the per-webContents listener goes on through the app event, and the session handlers through `session-created`. |
| M4 lone `%` in the install path | Fixed | decodePath escapes a lone `%`. Drive-letter case, backslashes, `|` → `%7C`, `%41`, spaces and non-ASCII match Chromium after case folding and decoding. UNC paths do not match (M3 below), but that fails closed. |
| M5 bypasses unproven in Chromium | Mostly fixed | e2e tests 6-7 exercise a subframe and the guard in real Chromium. Test 6 does not bind `isMainFrame` (M4 below), and the cross-realm hole is untested (M2). |
| M6 test hook gated by env | Fixed in source; **the new test breaks the unit run** (I1) | index.ts now gates the hook with `!app.isPackaged` inside `NODE_ENV === 'test'`. |
| M7 log silent at cap | Fixed | One cap line is logged once at MAX_LOGGED=64 (`capNoted`), and this is unit-tested. |

## Findings

### Critical

None.

### Important

**I1. The new M6 test leaves an unhandled rejection, so `vitest run` exits 1 and the Tests workflow fails on every OS.**
- **Where:** tests/electron/mainIndexBranchesB.test.ts:782-787 ("is NOT set in a packaged build, even under NODE_ENV=test").
- **Failure:**
  - `boot({ packaged: true })` runs the packaged branch of `agentAdapterPath()` (src/main/index.ts:3607-3610), which does `join(process.resourcesPath, …)`. `process.resourcesPath` is undefined under vitest, so the whenReady continuation at index.ts:5943 rejects with `TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string. Received undefined`.
  - The test's own assertion still passes, but Vitest reports "1 unhandled error" and exits 1. I reproduced it locally with the whole file and with `-t "is NOT set in a packaged build"` alone. Both exit 1, and the error is attributed to this test.
  - `--retry=2` in test.yml:192/195 does not help, because unhandled errors fail the run.
  - The soak only runs e2e, so this has not shown up in CI yet. The next Tests run on this branch will go red.
- **Fix:** do what the existing packaged test does at mainIndexBranchesB.test.ts:507-530. Define `process.resourcesPath` as a temp dir for the boot and restore it in `finally`. Alternatively, await the boot's ready chain and assert it did not reject.

### Minor

**M1. The `select-serial-port` listener has the wrong signature, so cancelling the serial chooser throws.**
- **Where:**
  - permissionPolicy.ts:252 (the hand-typed `DeviceSession.on`), :256-260 (CHOOSERS) and :272-279 (the shared listener).
  - Tests that lock in the wrong arity: tests/electron/permissionPolicy.test.ts:433-436 and the new chooser test in tests/electron/mainIpcTerminal.test.ts.
- **Failure:**
  - Electron's real signature is `(event, portList, webContents, callback)` (electron.d.ts:11189-11192). `select-hid-device` and `select-usb-device` are `(event, details, callback)`.
  - The shared listener calls its third argument, which for serial is the `WebContents`. That throws `TypeError: callback is not a function` after `preventDefault()`, so the chooser is neither run nor cancelled, and `navigator.serial.requestPort()` stays pending.
  - main's `uncaughtException` logger (index.ts:~4352) catches it, so the app does not crash.
  - It is probably unreachable today, because the `serial` permission check is refused first.
  - The hand-typed interface is why tsc did not catch it.
- **Fix:**
  - Give serial its own listener, `(ev, _ports, _wc, cb) => { ev.preventDefault(); log; cb('') }`.
  - Type `ses` as Electron's `Session`, or `Pick<Session, 'on' | …>`, so the overloads are checked.
  - Make the tests call each listener with Electron's real argument order.
  - Simpler option: with no listener, Electron cancels HID, serial and USB requests by default (per its docs). Bluetooth is the only chooser that needs a listener, so the three session listeners could be dropped and the denial logged from the permission check instead.

**M2. Script running in the page can get around mediaGuard. Confirmed in Electron 30, and the comments say it can't.**
- **Where:**
  - mediaGuard.ts:10-13 (the claims "no other code holds the original getUserMedia" and "main refuses every request that is not from the main frame").
  - mediaGuard.ts:16, 30-32, 67 and 72 (the live global calls `Set.prototype.has`, `Object.entries`, `Array.prototype.some`, `structuredClone` and `Function.prototype.call`).
  - The matching comment at permissionPolicy.ts:20-29.
- **Failure:** each bypass below sent `{ video: { mandatory: { chromeMediaSource: 'desktop' } } }` from the page:
  - (B) Cross-realm call: `iframe.contentWindow.MediaDevices.prototype.getUserMedia.call(navigator.mediaDevices, DESK)`.
  - (C) Taking the captured original by overriding `Function.prototype.call` once.
  - (D) Replacing the global `structuredClone` with something that returns a getter object.
  - (E) Overriding `Set.prototype.has`.
  - (F) The iframe's `Navigator.prototype.webkitGetUserMedia` called on the parent's `navigator`.

  Each one reached main's handler as `isMainFrame: true`, from the page's own URL, with `mediaTypes: []`. Main refuses `[]` as `media-unknown`. With `audio: true` added, the same request reads as `['audio']` and main would grant it, which hands over the whole screen. Only the direct call (A) was stopped by the guard, and the iframe's own request (G) was stopped by main's main-frame rule.

  To do any of this, an attacker needs script running in the renderer, which already gets the preload API. So this is defence in depth, not a new hole, but the comments promise more than the code delivers.
- **Fix:**
  - Take primordials at install time: `const apply = Reflect.apply`, `const clone = structuredClone`, an uncurried `Set.prototype.has`, `Reflect.ownKeys`/`Object.keys` and `Array.isArray`. Call `apply(original, this, [copy])`.
  - Reword both comments to say the guard covers the app's own code and ordinary use, not hostile script already running in the page. A cross-realm call cannot be closed from the page without patching every new frame's realm.
  - No stronger fix exists in main: Electron 43's media request details carry only `mediaTypes` and `securityOrigin`, and `setDisplayMediaRequestHandler` only covers `getDisplayMedia`. `display-capture` is already refused.
  - If the residual risk matters, an optional extra is for main to grant `media` with `['audio']` only while the renderer has said, over IPC, that a voice capture is starting.

**M3. An install on a UNC path refuses every grant.**
- **Where:** permissionPolicy.ts:102-105 (`fileUrlOf`) and index.ts:851. The test oracle is at tests/electron/permissionPolicy.test.ts:92.
- **Failure:**
  - For `\\server\share\T\index.html`, Node's `new URL('file:///\\server\share…')` gives `file://///server/share/T/index.html` with an empty host.
  - Chromium on Windows commits `file://server/share/T/index.html` with host `server`. Its `fileKey` therefore differs, and the microphone, clipboard and notifications are all refused. It fails closed, so this is not a security issue, but voice is broken for anyone running the app from a network share.
  - A `\\?\C:\…` path makes the URL constructor throw, which also denies.
  - The test oracle uses Node's `url.format` + `URL`, not Chromium's parser, so it cannot catch this.
- **Fix:** compare against the URL the window actually committed, i.e. `webContents.getURL()` recorded on the main frame's first `did-navigate`, or normalise UNC paths to `file://host/share/…` in `fileUrlOf`. Add a UNC case to the test.

**M4. The default session gets the device refusals twice, and once more on every macOS re-create.**
- **Where:** index.ts:4369-4372 (`session-created`) and index.ts:901-902 (`createWindow`).
- **Failure:**
  - The default session gets one set of listeners from `session-created` and another from each `createWindow` call. On macOS, every window re-create after "activate" adds another three listeners.
  - When a chooser fires, every listener calls `preventDefault()` and then invokes the same callback again. Electron's callbacks are once-callbacks, so later calls are at best ignored, and they may throw into the `uncaughtException` log.
  - The setter handlers simply overwrite each other, so they are harmless.
- **Fix:** install the `on` listeners once per session, either only from `session-created` or with a `WeakSet<Session>` of sessions already done. Keep `createWindow`'s call for the setters if you want them re-applied.

**M5. e2e test 6 would still pass if the main-frame rule regressed.**
- **Where:** e2e/permission-policy.spec.ts:188-225.
- **Failure:** the frame is `srcdoc`, so its `requestingUrl` is `about:srcdoc`, and `isAppPage` refuses it whether or not `isMainFrame === true` is checked. If someone removed `details?.isMainFrame === true` from decideRequest or decideCheck, test 6 would stay green.
  - The unit tests do bind the rule: permissionPolicy.test.ts:206 checks `fromPage({ isMainFrame: false })`.
  - In real Chromium, nothing tests a subframe at the app's own URL.
- **Fix:** add a frame whose URL passes `isAppPage`, for example the app page with `#frame` and a query that the renderer exits early on, and assert that it is refused. Or note in the test that it covers only the URL rule.

**M6. Nothing asserts the denial log, and CI cannot see it.**
- **Where:** e2e/permission-policy.spec.ts (no assertion on `[permissions]` lines), and the soak logs (zero `[permissions]` lines).
- **Failure:** the soak logs can't show what was refused in the field, and the M2 evidence is test-level only. If the logging broke, nothing would notice.
- **Fix:** have the e2e collect main's console, for example through `electronApp.process().stdout` or a test-only `ipcMain` echo, and assert one line per refused permission, with no URL in it.

**M7. installMediaGuard is not idempotent.**
- **Where:** mediaGuard.ts:74.
- **Failure:** a second call in the same realm fails. It throws `TypeError: Cannot redefine property: getUserMedia`, because the first call made the property non-configurable. That happens if the module is evaluated again, for example by a dev HMR update that does not end in a full reload, or by a future second import path. The throw aborts the renderer's module graph from main.tsx's first import. Today Vite does a full reload, so this is latent.
- **Fix:** return `true` early when `proto.getUserMedia` is already non-configurable and non-writable, or wrap the `defineProperty` in a try/catch that leaves the existing guard in place. Add a unit test that installs twice.

## Verdict

**NEEDS FIXES.** I1 has to be fixed before merge, because it turns the Tests workflow red. The Minors can be fixed in the same round or noted. M1, the serial signature, and the comment corrections in M2 are cheap and worth doing now.

Counts: Critical 0, Important 1, Minor 7.

---

## Re-review 2: fix round 2 (91b2e57e on b3e801d2)

### What I ran

- `git diff b3e801d2 91b2e57e`, plus a read of the new `createAppPage`, the WeakSet guards, the `main.tsx` framed check, and the e2e and unit test changes.
- `tests/electron/mainIndexBranchesB.test.ts` alone: 26/26 pass, **exit 0, and no "Unhandled" anywhere in the output**.
- `tests/electron/mainIpcTerminal.test.ts`: 155/155 pass.
- `permissionPolicy.test.ts` + `mediaGuard.test.ts` with coverage: 100% statements (166/166), branches (134/134), functions (34/34) and lines (132/132) on both files.
- Soaks 45669636464, 45669663275 and 45669697104 are all "E2E soak success", and their checkout fetched `ref: 91b2e57e`. Tests 1-8 show passing on every shard visible in the logs.
- Electron 30.5.1 experiment (scratchpad `gumexp/main2.cjs`; the handler denies everything):
  - A page framed itself as `frame.html?permission-frame`, as test 6 now does.
  - The frame's `getUserMedia` reached the request handler with `isMainFrame: false` and `requestingUrl` = the page file with the query.
  - Its `clipboard-read` query reached the check handler the same way.
  - `did-navigate` fired once for the main frame only. The subframe's load produced only `did-frame-navigate main=false`.

### Round-1 findings

| # | Status |
|---|---|
| I1 unhandled rejection | **Fixed.** The packaged-boot test gives `process.resourcesPath` a sandbox dir and restores it afterwards. The file exits 0 with no unhandled errors. |
| m1 serial chooser signature | **Fixed by removal.** The HID, serial and USB listeners and the hand-typed `on` signature are gone. With no listener, Electron cancels those requests. `setDevicePermissionHandler` and the refused `hid`/`serial`/`usb` checks still deny, so the refusal is still logged through the permission path. |
| m2 guard bypassable from page script | **Accepted as a documented residual.** Both headers now say what the guard does not stop and why. Primordials are still not captured, which I accept given that such a script already has the preload API. |
| m3 UNC install | **Fixed.** Grants are checked against the URL the window committed. The UNC case is unit-tested with Chromium's spelling, `file://server/share/…`. See the questions below for whether that URL can be poisoned. |
| m4 double install | **Fixed.** `refusedSessions` and `refusedContents` are WeakSets, so each session and each webContents gets its refusals once. `installPermissionPolicy` still runs twice on the default session, but its setters just overwrite each other, which is harmless. |
| m5 test 6 didn't bind the main-frame rule | **Fixed.** The frame is now the app page itself; the test asserts `at: 'app-page'`. The experiment confirms only the main-frame rule can refuse it. `main.tsx` leaves the app unstarted when framed (`window.top !== window.self`). The preload does not run in subframes, so the frame has no IPC. |
| m6 denial log not asserted | **Open** (carried as R2-m2). |
| m7 not idempotent | **Fixed.** A second install returns `true` when the property is already non-writable and non-configurable, and this is unit-tested. Chromium's own method is a writable, configurable WebIDL method, so the first install is not skipped. |

### The coordinator's questions

1. **Can the recorded URL be poisoned?** Not by anything reachable today.
   - **Subframes:** `did-navigate` is main-frame only (confirmed above), so a frame cannot set it.
   - **First navigation only:** `track` runs just before main's own `loadFile`/`loadURL` (index.ts:909 and 924-928), and `once` records only that navigation.
   - **Redirects:** file URLs do not redirect. In dev, a redirect away from the dev server's origin fails `sameKind` and is not recorded, which fails closed.
   - **Error pages:** a load error either commits a `chrome-error:` URL, which `sameKind` rejects, or the failed URL itself, which is the app page.
   - **Later navigations:** they can never re-record. The `will-navigate` lock (index.ts:919) also blocks renderer-initiated ones. Even if the window ended up on a foreign page, its requests would carry a `requestingUrl` that does not match the recorded page, so they would be refused.
   - **Early requests:** a request processed before `did-navigate` falls back to the computed URL, which fails closed only for UNC installs.
   - The remaining weakness is the one below (R2-m1).
2. **Is the right window keyed when several exist?** Yes.
   - Main creates exactly one `BrowserWindow` (index.ts:864), and `isAppContents` is an identity check against `mainWindow.webContents`. Any other webContents (DevTools, a future window) is foreign whatever URL it shows.
   - `appPage` holds one URL, not one per window. That is right for one window. A macOS re-create replaces it with the new window's first commit, which is the same file.
   - The WeakSets are keyed by the session and webContents objects themselves, so a re-created window's new webContents gets its own Bluetooth cancel.
3. **Is I1 gone?** Yes: exit 0, 0 "Unhandled", 26/26.
4. **Regressions:** none found. The framed `main.tsx` change was accepted by the coordinator. The framed copy still evaluates its module graph, including the media guard in its own realm, but it renders nothing and has no preload API.

### Findings

Critical: none. Important: none.

**R2-m1 (Minor, hardening). A committed URL is trusted on its kind alone.**
- **Where:** permissionPolicy.ts `sameKind` (141-151) and `createAppPage().track` (165-170).
- **Failure:** for a file build, any `file:` URL the window commits first becomes the granted page for the window's lifetime. That is safe today, because the first navigation is always `loadFile(rendererIndexFile())`. If a later change made the first load a different local file (a splash or intro page, or an error page loaded with `loadFile`), that file would be granted the microphone, camera and clipboard. The real index would then be refused, and nothing would flag it.
- **Fix:** record the committed URL only when it names the same file as the computed one apart from how the host is spelled. That means the same decoded path tail (e.g. `…/out/renderer/index.html`, case-folded on win32), or exact `fileKey` equality unless the computed path is UNC or `\?\`. Add a test where the first commit is another file and is not recorded.

**R2-m2 (Minor, carried from m6). The denial log is still not asserted, and CI still cannot see it.** No change was made. The fix is the same as before: collect main's stdout in the e2e, and assert one `[permissions]` line per refusal with no URL in it.

### Verdict

**APPROVE.** Critical 0, Important 0, Minor 2. Both Minors are follow-ups and don't block merge.
