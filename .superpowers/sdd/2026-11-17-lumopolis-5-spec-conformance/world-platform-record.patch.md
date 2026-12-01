# Integration holder: world-platform local recording + bounded startup close (from Codex on david-linux, job adc555879c70)

Apply to e2e/world-platform.spec.ts and e2e/helpers/world.ts. Controller amendment: use
`app.close().then(() => true, () => false)` so a close that rejects AFTER the deadline won it is not an
unhandled rejection, and a rejected close also kills.

- world-platform.spec.ts: RECORD = process.env.TERMPOLIS_E2E_RECORD_VIDEO === '1' || (Boolean(process.env.CI) && process.platform !== 'win32'); comment "Record on macOS and Linux CI, where Playwright's ffmpeg is installed. Set TERMPOLIS_E2E_RECORD_VIDEO=1 to opt in anywhere Playwright's ffmpeg is available."; header "a video" -> "an optional video".
- helpers/world.ts launchWorldApp catch: race app.close() against a 10 s deadline (clearTimeout in finally); if not closed, app.process().kill(); swallow close/kill errors; rethrow the original error.
- Only recordVideo site in e2e/ is helpers/world.ts (videoDir callers: world-platform, world-export which is PROOF=1 gated). No test asserts the video exists. CI unchanged: CI mac/linux still record, Windows CI still doesn't.
