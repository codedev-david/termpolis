# Task 16 re-review (76eb694e..7a94563f)

### Finding Verdicts
- **I1 (gh guard checks one file, spawns another)** — ADDRESSED.
  - worldRuns.ts commandOnPath returns the absolute path or null. It skips relative entries, `.`, drive-relative Windows entries (FIXED_WIN_DIR) and `process.cwd()` (passed from index.ts:2698). Windows accepts only `gh.exe` (`.cmd`/`.bat`/`.com` never probed). assertRunnable requires a regular file plus X_OK.
  - ciRuns passes that path to `exec` (worldRuns.ts lookUp) and also refuses a path inside the repo root. procHost.ts:120 runs execFile with `shell: false`. No `shell: true` in world or procHost.
  - Tests (worldRuns.test.ts): planted gh.exe in repo root with `.`/relative/drive-relative PATH entries is not run; exec called with the absolute GH path (line 48, 83); no exec when gh not found; no gh/git when the setting is off (line 100); repo-folder PATH entry is refused (lines 114-152).
  - Cache: path is cached 10 min, but the repo-containment guard runs on every call, outside the cache. A cached path later deleted makes exec return an error and no CI result; a file swapped at that absolute path outside the repo is the same trust as PATH itself. Cannot break the guards.
- **Minor 1 (further loop)** — ADDRESSED. world-visual.spec.ts now throws when no aim is steady, so the clicks never run at an unaimed distance.
- **Minor 2 (JSDoc)** — ADDRESSED. MotionState sits above LabelRec's doc; the stale comment is removed from createWorldViewer.ts.
- **Minor 3 (last-resort label)** — ADDRESSED. `always` in viewMath.ts placeLabels keeps the previous nudge or [0,0]; threeRenderer marks `e:` candidates while label-every-line is on. The dense 40-label fixture test passes.
- **Minor 4 (tripwire)** — ADDRESSED. Regex now `\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon`.
- **Minor 5 (ghOnPath cost)** — ADDRESSED. ghPath() caches for CI_CACHE_MS and runs after the setting check, before any git.

### New Breakage in the Fix Diff
None. Ran worldRuns, viewMath and worldFacts tests: 95 passed, worldRuns.ts and viewMath.ts at 100% statements, branches, functions and lines.
Residual notes (not breakage):
- `inside()` is lexical (no realpath), so a symlink or junction into the repo is not caught. Minor, and the PATH folder would have to be absolute and outside the repo.
- A repo folder on PATH shadows a real gh, so CI is skipped rather than moving on to the next PATH entry. Safe direction.
- A null result is cached 10 min, so installing gh takes up to 10 min to be seen.
- The index.ts ghOnPath wiring lambda has no direct unit test (the pieces it calls do).

### Out-of-Scope Observations
- Bare `git` with cwd at the repo root is unchanged (the report notes it; libuv searches cwd first on Windows). Predates this task.
- The ring test (Node 22+) still needs the CI confirmation from review 1.

### Verdict
**Fix round:** All findings addressed, no new Critical/Important breakage.
