# FLAKES round 11 brief (lead ruling, 2026-11-30)

Review: Opus delta R10 (flakes-review.md), LAND AFTER FIXES, 0 BLOCKING, 1 IMPORTANT, 3 NIT. Codex follows when david-linux is back.

I confirmed I-1 at 9a93065d. In `judge()` (replyGate.ts:115), `if (stale) return DROP` runs before `failure()`, so a failure whose fetch answers after a newer reply was applied is dropped whole. Its error text (`r.error`) came with the push, not with the fetch, so dropping it loses a failure the pane already heard. The user never sees the banner or Try again. Not acceptable: a heard failure of a run the pane waits on or follows must be said.

The reviewer suggested judging the failure "by when its push arrived". That alone doesn't fix it: the push is when the seq is taken, so a later push still outranks it.

## Must fix
- **F11-1: a stale failure still says its error.** When a `failure` reply is stale and its run is one the pane waits on (`own`) or follows (`banner`):
  - drop its world (`got`), since what the pane shows is newer;
  - say the error: as the banner over a full world, or as the error page when no full world is shown. Same rules as a current failure, with no `put`.
  - Not said: if a reply sent after the failure's push already showed a newer result of that same run, or the pane's own newer run. Argue the exact condition in the cause report before writing it.
- **Invariant:** add one to replyGate.test.ts and the ordering harness: "a heard failure of an own or followed run is said, unless a reply sent after it supersedes that run". The harness must also send the failure fetch FIRST and answer it LAST (today it always sends it last). Red at 9a93065d.
- **The held path:** a held reply that raises the watermark, followed by an earlier failure, is the same case. Pin it.

## NITs
- N-1: fix the types.ts:115 comment. Say in the report whether a quiet run's negative id passing the "main's id only" check matters, and pin it either way.
- N-2: add one line to the report.
- N-3: noted. The new harness order covers the case that slipped through.

## Then
Red first, then mutants on every new branch (0 invalid), changed-line coverage at the final sha (the types-only rule as ruled), static, the 3-OS suite, a ×120 soak of the World suite on 3 OSes, and CI-1. A cause report before the runs, and a report under 300 words.
