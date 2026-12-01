# AGT re-review 2: fix round 2 (22e31f1b on t14/agt, over 3d8b639c)

Scope: N1, N3, N4, N5 from agt-rereview-1.md (N2 was left as directed), plus regressions from the diff. Read-only review of the diff and of the worktree C:\Users\DavidEngelhart\repos\termpolis-agt. Paths below are relative to it.

## Verdict

**APPROVE.** 0 Critical, 0 Important, 3 Minor (R1-R3 below). N1, N3, N4 and N5 are fixed. The isolation still fails closed.

## Runs

- readOnlyIsolation, headlessExec and worldAgentProfile: 3 files, 134 tests passed.
- Scoped v8 coverage:
  - readOnlyIsolation.ts is at 100% on statements, branches, functions and lines.
  - headlessExec.ts is at 100% lines. Branch L303 is the old, untouched `--sandbox` rewrite.
  - askRunner.ts L66 (`memoryUnavailable`) is uncovered only because the run left out the askRunner suites that cover it. That matches the report's own note, and the line is untouched.
- I did not run the full suite, the gates or typecheck.

## Per finding

| # | Status | Evidence |
|---|---|---|
| N5: missing CLI | **Fixed, fails closed** | headlessExec.ts:429-437. The pre-flight `run` throws `MissingCli` only when `res.code !== 0` and stderr matches `isMissingCli`. runHeadless then returns `{ok:false, code:-1}` and starts nothing. askRunner.ts:187 and designer.ts:196 map it to `agentMissingMessage`. Tests cover codex ENOENT, the agy "is not recognized as" wording, and the no-launch check (only the `mcp list` spawn happened, the agy home is removed). |
| N4: link swap | **Fixed** | See the race analysis below. |
| N1: other layers in the cache key | **Fixed, can't skip a check** | `codexLayerPaths` plus `stamp`. See the cache analysis below. |
| N3: report wording | **Fixed** | The report corrects the claim. The code (`agyMcpListEmpty`) accepts only the exact sentence, which is stricter and fails closed. |

## Fail-closed question: can an installed CLI trip the early stop?

Yes, it can be mis-triggered. It can't open a hole.
- The early stop fires on exit != 0 and stderr matching `/ENOENT|is not recognized as/i`. Either of those results in a return before anything is launched: no pre-flight pass, no cache entry, no isolation object and no agent spawn. A false positive therefore only gives the wrong message ("X isn't installed"). It never reaches the launch and never skips the pre-flight, which is what the brief feared.
- The `MissingCli` throw sits inside `run`, before `checkMcpList` can cache anything, and the agy path's catch still disposes the throwaway home (the test confirms it).
- Exit 0 never counts, so a pass can't be faked by stderr text.
- Realistic false positives are in R1.

## Race check (readTextCapped with noFollow)

- Order: lstat with bigint, then open (O_NOFOLLOW where it exists), then fstat on the handle, then the read through that same handle.
- Nothing partial is returned. Every refusal throws before any read: lstat not a regular file, handle not a file, dev or ino changed, too big. A missing file at either the lstat or the open returns null. A read that reaches the cap throws.
- A swap for a link or junction between lstat and open: on Windows the open follows it and the fstat reports the target's dev and ino, so it differs and the call throws. On Linux and macOS O_NOFOLLOW refuses it. A swap after the fstat is harmless because the reads use the already-checked handle.
- BigInt is used on both sides. The size check is `st.size > BigInt(cap)`, and `Number(st.size) + 1` is safe because the cap was checked first.
- A hard link to another file passes. That is outside the symlink threat, and the realpath-in-root check is earlier.
- Residual, already stated in the report: a file system that reports ino 0 reduces the check to the lstat and isFile tests.

## Cache key check

- The key is `[agent, cwd, args, env, read, layers]`. `read` holds the text of every file read, so any change to a config the parser reads misses the cache. `layers` adds `size:mtimeMs` for each layer path, `absent` for ENOENT or ENOTDIR and `unreadable:<code>` for anything else. It never throws.
- Layers are stamped before the user config is read, and also when there is no user config, because the stamp loop runs before the `user === null` return. A stamp can only cause an extra pre-flight, never a skipped one.
- Only a pass is cached, as before. The 60 s TTL and the sweep of expired entries are untouched.
- The key can't make a pass outlive a change it can see, apart from R2.

## Rules

- Async only: the diff adds no `*Sync` call. `fsp.lstat`, `fsp.stat`, `handle.stat` and the rest are promises.
- Coverage: 100% on readOnlyIsolation.ts and on every changed line in headlessExec.ts and askRunner.ts.
- User wording: no new or changed user-facing string. `agentMissingMessage` is reused. The two new errors (`is not a regular file`, `changed while it was opened`) go only to the log, behind the fixed ISOLATION_SETUP_FAILED sentence.
- `isMissingCli` moved to headlessExec.ts, and askRunner re-exports it. designer.ts imports it from askRunner, which still works. No circular import: askRunner already imported headlessExec types.

## Findings (all Minor)

- **R1. The match is wider than "CLI not installed".**
  - Node reports a missing working folder as `spawn codex ENOENT` even when codex is installed, so a project folder that was deleted now says "Codex isn't installed".
  - Stderr from an installed CLI that mentions ENOENT, or a timeout note followed by such a stderr (deliver's `stopped` path), does the same.
  - It is safe, and a normal run already behaves the same, so this is parity. Optionally tighten the test to the spawn error forms (`spawn <bin> ENOENT`, `'<bin>' is not recognized`, `The term '<bin>' is not recognized`), and keep the setup sentence for the rest.
- **R2. A layer stamp is `size:mtimeMs` only.**
  - A same-size edit that keeps its mtime in the 60 s window, or a change deep inside an installed plugin that leaves the `plugins` or `plugins/cache` folder mtime alone, is not seen.
  - The report says so for plugins. It matches the ruling's earlier residual, and every cache miss still runs the pre-flight against the real Codex.
  - The Unix `/etc/codex` and macOS plist paths are unverified: a wrong path costs only a missing key entry.
- **R3. Raw stderr as the result's `error`.** On the early stop, `error` is the CLI's trimmed stderr, which is unbounded. Today only askRunner and the Designer consume it, and both map it to the fixed message. Any new consumer of `runHeadless` with `isolated` must not show `error` as is. A normal run's error path already does the same (headlessExec.ts:489).

## Out of scope (noted only, untouched code)

- Concern 9 (the Second Opinion / termpolis exec gap) and concern 4 (agy's populated list shape), as before.
- secondOpinionDeliver's Windows prompt temp file still uses writeFileSync/unlinkSync on the main process, and the pre-flight reaches it on every cache miss. It predates AGT.
- N2 (the leftover-home sweep runs once per start) is unchanged by design.
