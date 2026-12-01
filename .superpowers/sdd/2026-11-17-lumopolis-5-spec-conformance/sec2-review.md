# SEC-2 review: the permission allowlist (t35/sec, e6209a2c)

Reviewer: adversarial review of the code, not the implementer's report.
Scope: `git diff origin/main...HEAD` in `repos/termpolis-sec`. That covers `src/main/permissionPolicy.ts` (new), `src/main/index.ts`, `e2e/permission-policy.spec.ts` (new), `tests/electron/permissionPolicy.test.ts` (new) and `tests/electron/mainIpcTerminal.test.ts`.

## What I ran

- `npx vitest run tests/electron/permissionPolicy.test.ts tests/electron/mainIpcTerminal.test.ts`: 2 files, **205/205 passed**.
- `TERMPOLIS_E2E_PREBUILT=1 npx playwright test e2e/permission-policy.spec.ts`: **could not run**. `out/renderer` does not exist in the worktree, so the window had no page and test 1 timed out. `npx electron-vite build` fails at the renderer step in this worktree, where `postcss.config.js` does not resolve through the symlinked `node_modules`. The installed Electron here is also **30.5.1**, while `package.json` pins **43.7.9**, so a local run would not have proved the shipped runtime anyway.
- The branch is **not pushed** (`git ls-remote` shows no `t35/sec`), so CI has not run the spec either.

## Verified OK

- **Other webContents.** `isAppContents` is `wc === mainWindow?.webContents` (index.ts:845). The app creates exactly one `BrowserWindow` (index.ts:853). `window.open` is always denied (index.ts:900-903) and `will-navigate` is always prevented (index.ts:904-907). There is no `<webview>` (`webviewTag` is not set), no `fromPartition`, no `BrowserView`/`WebContentsView`, no custom protocol and no `setDisplayMediaRequestHandler`. A destroyed window throws inside `decide*`, which is caught and denied (permissionPolicy.ts:179-183, 189-193).
- **Sessions created before the hook.** `app.on('session-created')` is registered at module evaluation in the lock-holder branch (index.ts:4360), before `ready`, when the default session is created. `createWindow` also installs the policy on the window's own session (index.ts:894). Nothing creates a session earlier.
- **Origin spoofing.** `null` origins, `data:`, `about:srcdoc`, other `file:` pages and other http origins all fail `isAppPage`/`isAppOrigin`. The request handler requires `requestingUrl` to be `out/renderer/index.html` itself (ignoring hash and query), so another local file loaded into the window would still be refused, even if the navigation lock were bypassed. The dev server is matched by exact origin.
- **Workers and service workers** get `webContents === null` and are refused.
- **Screen and tab capture by `getUserMedia` alone** sends `mediaTypes: []` and is refused (`media-unknown`). `getDisplayMedia` has no handler and is refused by Electron.
- **Log contents.** The log line has a fixed reason string. The permission name is cut to `[A-Za-z0-9-]` and 48 characters. There is never a URL or origin in it. Dedup is by kind:permission:reason, and the set is capped at 64 keys, so the memory used is bounded (permissionPolicy.ts:158-172).
- **The e2e does not use `--use-fake-ui-for-media-stream`.** Neither `e2eLaunchArgs` (e2e/helpers/launch.ts:52-58) nor main appends it. The spec is not vacuous:
  - test 2 expects the camera refused, and test 4 expects it granted, against the same fake device;
  - test 3 expects geolocation `denied`, where the old handler said `granted`;
  - test 1's Listening badge renders only after `getUserMedia` resolves (useVoiceInput.ts:302-383).
- **Permissions the app needs.** I swept `src/` for the APIs that need a permission. The allowlist covers all of them:
  - `getUserMedia` audio (useVoiceInput, MicTester, World Ask and Design Start through voice) is covered by `media` audio;
  - `enumerateDevices` (MicTester:40) is covered by the `media` audio check;
  - `navigator.clipboard.writeText` and `.write` (AppLogModal:90, FileDiffModal:268, LinkedPairing:34, PairingModal:91, exportTerminal:347/358) are covered by `clipboard-sanitized-write`;
  - Monaco's `readText` is covered by `clipboard-read`;
  - `new Notification` (limitWatch.ts:302) is covered by `notifications`.

  None of these appear in `src/`: fullscreen, pointer lock, keyboard lock, MIDI, idle detection, the File System Access API, window management, `getDisplayMedia`, `queryLocalFonts`, `setSinkId`, wake lock, geolocation, HID/USB/serial/Bluetooth, `chromeMediaSource`. The Electron `Notification` in main (index.ts:5874) needs no permission.

## Findings

### Critical

None.

### Important

**I1. The notifications check may get `webContents === null`, so the usage-limit notice could silently stop.** permissionPolicy.ts:139-148, index.ts:845.

Electron's `setPermissionCheckHandler` documentation says: "All cross origin sub frames making permission checks will pass a null webContents to this handler, while certain other permission checks such as notifications checks will always pass null." `decideCheck` refuses any check whose `webContents` is not the window's, null included.

- **Failure scenario:** on Electron 43, `Notification.permission` (and the permission check Chromium makes inside `new Notification(...)`) reaches the handler with `wc === null`. The handler returns false. `osNotify` (limitWatch.ts:299-308) then creates a notification that is never shown and throws nothing. The background "ran out of usage" notice disappears, and no unit test can see it.
- **Uncertainty:** recent Chromium routes document notifications through `GetPermissionStatusForCurrentDocument` with the frame, so the documentation may be stale. e2e test 3 (`Notification.permission === 'granted'`) is exactly the check that would tell, but it has never run (I2).
- **Fix:** run the spec on Electron 43 first. If test 3 fails, allow only `notifications` for a null-`wc` check whose `requestingOrigin` passes `isAppOrigin`, whose `embeddingOrigin` is absent or the app's, and whose `isMainFrame` is not false. The window holds the only page in the session, and notifications are the lowest-risk permission on the list. Keep every other null-`wc` check refused.

**I2. The only real-runtime proof has never been executed.** e2e/permission-policy.spec.ts (whole file).

The policy depends on details whose shape only Electron 43 decides:

- `mediaType` on `media` checks (`navigator.permissions.query({name:'microphone'})`, with an undefined `mediaType` refused at permissionPolicy.ts:119);
- `isMainFrame` and `requestingUrl` on every request;
- a non-null `webContents` on notification checks (I1);
- `clipboard-write` reaching the handler as `clipboard-sanitized-write`.

The unit tests prove the tables only against hand-written mock details.

- **Failure scenario:** if any of those shapes differs on 43, voice, the microphone tester, the clipboard or the notice regresses on every platform, and the unit suite stays green.
- **Fix:** push the branch and get `permission-policy.spec.ts` green on the Windows, macOS and Linux e2e shards (Electron 43) before merging. Locally, the worktree also needs a working renderer build: `out/renderer` is missing, and `electron-vite build` fails on `postcss.config.js` in the symlinked-`node_modules` worktree.

### Minor

**M1. Legacy screen capture may slip through combined with the microphone.** permissionPolicy.ts:116-126, comment at :118.

Electron builds `mediaTypes` only from `DEVICE_AUDIO_CAPTURE` and `DEVICE_VIDEO_CAPTURE`. A request for `getUserMedia({ audio: true, video: { mandatory: { chromeMediaSource: 'desktop' } } })` therefore most likely arrives as `mediaTypes: ['audio']` and is granted. Electron's media controller then also hands over the desktop video. Without a `chromeMediaSourceId` that is the full screen.

- **Scenario:** script running in the app page captures the screen while asking only for "the microphone".
- **Reach:** only the app's own page qualifies, and that page already holds the preload API (terminal spawn), so the practical privilege gained is about zero. It still contradicts the allowlist and the comment's claim that screen capture is refused.
- **Fix:** add an e2e probe that asserts this call rejects. If it resolves, say so in the policy comment (the request details expose no field to tell it apart), or wrap `getUserMedia` in the preload to reject `chromeMediaSource` constraints.

**M2. The check handler is looser than the request handler.** permissionPolicy.ts:132, :142, :144.

- `isMainFrame !== false` accepts a missing `isMainFrame`.
- The check handler accepts a missing `requestingUrl` and then trusts the origin alone. For a `file:` page that is any `file:` origin.

Electron always sets `isMainFrame`, and sets `requestingUrl` whenever there is a frame, so today this is not exploitable. It does mean a future Electron that drops one of those fields would fail open rather than closed. tests/electron/permissionPolicy.test.ts:209-213 locks in the looser behaviour.

- **Fix:** require `details?.isMainFrame === true` in both handlers, and when `wc` is non-null require `requestingUrl` and `isAppPage(requestingUrl)` in the check. Invert the test at :209-213.

**M3. Web Bluetooth is still open, outside both handlers.** index.ts:848-967 (no `select-bluetooth-device` listener).

Electron's own typings say that if no `select-bluetooth-device` listener is added, or it does not call `preventDefault`, "the first available device will be automatically selected". `navigator.bluetooth.requestDevice` from the window (it needs a user gesture) therefore connects to the first nearby device, and no permission handler is consulted. This was already the case before this change, and it is a "privilege that is still open".

- **Fix:** in `createWindow`, add `webContents.on('select-bluetooth-device', (e, _list, cb) => { e.preventDefault(); cb('') })`.

**M4. An install path with a lone `%` refuses everything.** permissionPolicy.ts:83-90.

`fileKey` runs `decodeURIComponent` on both URLs. `pathToFileURL` (main's side) encodes `%` as `%25`. `loadFile` hands Chromium the raw `%`, and Chromium keeps an invalid escape such as `%b` literally, so `decodeURIComponent` throws and the result is `null`, which means no match.

- **Scenario:** a Windows user named `a%b` (Windows allows `%`) installs per-user. The page loads, but voice, the clipboard and notifications are all refused.
- **Fix:** before decoding, normalise a `%` that is not followed by two hex digits to `%25`. Alternatively, compare against the URL Chromium itself reports for the window's first committed main-frame load.

**M5. The e2e leaves the bypass paths unproven in real Chromium.** e2e/permission-policy.spec.ts:107-160.

Missing coverage:

- **Subframes:** the most important bypass, a frame inside the window, is only unit-tested against mocks. Add a test that injects an `<iframe srcdoc>` (and an iframe of `index.html#x`, whose `requestingUrl` matches the app page) and asserts that `getUserMedia({audio:true})` rejects with `NotAllowedError` there and `permissions.query('clipboard-read')` returns `denied`. This is what would prove `isMainFrame` really arrives on 43.
- **Device labels:** nothing covers `enumerateDevices` labels (MicTester's list).
- **Clipboard:** nothing covers a real `navigator.clipboard.readText` or `writeText`.
- **Monaco Paste:** the old `() => true` check also granted `deprecated-sync-clipboard-read` (`execCommand('paste')`), which is now refused. Monaco's Paste falls back to `navigator.clipboard.readText`, so it should still work, but that fallback is now the only path and nothing tests it.
- **Log:** no test asserts the denial log line.

**M6. The test hook is gated by a runtime env var.** index.ts:4268-4271.

`__termpolisGestureCamera` is set whenever `NODE_ENV === 'test'` at runtime, packaged builds included. It lives on the main process's `globalThis` only, so neither the renderer nor the preload can reach it. Reaching it takes code already running in main or an attached inspector, which is full control anyway. This is the same pattern as the existing `agentActivity:__test_publish` gate. Acceptable as it is.

- **Optional hardening:** `NODE_ENV === 'test' && !app.isPackaged`.

**M7. The log goes silent once its cap is reached.** permissionPolicy.ts:158-172.

The cap is bounded and correct. DevTools and other foreign checks can use up slots, though, and once 64 keys exist a later real regression (a voice denial, for example) is not logged at all.

- **Fix:** log one final line when the cap is reached ("[permissions] further denials not logged").

### Notes for later work (not defects here)

- **Turning the camera off:** `setGestureCamera(false)` gates only new requests. A camera track that is already open stays live. WP-GESTURE must stop its own tracks when it turns the flag off.
- **Who sets the flag:** when WP-GESTURE adds an IPC to set the flag, the renderer controls the camera. Keep the off-by-default rule, and tie it to a user action.

## Verdict

**NEEDS FIXES**

Critical 0, Important 2, Minor 7.

The policy logic is sound: other webContents, frames, origins and sessions are refused, nothing the app uses is missing, and the log is clean and bounded. It cannot merge yet:

- the only real-runtime proof (the e2e) has never run on Electron 43;
- a documented Electron behaviour (null `webContents` on notification checks) would silently break the usage-limit notice.

If the spec has in fact run green on Electron 43 on all three OS shards (I found no CI run for `t35/sec`, but one may exist on another ref), I1 and I2 are both cleared, because test 2 and test 3 are the decisive checks. The verdict then becomes **APPROVE** with the 7 Minor findings as follow-ups.

To clear it:

1. get the spec green on all three OS shards, adding the null-`wc` notifications allowance if test 3 fails;
2. ideally, fold in M2, M3 and the subframe e2e from M5.
