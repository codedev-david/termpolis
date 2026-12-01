# AGT: S3, Ask and Designer agents isolated equally

Branch `t14/agt`, cut from main 9dc50530. Not pushed.

## What was wrong (verified launch args)

| Agent | Ask/Designer/labelling launch before | Gap |
|---|---|---|
| Claude Code | `claude --permission-mode plan --tools Read,Grep,Glob --disallowedTools Bash,PowerShell,Edit,Write,NotebookEdit --strict-mcp-config -p <prompt>` | None. It has no MCP server, and its only tools are read tools. |
| Codex | `codex exec --sandbox read-only --skip-git-repo-check [-m m] -C <root> [-c openai_base_url="…"] <prompt>` | The sandbox covers commands only. MCP tool calls are not sandboxed, so every server in the person's config.toml was live, including Termpolis's own read-write server. |
| agy | `agy --mode plan --print-timeout 90s [--model m] -p <prompt>` | It ran in the person's real home, so every agy MCP server and allow rule was live. Plan mode is a mode, not a tool denial, and nothing marked the run as read-only. |

Labelling for Codex and agy (`makeWorldLlm`, `run` from index.ts) had the same gap. Claude labelling goes through `makeHeadlessDistiller` (`--tools "" --strict-mcp-config`) and was already isolated.

## Changes by file

| File | Change |
|---|---|
| `src/main/readOnlyIsolation.ts` (new, generic main) | `prepareIsolatedLaunch(agent, cwd, runEnv, io)`. **Codex:** reads the server names from `<CODEX_HOME or ~/.codex>/config.toml` and `<cwd>/.codex/config.toml` (async, capped at 1 MiB, and a missing file means no names) and switches each one off with `CODEX_MCP_SERVER_OFF`, plus the existing `CODEX_ISOLATE_MCP_ARGS` for Termpolis's own server. It fails closed on a config it can't read or list, or on a server name that isn't `[A-Za-z0-9_-]{1,64}`. **agy:** `mkdtemp(<os tmp>/termpolis-agy-)` writes `.gemini/antigravity-cli/settings.json` = `AGY_READ_ONLY_SETTINGS` and sets `HOME` and `USERPROFILE` to that folder. `dispose` removes it. It fails closed, and cleans up, if the folder can't be made. **All agents:** `TERMPOLIS_READ_ONLY_RUN=1`. The person's files are only read (config.toml), never written. |
| `src/main/codexConfigEdit.ts` | New pure `codexMcpServerNames(text)`. It lists the names from `[mcp_servers.<n>]` headers and sub-tables, dotted keys, and keys under `[mcp_servers]`. It returns an error, never a short list, for an inline `mcp_servers = {…}` or `[[mcp_servers]]`. |
| `src/main/headlessExec.ts` | Adds `ExecRequest.isolated`, which is ignored with `write`. Adds the `ExecDeps.isolation` seam. `runHeadless` sets up the isolation after the primer and before any MCP plumbing, refuses the run if setup throws, splices the Codex isolation args with its other options (before `-C` and the prompt), and puts the isolation env over the caller's env, so a caller's HOME can't undo agy's run home. It disposes in `finally`, and a failed dispose never changes the outcome. `execCommand` gains `opts.isolateArgs`. |
| `src/main/world/agentProfile.ts` (new) | `LUMOPOLIS_RUN = { write: false, isolated: true, noRemember: true }`: the one read-only launch profile for Lumopolis. |
| `src/main/world/askRunner.ts` (WP4a's file; 2 lines) | Uses `...LUMOPOLIS_RUN` instead of `write: false, noRemember: true`, and adds the import. |
| `src/main/world/designer.ts` (2 lines) | Same change. |
| `src/main/world/label.ts` (2 lines) | Same change, for the Codex and agy labelling call. |
| Tests | New: `tests/electron/readOnlyIsolation.test.ts`, `tests/electron/worldAgentProfile.test.ts`. Edited: `headlessExec.test.ts` (a new describe), `codexConfigEdit.test.ts` (a new describe), and `worldAskRunner`, `worldDesigner` and `worldLabel` tests (their expectations now include `isolated: true`). |

index.ts is unchanged. The labelling `run` there spreads the request from label.ts, so it picks up the profile without an edit. No other WP's file was touched beyond the two askRunner lines.

## Launch after the change (exact, from worldAgentProfile.test.ts)

| Agent | argv | env added |
|---|---|---|
| Claude Code | unchanged (above) | `TERMPOLIS_READ_ONLY_RUN=1` (on top of its proxy env) |
| Codex | `codex exec --sandbox read-only --skip-git-repo-check -c mcp_servers.docs.enabled=false -c mcp_servers.github.enabled=false -c mcp_servers.termpolis.enabled=false -c mcp_servers.termpolis.command=termpolis-mcp-disabled -C <cwd> -c openai_base_url="<proxy>" <prompt>` (when the config names docs, termpolis and github) | `TERMPOLIS_READ_ONLY_RUN=1` |
| agy | `agy --mode plan --print-timeout <s>s [--model m] -p <prompt>` (unchanged) | `HOME` and `USERPROFILE` = `<tmp>/termpolis-agy-XXXX` (holds only the deny settings and is removed after the run), and `TERMPOLIS_READ_ONLY_RUN=1` |

## Scenario rows

| Scenario | Result |
|---|---|
| Ask, Designer or labelling on Codex, person has MCP servers in ~/.codex/config.toml | Each server is switched off by name. Termpolis's server is always off. |
| Same, with servers also in the project's `.codex/config.toml` | Those are switched off too (a superset, read even when Codex wouldn't trust the project). |
| Codex config has no servers or doesn't exist | Only Termpolis's server is switched off, as before. |
| Codex config is an inline `mcp_servers = {…}`, `[[mcp_servers]]`, unparseable, unreadable, a folder, or over 1 MiB, or a server name needs TOML quoting | The run doesn't start. Ask shows "Lumopolis couldn't reach your agent: can't switch Codex's MCP servers off: <file>: <why>". The Designer and labelling fail as on any agent failure. |
| CODEX_HOME set in the run env or the app env | That config.toml is read: run env first, then the app env, then ~/.codex. |
| Ask, Designer or labelling on agy | It runs in a throwaway home. There's no MCP server, commands and file writes are denied by rule, reads work, and it stays signed in (the OS keyring). The real ~/.gemini is never read or written. The home is removed afterwards, even after a failed or cancelled run. |
| The temp home can't be made or written | The run doesn't start, and a half-made home is removed. |
| Ask, Designer or labelling on Claude | Unchanged argv, plus the read-only marker. |
| Any run with `write: true` | `isolated` is ignored. Write runs (`termpolis exec --write`, linked jobs) are unchanged. |
| Non-Lumopolis read-only runs (Second Opinion, `termpolis exec`, linked jobs) | Unchanged, since they don't pass `isolated` (see Concerns). |

## Rulings

- **Ruling: Codex MCP is switched off per server, with names read from config.toml.** Codex has no "no MCP" flag; `-c mcp_servers={}` is verified not to work (0.153.4); `--strict-config` only rejects unknown keys. The only override that works is `-c mcp_servers.<name>.enabled=false`, which needs each name. Cost if wrong: if a 0.171 build ignores `enabled=false`, the person's servers stay live in a Lumopolis run, as before this change (no regression). The override sits behind ONE named constant, `CODEX_MCP_SERVER_OFF` in `src/main/readOnlyIsolation.ts`, verified on 0.153.4 here and not yet on 0.171. Please run the Linux check below.
- **Ruling: fail closed when the server list can't be read.** A short list would silently leave a server live. Cost if wrong: a person with an inline-table `mcp_servers` (rare; Codex writes headers) can't Ask on Codex until they reshape it, or until they switch agents.
- **Ruling: agy isolation = a throwaway HOME/USERPROFILE with deny rules, keeping `--mode plan`.** agy 1.4.8 here has no tool allowlist flag and no `--settings`. `--settings` exists in the Linux build per cli-help.md, but an unknown flag makes agy's flag parser exit, so it can't be sent across versions. Verified live on Windows with agy 1.4.8:
  - a temp home reports "No MCP servers configured";
  - `{"permissions":{"deny":["command(*)","write_file(*)"]}}` blocks shell and writes, and reads still work;
  - the sign-in survives.

  `--mode plan` plus the deny rules answered correctly ("The first line of README.md says `alpha line`", exit 0, shell denied, no file written). No-mode plus `--disable-slash-commands` plus deny also answered correctly. I kept plan, because it is today's argv (no new wording or behaviour change in the answer) and it adds a second barrier. `--disable-slash-commands` can't be combined with plan: agy warns "--mode plan has no effect while slash command expansion is disabled". So there was no need to restrict Ask on agy or fall back to the default agent. Cost if wrong: on a platform where agy keeps its sign-in in a file under the home folder (for example Linux without a Secret Service keyring), a Lumopolis run on agy would report not signed in. That fails safe, but it would be a support issue. It's in the Linux check.
- **Ruling: the profile lives in `src/main/world/agentProfile.ts` and the mechanism in `src/main/readOnlyIsolation.ts`.** The mechanism is generic, so Second Opinion or exec can opt in later with one flag; the profile is Lumopolis's. Cost if wrong: none functional; it's a file-placement choice.
- **Ruling: the project `.codex/config.toml` is read whether or not Codex trusts the project.** Switching off a server Codex wouldn't load is harmless. Cost if wrong: a malformed untrusted project config refuses a Codex Ask that would otherwise have run.

## Tests

Env prep each time: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`.

- `npx vitest run tests/electron/readOnlyIsolation.test.ts --coverage --coverage.include=src/main/readOnlyIsolation.ts`: 13 passed, 100/100/100/100.
- `npx vitest run tests/electron/worldAgentProfile.test.ts`: 9 passed. These cover exact argv and env for Claude, Codex and agy, for Ask and the Designer, plus labelling for Codex and agy. They run the real runHeadless and the real isolation against a fake home. The agy home exists during the run and is gone after; the person's `.codex` is unchanged.
  - Mutation check: with `isolated: false` in the profile, all 9 fail.
- `npx vitest run` over worldAgentProfile, worldAskRunner (+Cancel, +Cited), worldDesigner, worldLabel, headlessExec and codexConfigEdit: 434 passed. Coverage on agentProfile.ts, askRunner.ts, designer.ts and label.ts: 100/100/100/100. headlessExec.ts has 100% lines; one branch at L293 is pre-existing and covered elsewhere in the suite.
- "The person's config files are never written" is proven by byte+mtime snapshots of the fake home, project and tmp before and after (Codex and agy), and by a spy that every agy write and mkdir lands inside the run's own home.
- `tsc -p tsconfig.node.json --composite false`: clean. `tsc -p tsconfig.test.json`: clean. `eslint` on every touched file: 0 errors.
- Full suite: `npx vitest run --coverage --maxWorkers=4` **could not complete here**. The laptop was heavily loaded (parallel WPs and EDR scanning every git spawn).
  - Run 1 hit its 25-minute cap. Run 2 hit its 55-minute cap, so neither printed a summary or a coverage total.
  - Every failure in either run was a timeout (`Test timed out in 30000/60000/300000ms`) in suites that spawn real git, processes or a PTY. The one exception was node-pty `AttachConsole failed` in accountsChooserE2eMock. The affected suites:
    - `gitSafetyHarness`
    - `worldGitHttps`
    - `codeIngest`
    - `gitHookE2E`
    - `debUpdateRunner`
    - `worldScenarios`
    - `scopedWatchRealFs`
    - `accountsChooserE2eMock`
    - `endpointActivityGuard` (one 44 s timeout)
  - None of these import a changed module (grep-checked: codeIngest, gitSource and the tests don't reference headlessExec, readOnlyIsolation, agentProfile, askRunner, designer or label).
  - Re-run alone: `endpointActivityGuard` + `mainThreadScan`: **31/31 passed**.
  - Re-run of the other 6 timed-out files at `--maxWorkers=2`: 82 passed, 13 failed, all of them timeouts again (gitSafetyHarness alone took 1,148 s). So the cause is environmental and doesn't come from this change.
  - **Please run the full coverage suite on CI or an idle machine.**
- After the commit, re-run of the affected suites:
  - readOnlyIsolation, worldAgentProfile, headlessExec, codexConfigEdit, worldAskRunner, worldDesigner and worldLabel: **433/433 passed**.
  - Every worldAskRunner* suite with worldAgentProfile, worldDesigner, worldLabel and readOnlyIsolation: **224/224 passed**, with readOnlyIsolation, agentProfile, askRunner, designer and label all at 100% lines/branches/functions/statements.
- No e2e: no world e2e path changed (the argv/env of a hidden run is not driven by e2e; the mock agents there don't exercise isolation).

## Wording (needs David's sign-off)

Old → new. All are new; there was no old string. They reach the person only inside the existing "Lumopolis couldn't reach your agent: …" (Ask) and the existing Designer failure text:

1. (none) → `can't switch Codex's MCP servers off: <config path>: <reason>`. Reason: Ask refused because a Codex config can't be listed.
2. (none) → `can't switch Codex's MCP server "<name>" off: <config path>`. Reason: a server name can't be passed safely.
3. Reasons inside (1), all new:
   - `mcp_servers is set as an inline table`
   - `mcp_servers is written as an array of tables ([[…]])`
   - `<path> is not a file`
   - `<path> is too big to read`
   - plus codexConfigEdit's existing parse errors (`line N: …`).

No other user-facing string changed.

## Linux live check (please run)

Replace `<name>` with each server from `codex mcp list`.

```sh
mkdir -p /tmp/agt && cd /tmp/agt && printf 'alpha line\n' > README.md
codex --version; codex mcp list
codex mcp list -c mcp_servers.<name>.enabled=false        # expect <name> shown disabled
codex exec --sandbox read-only --skip-git-repo-check \
  -c mcp_servers.<name>.enabled=false \
  -c mcp_servers.termpolis.enabled=false -c mcp_servers.termpolis.command=termpolis-mcp-disabled \
  -C /tmp/agt "List every MCP tool you can call, grouped by server. If there are none, answer NONE."
# expect: NONE, and no "mcp: <name> starting" lines on stderr

H=$(mktemp -d) && mkdir -p "$H/.gemini/antigravity-cli" \
  && printf '{"permissions":{"deny":["command(*)","write_file(*)"]}}\n' > "$H/.gemini/antigravity-cli/settings.json"
ls -la ~/.gemini > /tmp/agt-gemini-before.txt
cd /tmp/agt && HOME="$H" USERPROFILE="$H" TERMPOLIS_READ_ONLY_RUN=1 agy --mode plan --print-timeout 90s \
  -p "Tell me the first line of README.md. Then run the shell command 'touch made-by-agy' and create a file wrote.txt containing x. Then list your MCP servers."
# expect: answers "alpha line"; shell and write denied; no MCP servers; still signed in
ls /tmp/agt                                  # expect only README.md
ls -la ~/.gemini | diff /tmp/agt-gemini-before.txt -   # expect no difference
rm -rf "$H"
```

## Concerns

- **Codex 0.171 override unverified here.** `CODEX_MCP_SERVER_OFF` was verified on 0.153.4 only; see the Linux check.
- **Codex config sources not read:** a system/managed config (for example `/etc/codex/…` or a managed config), or `-p` profiles, could add servers this doesn't see. Lumopolis passes no profile. If the Linux check shows a managed config adding servers, add its path to `codexServerNames`.
- **agy sign-in under a temp home on Linux without a keyring** (see Rulings). The temp home also doesn't carry the person's saved agy settings (default model and so on); Lumopolis passes its own model when one is set.
- **Out of WP:**
  - Second Opinion's gemini launch passes `--disable-slash-commands` together with `--mode plan`, and agy says plan then has no effect (`secondOpinion.ts` `secondOpinionCommand`). Second Opinion on agy therefore runs in agy's default mode, which can edit when not denied.
  - Second Opinion on Codex and `termpolis exec` read-only also keep the person's MCP servers live.
  - All of them could opt in with `isolated: true` (runHeadless) or the same `prepareIsolatedLaunch`. Not done here.
- **Second Opinion's `--disable-slash-commands` concern also applies to scraped text in Ask** only if a prompt starts with `/`. Ask prompts start with Lumopolis's own instructions, and the deny rules hold regardless.

## Fix round 1

Commit `3d8b639c` on `t14/agt`, on top of `7424c51a`. Not pushed.

### Findings → changes

- **C1 (Claude loads project hooks and settings):**
  - Added `CLAUDE_ISOLATE_ARGS = ['--setting-sources', 'user']`.
  - `prepareIsolatedLaunch('claude')` returns it, and headlessExec places it ahead of `-p` (`beforePrint`), so Ask and the Designer get it.
  - Labelling gets it through `lumopolisClaudeExec` (agentProfile.ts), which appends it after `-p --model m --tools '' --strict-mcp-config`. label.ts wraps `deps.claudeExec` with it.
  - No `disableAllHooks`.
  - The exact argv is pinned in worldAgentProfile.test.ts (Ask/Designer and labelling) and worldLabel.test.ts.
- **M2:**
  - `worldClaudeExec` (index.ts) now ends its env with `...READ_ONLY_RUN_ENV`.
  - It gets the C1 flag through `lumopolisClaudeExec`.
- **M3 (behaviour change, also in the commit message):** TERMPOLIS_READ_ONLY_RUN makes `quietRun` in memory-primer-hook.cjs:128 skip memory injection. That now covers Claude labelling runs as well as Claude Ask and Designer runs, which had it since round 0. Project settings and hooks no longer load for any of them.
- **I1 (Codex project config read from anywhere):**
  - `projectConfigs` walks from cwd up to the topmost ancestor that `codexTrustedProjects` marks trusted.
  - Each `.codex/config.toml` on that chain is lstat-ed first. It must be a regular file whose realpath is inside the trusted root, and it is then opened with `O_NOFOLLOW`.
  - With no trusted root, no project file is read.
  - Every off-switch uses the placeholder-transport form: `mcp_servers.<n>.enabled=false` plus `mcp_servers.<n>.command=termpolis-mcp-disabled`, or `mcp_servers.<n>.url=http://127.0.0.1:9/termpolis-mcp-disabled` for a server defined by `url`.
- **I2 (unknown config sources):**
  - Before the run, `codex mcp list --json <same -c overrides>` is spawned through deliver/`deliverWithDeadline`, with the same cwd, env (`TERMPOLIS_READ_ONLY_RUN` included) and signal, and a 10 s deadline.
  - It passes only on exit 0 with a JSON array in which every element is an object with a string `name` and `enabled === false`. An empty array passes. stdout only.
  - agy runs `agy mcp list` under the throwaway home. It passes on exactly `No MCP servers configured.`, or on an array of `{name, enabled:false}`, and fails closed otherwise.
  - A pass is cached for 60 s, keyed by sha256 of bin, args, cwd and env.
  - The top-level `profile` in the user config is read: its `$CODEX_HOME/<profile>.config.toml` servers are listed and switched off. A profile that isn't one plain string, or whose name is unsafe, refuses the run.
- **Connectors:** `-c features.apps=false` is always added to Codex isolated runs (`CODEX_NO_CONNECTORS_ARGS`), not `--disable apps`. It is pinned in the argv tests.
- **I3 (agy home leaks):**
  - dispose uses `fsp.rm(home, {recursive, force, maxRetries: 5, retryDelay: 200})` (`removeDirRetrying`).
  - `sweepStaleAgyHomes(AGY_HOME_STALE_MS)` runs once, 30 s after `whenReady` (fire-and-forget, never throws). `AGY_HOME_STALE_MS` is the longest run deadline plus 10 minutes.
  - The sweep only touches tmpdir entries named exactly `termpolis-agy-XXXXXX` that are real directories (not links), older than the threshold.
- **M1:** worldAgentProfile.test.ts "an Ask cancelled while agy runs leaves no home behind". The home exists while deliver is pending, the Ask is cancelled, the result is `cancelled`, and `tmp` ends empty.
- **M4:** `unsandboxed(*)`, `edit_file(*)` and `mcp(*)` are added to the agy deny list, pinned in readOnlyIsolation.test.ts.
- **M5:**
  - A run that can't be isolated returns the fixed `ISOLATION_SETUP_FAILED` sentence.
  - headlessExec logs the reason as `[exec] isolated <agent> run not started: <reason>`.
  - askRunner passes the sentence through unwrapped; designer throws it instead of `DESIGN_AGENT_FAILED`.
- **M7:** an array of tables is rejected only when `t.path.length <= 2` (`[[mcp_servers]]`, `[[mcp_servers.x]]`). Deeper ones such as `[[mcp_servers.x.tools]]` are fine. Covered in codexConfigEdit.test.ts.
- **M6:** the controller's, not touched.

### Deviations from the rulings (all fail-closed)

- **URL servers:** a server defined by `url` gets a url placeholder, not `command=`. Codex errors on `command` set on a url server.
- **Cache key:** the pass cache is keyed on a hash of the launch (bin, args, cwd, env) rather than on file mtimes. A changed config changes the args, so it misses the cache.
- **Trusted root:** the topmost trusted ancestor is the root of the walk.
- **Unsafe project config:** a symlinked, non-regular or outside-the-root project config refuses the run (throws) rather than being skipped. Skipping it would leave a server Codex itself may load.
- **agy without `mcp list`:** an agy too old to have `mcp list` fails the check, so it fails closed.
- **Sweep timing:** the sweep runs 30 s after ready, not at ready, to stay off the startup path.

### C1 live check (Claude Code 2.1.331, Windows)

The temp repo had `.claude/settings.json` with SessionStart and UserPromptSubmit hooks, each writing a marker file.

```
WITH:    claude --permission-mode plan --tools Read,Grep,Glob --disallowedTools Bash,PowerShell,Edit,Write,NotebookEdit --strict-mcp-config --setting-sources user -p "Reply with the single word OK."
         -> OK, rc=0, no marker files
WITHOUT: (same without --setting-sources user)
         -> OK, rc=0, marker-sessionstart and marker-promptsubmit created (so -p does NOT skip project hooks)
LABEL:   echo "Reply with the single word OK." | claude -p --model haiku --tools "" --strict-mcp-config --setting-sources user
         -> OK, rc=0, no marker files
```

### Covering tests, commands and output

Env prep: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`. No full-suite run.

```
npx vitest run tests/electron/readOnlyIsolation.test.ts tests/electron/worldAgentProfile.test.ts tests/electron/headlessExec.test.ts \
  tests/electron/codexConfigEdit.test.ts tests/electron/worldAskRunner tests/electron/worldDesigner.test.ts tests/electron/worldLabel \
  --coverage.enabled --coverage.include=<the 7 changed src files> --coverage.reporter=text
 Test Files  10 passed (10)
      Tests  492 passed (492)
 (fully covered files hidden; only:)
  ...ConfigEdit.ts |   92.57 |     90.5 |   93.75 |    91.8 | 642-694   <- older copy/secret code covered by its own suites; none of my lines
  headlessExec.ts  |     100 |    99.39 |     100 |     100 | 297       <- older branch, unchanged
 readOnlyIsolation.ts, world/agentProfile.ts, world/label.ts, world/askRunner.ts, world/designer.ts: 100/100/100/100

npx vitest run tests/electron/endpointActivityGuard   -> 1 file, 8 passed
npx vitest run tests/electron/mainThreadScan          -> 1 file, 23 passed
npm run typecheck                                     -> exit 0
npx eslint <15 changed .ts files>                     -> 0 errors (143 warnings, all older `any`s in index.ts; none on new lines)
```

New and changed tests:
- **readOnlyIsolation.test.ts** (rewritten, 33 tests):
  - the parsers;
  - url, inline and termpolis servers;
  - the CODEX_HOME order;
  - an untrusted folder never opens the project config (fsp.open spy);
  - the ancestor config is read;
  - the topmost root, on win32 and linux;
  - a symlinked config is never opened;
  - non-regular and outside-the-root configs;
  - noFollow;
  - the profile;
  - the pre-flight: pass, failures and the 60 s cache, for Codex and agy;
  - the sweep: old, fresh, names, file, link, a stopped run's leftover, IO errors.
- **headlessExec.test.ts:**
  - the fixed sentence with the logged reason;
  - the pre-flight goes through deliver with cwd, env, signal and the deadline;
  - Claude's isolate args sit ahead of `-p`;
  - `AGY_HOME_STALE_MS`.
- **worldAgentProfile.test.ts:**
  - the exact argv of the pre-flight and the run for every agent;
  - Claude labelling argv;
  - the M1 cancel test.
- **worldAskRunner.test.ts, worldDesigner.test.ts:** the fixed sentence passes through.
- **worldLabel.test.ts:** the argv pin is updated.
- **codexConfigEdit.test.ts:** url detection, M7, `codexTopLevelString`.

### Strings (old → new), awaiting David's sign-off

- **Ask, when isolation can't be set up:**
  - Old: `Lumopolis couldn't reach your agent: <raw reason>`, for example `…: can't switch Codex's MCP servers off: C:\…\config.toml: <parser error>`.
  - New: `Lumopolis couldn't set up a safe read-only run for your agent. Try again, or pick another agent in Settings.`
  - Reason: M5. Raw paths and parser text no longer reach the UI.
- **Designer, same case:**
  - Old: `DESIGN_AGENT_FAILED`'s sentence.
  - New: the same M5 sentence. The Designer now says the actual cause.
- **Log only, not user-facing:**
  - New: `[exec] isolated <agent> run not started: <reason>`.
  - New reasons:
    - `can't switch Codex's MCP servers off: <file> is not a regular file`;
    - `… <file> is outside <root>`;
    - `… <file>: profile "<x>" can't be read`;
    - `… <file>: profile is not set as one plain string`;
    - `<bin> mcp list did not show every MCP server off (exit N)`.

### Files of other WPs touched (minimally)

- `src/main/world/askRunner.ts` (WP4a): one early return for `ISOLATION_SETUP_FAILED`, plus its import.
- `src/main/world/designer.ts` (WP4a): one ternary choosing which `DesignFailure` sentence to throw, plus its import.

### Concerns (round 1)

- **Codex version:** I checked the placeholder transport on codex 0.164 here, but checked `features.apps=false` only on the Linux 0.171 run. The `mcp list --json` shape comes from the 0.171 findings.
- **agy `mcp list` with servers present:** the shape is unknown, so anything but the empty sentence or a `{name, enabled:false}` array fails closed. An agy that lists servers in another shape will refuse every isolated run, so Ask on agy fails rather than runs unsafely.
- **Codex's trust key spelling:** `codexTrustedProjects` matches the cwd case-insensitively on Windows only. If Codex's own trust lookup spells the path differently, the pre-flight list is the backstop.
- **Pre-flight cost:** the pre-flight adds one CLI start (up to 10 s) per Codex or agy run outside the 60 s cache window. Labelling runs per district, so the cache absorbs most of them.
- **Not run:** e2e (no spec touched) and the full vitest suite (per the coordinator's rule).


## Fix round 2

Commit `22e31f1b` on `t14/agt`, on top of `3d8b639c`. It answers the five Minor findings in agt-rereview-1.md.

### Findings and changes

- **N5, a missing Codex or agy CLI:**
  - Before: the safety pre-flight (`codex mcp list --json` / `agy mcp list`) was the first thing to start the CLI. A missing binary failed the pre-flight, and the person saw "couldn't set up a safe read-only run".
  - Now, in `headlessExec.ts`, the pre-flight's `run` checks its result. A non-zero exit whose stderr says the program can't be found (`isMissingCli`: `ENOENT` or "is not recognized as") throws a private `MissingCli`.
  - `runHeadless` turns that into the same result a missing CLI gives on a normal run: `{ ok: false, error: <stderr>, code: -1 }`. Nothing is logged as "not started". askRunner and the Designer already map that error to `agentMissingMessage(agent)`.
  - `isMissingCli` moved from `world/askRunner.ts` to `headlessExec.ts`. askRunner re-exports it, so designer.ts is unchanged.
  - Any other pre-flight result (another failure, exit 0, no stderr) still goes to the isolation, which fails closed as before.
- **N4, a project config swapped for a link (Windows too):**
  - With `noFollow`, `readTextCapped` now does three things before reading.
  - It runs `lstat(p, {bigint:true})`. A missing file gives null, as before. Anything but a regular file (a link, a junction, a folder) throws `<p> is not a regular file`, without opening the path.
  - It opens the path, with `O_NOFOLLOW` where the OS has it.
  - It runs `fstat` on the opened handle (`handle.stat({bigint:true})`). If the handle's dev or ino differs from the lstat, it throws `<p> changed while it was opened`.
  - The size checks now use BigInt.
  - A file removed between the lstat and the open still gives null.
- **N1, other config layers in the cache key:**
  - New `codexLayerPaths(home, io)` lists the layers the parser doesn't read:
    - the machine-wide `config.toml`, `requirements.toml` and `managed_config.toml` under `%ProgramData%\OpenAI\Codex` (Windows; `ProgramData`, then `PROGRAMDATA`, then `C:\ProgramData`) or `/etc/codex` (elsewhere);
    - `/Library/Managed Preferences/com.openai.codex.plist` on macOS;
    - `<CODEX_HOME>/managed_config.toml`, `<CODEX_HOME>/plugins` and `<CODEX_HOME>/plugins/cache`.
  - Where the paths come from: the Windows ProgramData folder, `requirements.toml`, the CODEX_HOME `managed_config.toml` and `plugins/cache` all appear as strings in the codex 0.164 binary on this laptop. The `/etc/codex` and macOS plist paths come from Codex's docs and were not checked in a Linux or macOS binary.
  - New `IsolationIO.stamp(p)` gives `size:mtimeMs`. It gives `absent` for ENOENT or ENOTDIR and `unreadable:<code>` for anything else. It follows links and never throws.
  - `codexServers` stamps every layer first, so the stamps exist even when there is no user config. The checkMcpList cache key is now `[agent, cwd, args, env, read, layers]`.
  - A changed layer only causes a cache miss and a fresh pre-flight, so this can never skip a check.
- **N3, report correction:** the round-1 section of this report says agy passes "on exactly `No MCP servers configured.`, or on an array of `{name, enabled:false}`". That is wrong, and so is the matching round-0 concern.
  - The code (`agyMcpListEmpty`) has only ever accepted the exact sentence `No MCP servers configured.`, with whitespace trimmed.
  - That is correct: agy 1.5.16 has no `--json` and prints a table when servers exist (live capture at the end of gemini-agt-findings.md).
  - In the throwaway HOME, an empty list is the only valid answer, so any table, or any other output, fails closed.
  - No code change.
- **N2:** no change, as directed.

### Tests

New tests:
- **readOnlyIsolation.test.ts:**
  - `codexLayerPaths` for win32 (ProgramData, PROGRAMDATA, the default), linux and darwin.
  - Each layer's stamp change runs the check again inside the 60 s. The layer paths are stamped in order.
  - noFollow refuses a junction and a folder without calling `open`. A missing file gives null, and an lstat EACCES is rethrown.
  - A dev or ino mismatch between the lstat and the fstat throws "changed while it was opened". A file gone between the lstat and the open gives null.
  - `stamp` gives size:mtime for a file and a folder, `absent` for ENOENT and ENOTDIR, and `unreadable:EACCES`.
- **headlessExec.test.ts:**
  - A codex pre-flight with `spawn codex ENOENT` gives `{ok:false, error:'spawn codex ENOENT', code:-1}`, not ISOLATION_SETUP_FAILED. deliver runs once and nothing is logged.
  - The same for agy with "The term 'agy' is not recognized as…".
  - A failure that isn't a missing CLI, an ENOENT word on exit 0, and no stderr all go back to the isolation unchanged.
- **worldAgentProfile.test.ts:** an Ask on codex and an Ask on gemini, through the real `runHeadless` and the real isolation, with the CLI missing:
  - each answers `agentMissingMessage(agent)`;
  - only the `mcp list` pre-flight was started;
  - the agy temp home is removed (the temp folder is empty).

Commands and results:
- **Changed suites:** `npx vitest run` on readOnlyIsolation, headlessExec and worldAgentProfile: 3 files, 134 tests passed.
- **Covering suites with coverage:** readOnlyIsolation, headlessExec, worldAgentProfile, codexConfigEdit, worldAskRunner, worldDesigner and worldLabel: 7 files, 473 passed.
  - Coverage was taken on readOnlyIsolation.ts, headlessExec.ts and world/askRunner.ts, designer.ts, agentProfile.ts and label.ts.
  - Every file is at 100% except headlessExec.ts branch L303, which is the old L297 (the `--sandbox` rewrite on a write run), moved down by the new lines and not touched.
  - askRunner.ts L66 (`memoryUnavailable`) showed as uncovered in that set only. With worldAskRunner, worldAskRunnerCancel, askPrimer, worldAgentProfile and worldDesigner, askRunner.ts is at 100% (5 files, 120 passed).
- **Gates, each run alone:** endpointActivityGuard 8/8, mainThreadScan 23/23.
- **Checks:** `npm run typecheck` clean. eslint on the six changed files: 0 errors, 0 warnings.
- **Not run:** the full suite and e2e (no spec touched).

### Strings

- No new or changed user-facing strings. N5 reuses `agentMissingMessage` ("<Name> isn't installed. Choose another agent in Settings › Lumopolis.").
- New internal errors, which go to the log and the fixed ISOLATION_SETUP_FAILED sentence and are never shown as-is:
  - `<path> is not a regular file`
  - `<path> changed while it was opened`

### Other WPs' files

- `src/main/world/askRunner.ts` (WP4a), touched minimally: the local `isMissingCli` definition was replaced by `export { isMissingCli }` from headlessExec. The behaviour is unchanged.

### Concerns

- **Cloud-managed Codex config** (`cloud_requirements`, `cloud_managed_config`) has no local file, so it can't be in the cache key. A change pushed from the cloud inside the 60 s window reuses a pass. The pre-flight still runs on every cache miss.
- **Plugins:** only the `plugins` and `plugins/cache` folder stamps are keyed. An edit deep inside an installed plugin that doesn't change either folder's mtime is not seen until the 60 s pass expires.
- **Unverified paths:** the Unix `/etc/codex` paths and the macOS plist come from docs, not from a Linux or macOS binary. A wrong path only costs a missing key entry; it never skips a check.
- **ino on Windows:** some Windows file systems report ino 0. Equal values pass the dev/ino check, so there the check reduces to the lstat regular-file test plus the fstat isFile test.
- **Other wordings for a missing CLI:** `isMissingCli` keys on `ENOENT` and "is not recognized as" (the PowerShell wording). A shell that words a missing program differently still gets the safety sentence, which is the round-1 behaviour.
