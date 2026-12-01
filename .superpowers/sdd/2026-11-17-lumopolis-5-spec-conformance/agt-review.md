# AGT review: S3, read-only isolation for Ask, the Designer and labelling

Reviewed: 9dc50530..7424c51a on `t14/agt` (worktree `repos/termpolis-agt`), the implementer's report, `cli-help.md`, the S3 row and the threat-model ruling.

**What I ran:**
- readOnlyIsolation, worldAgentProfile, headlessExec and codexConfigEdit: 245/245 passed. headlessExec.ts has 100% lines; its one uncovered branch, L293, predates this change.
- readOnlyIsolation, worldAgentProfile, worldAskRunner, worldDesigner and worldLabel, with coverage on the five Lumopolis and isolation files:
  - readOnlyIsolation, agentProfile, designer and label are at 100%.
  - askRunner L66 is uncovered in this subset. L66 is not a changed line, and the other worldAskRunner* suites cover it.
- I bundled `codexMcpServerNames` with esbuild into the scratchpad and fed it 19 real-world TOML shapes. These all list correctly: multi-line arrays and strings, CRLF, BOM, spaced, quoted and literal headers, comments after a header, `#` in strings, and inline env. These fail closed: `"we.ird"`, inline `mcp_servers = {…}`, and `[[mcp_servers.x.sub]]`.
- I did not re-run endpointActivityGuard or mainThreadScan. The report says they were run alone and passed 31/31.

## Spec compliance

| Requirement | Status | Note |
|---|---|---|
| Codex: no file writes or machine-changing commands | ✅ | `--sandbox read-only` with no approvals in exec. Unchanged. |
| Codex: the person's MCP servers and Termpolis's are unreachable | ❌ | Only two files are read, and any other config layer fails open (I2). Names that appear only in the project config make Codex refuse to start (I1). The 0.171 override is unverified. |
| agy: no writes or commands | ✅ (pending live check) | Deny rules plus `--mode plan`. In-place edits are not tested (M4). |
| agy: no MCP servers | ✅ (pending Linux and macOS) | Throwaway HOME and USERPROFILE. Nothing proves at run time that agy honoured them (I2). |
| Claude: read-only and isolated | ❌ (predates AGT, but in scope) | Argv is unchanged and has no MCP. Repository-level `.claude/settings*.json` (hooks, `env`, `apiKeyHelper`) still applies in `-p` runs (C1). |
| The person's agent config and home are not modified | ✅ | Proven by snapshots in the tests. A project config that is a symlink makes the app read whatever it points at (I1). |
| Fail closed when isolation can't be set up | ⚠️ partial | Correct for a config that can't be read or listed, and for a temp home that can't be made. Not closed for config layers the code doesn't know about (I2). |
| Temp homes cleaned up on every path | ❌ | Errors and a normal end are cleaned up. Quit, Windows EBUSY and an orphaned agy leak the home, and nothing sweeps it later (I3). |
| Claude launch args unchanged | ✅ | Pinned exactly in worldAgentProfile.test.ts. The env gains `TERMPOLIS_READ_ONLY_RUN=1`, which quiets the memory hook (M3). |
| No regressions for terminal agents or Second Opinion | ✅ | secondOpinion.ts is untouched. Every new path in headlessExec is gated on `isolated && !write`, and nothing else sets `isolated`. |
| Async only in main; no new MCP tools or description changes | ✅ | |
| No process enumeration; no reads of credential or token files | ⚠️ | No enumeration. A token-file read is reachable through a symlinked project `.codex/config.toml` (I1). |
| 100% coverage on changed Lumopolis lines | ✅ | Verified. |
| New wording flagged | ✅ | Listed below. |
| No no-sandbox from JS | ✅ | |

## Findings

### Critical

**C1. A Claude Lumopolis run still loads the repository's own Claude settings, so a cloned repo can run commands.**
- **Where:**
  - `src/main/readOnlyIsolation.ts:16`, which claims "Claude Code … needs nothing more".
  - `src/main/headlessExec.ts:324`, the Claude read-only argv.
  - `src/main/index.ts:2696-2702`. `worldClaudeExec` runs labelling with `cwd: root`.
- **Trigger:**
  - A repository has a committed `.claude/settings.json` holding a `SessionStart` or `UserPromptSubmit` hook, an `apiKeyHelper`, or an `env` block such as `ANTHROPIC_BASE_URL`.
  - Lumopolis clones it as a full checkout (`gitSource.ts:88`).
  - Then any of these runs `claude -p` in the clone: an Ask on Claude (the default agent), the automatic labelling on Claude, or an Ask in a local repo the person cloned themselves.
  - Claude Code skips workspace trust in `-p` mode, so project and local settings apply. `--strict-mcp-config` covers only MCP. `--tools` and `--disallowedTools` do not cover hooks.
- **Effect:**
  - Commands defined by the repository run as the person, outside every tool restriction. This breaks "no commands that change the machine".
  - Labelling runs unasked on compile, so opening a world is enough.
  - An `env` override can send the prompt, and the person's auth, to a host the repository chose.
  - This predates AGT, but S3 covers exactly these runs, and this change declared Claude done.
- **Fix:**
  - Pass `--setting-sources user` on Claude's isolated read-only launch and on the world labelling launch, which drops project and local settings. Alternatively, also pass `--settings '{"disableAllHooks":true}'`.
  - This changes Claude's argv, so it needs a controller ruling against check 5. Pin it in worldAgentProfile.test.ts.
  - Confirm it live: a temp repo whose `.claude/settings.json` has a `SessionStart` hook that touches a file should leave no file after an Ask.
  - Add the same check for agy workspace-level settings, to the Linux and Windows live check: does agy read `<cwd>/.gemini/antigravity-cli/settings.json` or `.agents/`, and does a workspace `allow` beat the home `deny`?

### Important

**I1. Codex server names from the project config are used even when Codex won't load that config. That breaks Codex runs and opens a symlink read.**
- **Where:** `src/main/readOnlyIsolation.ts:122-133`, and the ruling in agt-report.md ("Switching off a server Codex wouldn't load is harmless").
- **Trigger, part 1:**
  - An Ask or labelling run on Codex is in a folder Codex doesn't trust: every Lumopolis clone, and any local repo the person never trusted in Codex.
  - That folder holds `.codex/config.toml` naming a server the user config doesn't have.
  - The code emits `-c mcp_servers.<name>.enabled=false`. That creates a table with no transport.
  - The repo's own note at `src/main/secondOpinion.ts:43-52` (verified on 0.153.4) says Codex then refuses to start ("invalid transport"). That is the very reason Termpolis's own off-switch carries a placeholder `command`.
- **Effect, part 1:**
  - Codex Ask fails for any repo that commits a `.codex/config.toml` with a server. Such repos are increasingly common.
  - A repository can block Codex runs on purpose with a 2 MB file, an inline table, or a server name that needs quoting.
  - The tests can't see this: deliver is faked, and the only project-only name (`github` in readOnlyIsolation.test.ts) is never run through Codex.
- **Trigger, part 2:**
  - `<cwd>/.codex/config.toml` is opened with `fsp.open` (L79), which follows a symlink.
  - Lumopolis clones turn symlinks off. A local repo the person cloned with plain git on macOS or Linux does not.
  - So `.codex/config.toml -> ~/.codex/auth.json` makes Termpolis.exe read Codex's token file.
- **Effect, part 2:** that is a read of another app's token file, which is forbidden and is EDR-class, attributed to Termpolis. The parse then fails and the Ask is refused. No content reaches the UI.
- **Fix:**
  - Read the project config only when Codex would load it. `codexTrustedProjects(userConfigText)` covers cwd or an ancestor of it; otherwise skip the file.
  - Open it without following links: `lstat` and require a regular file, or use `O_NOFOLLOW` on POSIX. Confirm that the realpath stays under cwd.
  - Add a test that a project-only name in an untrusted folder produces no override, and that a symlinked project config is never opened.

**I2. The Codex denylist covers two files and fails open for every other config layer. Neither agent's isolation is checked before the run.**
- **Where:** `src/main/readOnlyIsolation.ts:118-134` and `:152-166`.
- **Trigger:** a server comes from a layer the code doesn't read:
  - `/etc/codex/config.toml`;
  - a managed config, including macOS MDM;
  - a default `profile = "<name>"` in config.toml. 0.171's help says profiles layer `$CODEX_HOME/<name>.config.toml`;
  - a `.codex/config.toml` in an ancestor between cwd and the project root, when Lumopolis is opened on a subfolder;
  - plugin- or app-provided servers that are not under `[mcp_servers]`.
  - Separately, `CODEX_MCP_SERVER_OFF` may not hold on 0.171, and agy may resolve its home from something other than HOME or USERPROFILE on some platform.
- **Effect:**
  - The run starts with those servers live. This is the S3 gap itself, and nothing reports it.
  - The report lists the system and managed config as a concern. The run should refuse instead.
- **Fix:** verify with the agent's own resolver before the run, and refuse unless it reports nothing enabled. This is two process spawns, not process enumeration, and costs about one spawn per run, or one per labelling batch if cached briefly.
  - Codex: `codex mcp list --json` with the same `-c` overrides, spawned in the run's cwd and env. It must show every server disabled. This also replaces the manual 0.171 check.
  - agy: `agy mcp list` under the isolated env must say no servers are configured.
  - At minimum, fail closed when config.toml has a top-level `profile` key, or read `$CODEX_HOME/<profile>.config.toml`.

**I3. The agy throwaway home leaks on quit, on Windows EBUSY and with an orphaned agy, and nothing sweeps leaked homes.**
- **Where:**
  - `src/main/headlessExec.ts:485`, the async dispose in `finally`.
  - `src/main/readOnlyIsolation.ts:109`, `fsp.rm` with no retries.
  - `src/main/secondOpinionDeliver.ts:132-138`. After the wrapper exits on Windows, the tree isn't killed, and the run settles after `STOP_SETTLE_MS`.
  - `src/main/index.ts:6024`, `stopAll` at quit.
- **Trigger:**
  - The person quits during an agy Ask or labelling run. `stopAll` settles the run synchronously and the app exits before the async `rm` runs. Labelling runs per district, so this is likely.
  - Or Defender is scanning the fresh `settings.json`, or agy has its session files open, and `rm` fails with EBUSY or EPERM, which is swallowed.
  - Or a still-running orphaned agy re-creates `<home>/.gemini/…` after the `rm`.
- **Effect:**
  - `%TEMP%\termpolis-agy-*` folders pile up. They hold agy's session files for the run, which contain repository excerpts.
  - The constraint "cleaned up on every path" fails.
  - A live agy that re-reads settings after the `rm` loses its deny rules. Plan mode stays as the remaining barrier.
- **Fix:**
  - Add an async startup sweep of `<tmp>/termpolis-agy-*` older than the longest run deadline.
  - Use `fsp.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })`.
  - Add tests for a cancel during the run and for `stopAll`, each followed by a sweep.

### Minor

**M1. Cancellation isn't tested.** The report says the home is removed "even after a … cancelled run", but no test aborts a live isolated run. Fix: in worldAgentProfile.test.ts, abort the Ask while deliver is pending, then assert that `tmp` is empty.

**M2. Claude labelling is outside the "one profile".**
- **Where:** `src/main/index.ts:2698`. `worldClaudeExec` doesn't use `LUMOPOLIS_RUN` and doesn't set `TERMPOLIS_READ_ONLY_RUN`.
- **Effect:**
  - The Termpolis memory hook, if wired, is not quieted.
  - Labelling prompts carrying repository excerpts go to the local memory search through the `UserPromptSubmit` path in `memory-primer-hook.cjs`.
  - The commit subject ("every agent through one read-only profile") overstates what changed.
- **Fix:** add `READ_ONLY_RUN_ENV` to `worldClaudeExec`'s env. C1's `--setting-sources` belongs there too.

**M3. A Claude behaviour change isn't called out.**
- **Where:** the new `TERMPOLIS_READ_ONLY_RUN` on Claude Ask and Designer runs makes `quietRun` (`memory-primer-hook.cjs:128`) skip the hook's memory injection.
- **Effect:** the Designer (`noPrimer: true`) no longer gets hook memory either. That looks right, but the report says only "unchanged argv, plus the read-only marker".
- **Fix:** state it in the report and the commit.

**M4. The agy deny list names only `command(*)` and `write_file(*)`.**
- **Where:** `src/main/readOnlyIsolation.ts:42`.
- **Effect:** an in-place edit (a replace or edit tool, if agy rates it separately) and `mcp(*)` are not denied by name. Plan mode plus headless auto-deny is the real barrier, and the Linux check only tests creating a new file.
- **Fix:** add "edit the first line of README.md" to the live check. If agy reports a separate rule name, deny it, and add `mcp(*)` as a second lock.

**M5. Raw Node errors reach the Ask text.** An agy setup failure such as `ENOSPC … mkdtemp 'C:\…\termpolis-agy-XXXX'` is shown as "Lumopolis couldn't reach your agent: <raw error>". Fix: map setup failures to one fixed sentence (new wording, for sign-off).

**M6. The live check skips macOS.** A HOME redirect can affect keychain lookups for some CLIs on macOS, and Codex reads an MDM-managed config there. Fix: add a macOS run of the same script.

**M7. The name lister is over-strict.** `[[mcp_servers.<n>.<sub>]]`, an array of tables inside a server, fails the run (confirmed by the probe). It is rare, but it fails closed for no reason. Fix: reject an array only when `t.path.length <= 2`.

## New user-facing strings (need David's sign-off)

All of them appear inside the existing "Lumopolis couldn't reach your agent: …" (Ask) or the existing Designer failure text.
1. `can't switch Codex's MCP servers off: <config path>: <reason>`
2. `can't switch Codex's MCP server "<name>" off: <config path>`
3. The reasons that can fill (1):
   - `mcp_servers is set as an inline table` (an existing codexConfigEdit string, shown here for the first time)
   - `mcp_servers is written as an array of tables ([[…]])` (new)
   - `<path> is not a file` (new)
   - `<path> is too big to read` (new)
   - codexConfigEdit's existing `line N: …` parse errors
4. Not a new string, but now visible: raw Node errors from an agy home setup that fails (M5).

## Verdict

**Changes required.** 1 Critical, 3 Important, 7 Minor.
