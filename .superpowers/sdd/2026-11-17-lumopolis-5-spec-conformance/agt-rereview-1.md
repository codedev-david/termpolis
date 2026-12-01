# AGT re-review 1: fix round 1 (7424c51a..3d8b639c, branch t14/agt)

Scope: C1, I1–I3, M1–M5, M7 from agt-review.md, the connectors ruling, the round's deviations and the global constraints. M6 (the macOS live check) belongs to the controller. Out of scope: concern 9 (the Second Opinion / termpolis exec gap) and concern 4 (agy's list shape). This was a read-only review: no edits, commits or stash in either tree. Paths are relative to the worktree C:\Users\DavidEngelhart\repos\termpolis-agt.

## Verdict

**Approve.** 0 Critical, 0 Important, 5 Minor (N1–N5 below). Every finding in scope is fixed. Every deviation fails closed. The Codex pre-flight parser follows the gemini rule exactly and reads stdout only.

## Runs (in the worktree, with PROMPT_COMMAND and TERMPOLIS_LIMIT_CHOOSER unset and Git's cmd folder first on PATH)

- readOnlyIsolation, worldAgentProfile, headlessExec, codexConfigEdit, worldAskRunner*, worldDesigner and worldLabel* with v8 coverage on the 7 changed source files: **10 files, 492 tests passed.**
  - 100% statements, branches, functions and lines on readOnlyIsolation.ts, world/agentProfile.ts, world/label.ts, world/askRunner.ts and world/designer.ts.
  - headlessExec.ts has 100% lines and 99.39% branches. The uncovered branch is L297, which this round did not touch.
  - codexConfigEdit.ts has 91.8% lines. The uncovered lines are 642–694 (secretName and the copy helpers). The diff touches only L436–476 (the M7 rule, URL detection and codexTopLevelString), so every changed line is covered.
- endpointActivityGuard alone: 8/8 passed. mainThreadScan alone: 23/23 passed.

## Findings

| # | Status | Evidence |
|---|---|---|
| C1: a Claude run loads the repo's .claude settings | **Fixed** | `CLAUDE_ISOLATE_ARGS = ['--setting-sources','user']` (readOnlyIsolation.ts:44).<br>Ask and Designer: the flag goes in before the print flag (headlessExec.ts:329 `beforePrint(args, [...noPersist, ...isolateArgs])`; prepareIsolatedLaunch for claude, readOnlyIsolation.ts:377).<br>Labelling: `lumopolisClaudeExec` appends it (world/agentProfile.ts:22), and label.ts:173 uses it.<br>Tests pin the exact argv: worldAgentProfile.test.ts, worldLabel.test.ts:722, and headlessExec.test.ts (the flag comes before `-p`).<br>The report's live check shows that `-p` runs project hooks without the flag, so the flag is load-bearing. User-level hooks are kept, as ruled. |
| I1: names from an untrusted project config; a symlink read | **Fixed** | projectConfigs (readOnlyIsolation.ts:241–260):<br>• walks from cwd up to the topmost trusted ancestor in codexTrustedProjects;<br>• returns [] when none is trusted;<br>• lstats each candidate (entryKindOf :161–169), skips one that is missing and throws on one that is not a regular file;<br>• throws when the realpath is outside the trusted root's realpath;<br>• opens with O_NOFOLLOW (:138).<br>Every off-switch carries a placeholder transport (`CODEX_MCP_SERVER_OFF`, :50–60), so a name Codex doesn't load can't stop Codex from starting.<br>Tests (readOnlyIsolation.test.ts): untrusted means no open (:145); ancestor chain (:154); topmost and case (:167); symlink never opened, spy on fsp.open (:180); folder or outside root (:192); noFollow flag (:203); vanished file skipped (:211). |
| I2: other Codex config layers fail open; nothing checked before the run | **Fixed** | The `profile` layer is read: codexTopLevelString, SAFE_NAME, then `<profile>.config.toml`, adding its servers and trusted projects (:266–289). A bad profile value throws.<br>Pre-flight: checkMcpList (:318–334) runs `codex mcp list --json` with the identical args, cwd and env through deliverWithDeadline with a 10 s deadline (headlessExec.ts ~416–428) and refuses unless codexMcpListAllOff passes (:301–310).<br>agy: `agy mcp list` in the isolated env must print exactly "No MCP servers configured." (:313, :359–376).<br>Layers the parser doesn't read (/etc, MDM, plugins) are now caught by the list. |
| I3: the agy home leaks | **Fixed** | Removal uses `fsp.rm(..., {recursive, force, maxRetries: 5, retryDelay: 200})` (:172).<br>sweepStaleAgyHomes (:401–427) matches only `termpolis-agy-[A-Za-z0-9]{6}` directories, judges them by lstat mtime, never throws, and runs 30 s after ready (index.ts:5250) with `AGY_HOME_STALE_MS` = 60 + 10 min (headlessExec.ts:69).<br>Tests: the sweep removes a stale folder, keeps a fresh one and keeps a non-matching name (readOnlyIsolation.test.ts:429–486). |
| M1: cancellation untested | **Fixed** | worldAgentProfile.test.ts aborts the Ask while deliver is pending, then asserts that the throwaway home is gone. |
| M2: Claude labelling outside the profile | **Fixed** | worldClaudeExec's env ends with `...READ_ONLY_RUN_ENV` (index.ts:2700), and the argv gets the flag through lumopolisClaudeExec. |
| M3: behaviour change not called out | **Fixed** | The report's Fix round 1 section and the commit message state the Designer/memory-hook change. |
| M4: deny list (live check is the controller's) | Code done | Deny list is `command(*)`, `unsandboxed(*)`, `write_file(*)`, `edit_file(*)`, `mcp(*)` (:71–73), pinned by a test. The live edit check is still with the controller. |
| M5: raw errors reach the UI | **Fixed** | `ISOLATION_SETUP_FAILED` is one constant (:79). runHeadless logs `[exec] isolated <agent> run not started: <reason>` and returns only the sentence (headlessExec.ts:429–430). askRunner.ts:188–190 and designer.ts:197 pass the sentence through unchanged. Tests assert the sentence and the log line. |
| M7: over-strict array rule | **Fixed** | `t.array && t.path.length <= 2` (codexConfigEdit.ts:452). Test: `[[mcp_servers.docs.tools]]` names docs, and `[[mcp_servers.docs]]` is still an error. |
| Connectors | **Fixed** | `CODEX_NO_CONNECTORS_ARGS = ['-c','features.apps=false']` (:65) is in every isolated Codex argv (:353) and in the pre-flight. `--disable apps` is not used. It is pinned in the worldAgentProfile argv tests. |

## Deviations: does each one fail closed?

1. **60 s pass cache keyed on a launch hash** (:318–334). Yes.
   - The key is a sha256 of `[agent, cwd, args, env, found.read]`, and `found.read` holds the text of every file read. Any change to the user config, profile config or a trusted project config gives a new key and a new pre-flight.
   - Only a pass is cached: a failure or a throw caches nothing (test :267–291).
   - The key is stronger than the ruling's mtime key, because a same-second edit can't hide behind an unchanged mtime.
   - Residual (N1): a change inside 60 s to a layer that isn't read (system or MDM config, plugins) reuses the pass. The mtime key had the same gap.
2. **Trusted-root walk.** Yes. No trusted ancestor means no project file is read. Codex doesn't load that file either, so no name is missing, and the pre-flight is the backstop. The topmost trusted root bounds the realpath check, and a path outside it throws.
3. **URL-server placeholder** (codexMcpServerNames `url` list, codexConfigEdit.ts:463–464). Yes.
   - A URL server gets `url=http://127.0.0.1:9/termpolis-mcp-disabled` and `enabled=false`.
   - A misclassification (for example `url =` inside a nested inline table) gives at worst a transport conflict. Codex then refuses to start, the pre-flight exits non-zero, and the run is refused with the fixed sentence. Nothing reaches a live server.
4. **Symlinked project config.** Yes. lstat must say regular file, the realpath must be inside the root, and the open uses O_NOFOLLOW. On Windows O_NOFOLLOW is 0, which leaves an lstat-to-open race (N4).
5. **Delayed leftover-home sweep.** It can't delete a live run's home.
   - The threshold is 70 min against a hard 60 min deadline plus 5 s grace. The folder mtime is set when the home is created and the settings file written. agy's own writes land in subfolders.
   - The only home it can take is an orphaned agy's past 70 min. Plan mode and the in-home deny rules still stand, so that is acceptable.
   - Residual (N2): the sweep runs only once per start, 30 s after ready. A home leaked just before a quick restart waits for a later start.

## Pre-flight parser vs the gemini rule

- codexMcpListAllOff (:301–310) requires:
  - exit 0 (`res.code !== 0` throws, :329);
  - `JSON.parse(stdout)` is an array;
  - every element is a non-null, non-array object with `typeof name === 'string'` and `enabled === false`.
- That is exactly the gemini rule: a boolean `enabled` that is false. A bad parse throws inside orFail, which fails closed.
- McpListRun returns only `{stdout, code}` (headlessExec.ts ~416–428). The stderr text is never passed to the parser or used to decide, so the harmless `/tmp` PATH-alias warning can't fail the run.
- On Windows the PowerShell wrapper doesn't merge stderr into stdout (secondOpinion.ts:207–223; deliver keeps the two apart, secondOpinionDeliver.ts:154–158).

## Would the new tests fail without the fix?

Yes for each finding:
- The argv pins fail without `--setting-sources user` or `features.apps=false`.
- The fsp.open spy fails if the symlinked or untrusted config is opened.
- The pre-flight tests feed a non-array, an enabled server, a missing `enabled` and exit 1, and expect a refusal.
- The cache tests change the config text inside the window.
- The cancel test checks the throwaway home after an abort.
- The sweep tests keep fresh and non-matching folders.
- The M5 tests assert the fixed sentence, not the raw error.
- The M7 test fails under the old `t.array` rule.

## Global constraints

- **Async only:** readOnlyIsolation.ts uses fs/promises only. The diff adds no `*Sync` call. The pre-flight reuses deliver, whose Windows prompt temp file (writeFileSync) predates this round.
- **Gates:** endpointActivityGuard and mainThreadScan are green, run alone. The pre-flight is one child process of the agent's own CLI, not enumeration.
- **No new MCP tools and no change to any tool description** in the diff.
- **Coverage:** 100% on the changed lines (see Runs).
- **Raw reason:** it goes to the log only. The UI gets ISOLATION_SETUP_FAILED.

## New findings (all Minor)

- **N1. The cache doesn't see layers it doesn't read.** A change inside 60 s to system, MDM or plugin config reuses a pass. The same applies to a project config that Codex trusts under a path spelling the parser doesn't match (a `\\?\` prefix, say). This is the ruling's own residual, but note it in the report.
- **N2. The sweep runs once per start.** A home leaked right before a quick restart lives until a later start more than 70 min on. Optionally, also sweep after each isolated agy run, or on an interval.
- **N3. The report and the code disagree on agy.** The report says agy also passes on a `{name, enabled:false}` array. The code accepts only the exact "No MCP servers configured." string. The code is stricter and fails closed, but correct the report, and keep the string in step with the concern-4 live capture.
- **N4. A Windows TOCTOU race.** O_NOFOLLOW is 0 on Windows, so a local process could swap the file for a link between lstat and open. A re-check of the opened handle (fstat against the lstat ino/dev) would close it. The threat needs a local attacker, and the pre-flight still checks what Codex itself loads.
- **N5. A UX regression when the CLI is missing.** When Codex or agy isn't installed, the pre-flight fails first. The user sees ISOLATION_SETUP_FAILED ("couldn't set up a safe read-only run") instead of the agent-missing message. It is safe, but misleading. Map a spawn ENOENT or not-found in the pre-flight to the existing missing-agent path.

## Out of scope (noted only)

- Concern 9 (the termpolis exec / Second Opinion gap) and concern 4 (agy's populated list shape) were not reviewed, as instructed.
- Pre-existing: secondOpinionDeliver's Windows prompt temp file uses writeFileSync/unlinkSync on the main process. The pre-flight now also reaches that path, on every isolated Codex run that misses the cache. It was not introduced here.
