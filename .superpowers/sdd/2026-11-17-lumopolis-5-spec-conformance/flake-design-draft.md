# Flake: world-platform test 9, a design draft stuck on "Drafting your design…" (Windows)

Found by OPENHANG during the ×120 Windows soak at 78b411061242d5fb9c490fe257f8e39818c2e52a. This is not OF-3's to fix: the pane had opened (15 ms, no chunk request) before the draft started. It is routed by the lead.

## Where

- Run: 46507561931 (E2E soak, windows-latest, specs `e2e/world-platform.spec.ts --shard=1/1 --`), conclusion success.
- Job: 142179333438, `e2e (1, 20)`; artifact `soak-windows-latest-shard1-copy20`.
- Test: `e2e/world-platform.spec.ts:584` "9. Design something new opens a design world of three planned parts". Attempt 1 failed, the retry passed, and Playwright reported "1 flaky, 1 skipped, 8 passed (2.1m)". The retry re-ran the whole serial describe, which is why tests 1 to 8 have `-retry1` folders.
- 1 occurrence in 120 Windows copies of this soak. None on ubuntu (120 copies).
- Kept locally, since the run's artifacts expire after 7 days: `flake-design-draft-artifacts/` next to this file holds the copy20 artifact folder and the job log `job-142179333438.log`.

## The failure (job log)

```
1) e2e\world-platform.spec.ts:584:3 › Lumopolis on this platform › 9. Design something new opens a design world of three planned parts
   Error: expect(locator).toHaveText(expected) failed
   Locator: getByTestId('world-project')
   Expected: "A small pet shop"
   Timeout: 60000ms
   Error: element(s) not found
     606 |     await start.getByRole('button', { name: 'Design it' }).click()
   > 607 |     await expect(projectName()).toHaveText(DESCRIPTION, { timeout: 60_000 })
   attachment #1: renderer-log.txt
   +1.409s console.log: Sentry: no DSN configured (set VITE_SENTRY_DSN to enable crash reporting) (index-CI8-jWJi.js:8167)
   ----- 9. Design something new opens a design world of three planned parts started -----
   +64.131s console.info: [echo-trace] 60s keys=0 sampled=0 | ahead max=0 over64k=0 | rtt max=0...
```

Attempt 1's open before the draft (from the `[world-open]` line): `"label":"palette, test 9","first":false,"opened":true,"ms":15,"chunk":[],"said":[]`.

## Error-context excerpt (attempt 1, at the 60 s timeout)

```yaml
- dialog "Design something new" [ref=e204]:
  - heading "Design something new" [level=2]
  - paragraph: Lumopolis drafts a planned world from your description. Nothing is written until you choose Build it.
  - textbox "Describe the app you want" [disabled]:
    - text: A small pet shop
  - button "Describe by voice" [disabled]
  - status [ref=e211]: Drafting your design…
  - paragraph [ref=e212]: Drafting your design…
  - button "Cancel"
  - button "Design it" [disabled]
```

The world home is still behind the dialog ("Recent worlds: My Project"), and there is no error text in the dialog.

## Was the request sent, and did anything come back?

- **Sent: yes, as far as the renderer goes.** The dialog shows the drafting state, with its controls disabled. That state is set synchronously in `DesignStart.submit()` (`setDrafting(key)`) before `lumopolisModel().then(() => window.termpolis.worldDesignDraft(...))` runs. No artifact shows whether the `world:design-draft` IPC reached main: attempt 1 has no trace (the config keeps traces on first retry only), and main's log is not collected. `lumopolisModel()` awaits `worldSettingsGet` first, so a hang there would look the same.
- **Reply or error: none in 60 s.** `submit()` settles on either outcome: success opens the design world, and failure or rejection shows the error text (`DRAFT_UNREACHABLE` or the designer's message) and clears the drafting state. Neither happened. The renderer log has no `[lumopolis]` line, no console error and no page error for the whole test (test 10, "no console errors", passed on the retry, and the run's console-error list is the retry's).
- **The timeouts disagree.** The designer's agent run has `DEFAULT_DESIGN_TIMEOUT_MS = 90_000` (src/main/world/designer.ts:73), but the test gives up after 60 s. A draft that runs slow, or hangs, between 60 and 90 s can only show up as this flake, never as an error the test could see. Before that run, `await deps.runEnv(agent, cwd)` (designer.ts:188, the proxy route) has no timeout of its own.
- The draft runs the mock agent (`TERMPOLIS_TEST_AGENTS=1`, `MOCK_CLAUDE_WORLD_ANSWER=1`, shims on PATH, `PSExecutionPolicyPreference=Bypass`) headless on a Windows runner. On the retry the same draft finished within the test's time.

## What would pin it down

1. Collect main's log for world-platform, or have the designer write one `[lumopolis] design draft` line each for request in, `runEnv` done, agent start, agent exit (with ms and the exit code) and reply out, and attach it on failure the way renderer-log.txt is attached.
2. Make the test's wait longer than the designer's own timeout (more than 90 s), so a slow draft fails with the designer's message instead of a bare locator timeout. Or give the test run a shorter `timeoutMs`.
3. Soak test 9 alone on windows-latest (×100) to measure the rate and the time a draft takes.
