# Independent security review: the Lumopolis IPC boundary (Codex on david-linux, 2026-11-23, main at 9dc50530)

**Status:** unverified, so each finding must be confirmed against the code before it is fixed. Threat model given to Codex: a compromised renderer.

## Findings

**S1. Compile, relayout, get and Ask accept any root the renderer sends.**
- The root is not checked against folders the person chose, and a relative root containing `..` passes the gate.
- Where: `ipc.ts:254`, `worldClient.ts:463`, `index.ts:2782`.

**S2. A local project's reads follow symlinks out of the project.** This duplicates compile-review K1.
- The realpath confinement applies only to clones.
- The `.gitignore` read in `rootIgnore.ts:63` also follows links.
- There is a check-to-open race in `folderSafety.ts:126`.
- Where: `worldHost.ts:987`, `:789`.

**S3. Ask and Designer agents are not isolated the same way.**
- Claude is locked down: plan mode, `Read,Grep,Glob`, deny list, and strict MCP config.
- Codex: `--sandbox read-only`, but the configured MCP servers are still available.
- Antigravity: plan mode only, with no tool allowlist and no MCP isolation.
- Repository text is a prompt-injection surface.
- Where: `askRunner.ts:150`, `designer.ts:181`, `headlessExec.ts:279`, `secondOpinion.ts:105`.

**S4. A clone the renderer starts can use the machine's git login against private or loopback hosts** without a trusted user step.
- Where: `ipc.ts:449`, `gitUrl.ts:8`, `gitLogin.ts:69`.

**S5. Git clone and update inherit `GIT_SSH_COMMAND`, `GIT_CONFIG_GLOBAL`, `GIT_TEMPLATE_DIR` and the trace variables from the parent environment.**
- Fix: build the git environment from an allowlist.
- Where: `gitLogin.ts:36`, `gitSource.ts:388`.

**S6. `canonicalProjectPath` lowercases paths on every platform.**
- On a case-sensitive volume, `/tmp/Project` and `/tmp/project` share one world, one set of annotations and one key.
- Where: `projectKey.ts:40`, `worldClient.ts:436`, `sources.ts:36`.

**S7. IPC inputs have no size limits, and the `.gitignore` read is unbounded.**
- Ask `summary`, `selection` and `cameraRegion`; refine summaries; annotation text; git URL and ref.
- Where: `ipc.ts:104`, `askContext.ts:158`, `rootIgnore.ts:63`.

**S8. Annotation text from the renderer is stored as a verified claim with `person` evidence.**
- Where: `ipc.ts:274`, `worldHost.ts:943`.

**S9 (Minor). An export without an extension gets `.html` added after the dialog**, so it can replace an existing `notes.html` the person never confirmed.
- The parent folder is reopened by path.
- Where: `exportIpc.ts:182`, `export.ts:283`.

**S10 (Minor). Two live Asks with the same `askId` overwrite each other's controller**, and cleanup deletes the other run's entry, so its Cancel is lost.
- Where: `askRunner.ts:105`, `:194`.

## Defences Codex confirmed

- Snapshot paths reject absolute paths, drive letters and `.`/`..`.
- Store, annotation and design filenames are safe.
- The forbidden-folder check compares both the lexical and the real path.
- Preload exposes named calls only, and the settings are rebuilt in main.
- Annotations use null-prototype dictionaries.
- Git rejects leading options and `ext::`/`file::`. Clone uses `--` with a destination main derives, and disables hooks, symlinks, fsmonitor and the file transport. Prompts are off and there are deadlines.
- Export goes through the native dialog; the test override is gated on `NODE_ENV=test`.
- There is no shell interpolation of the prompt, and Ask and Designer run with `write: false`.

## Rulings (controller)

**Ruling (threat model):** the Termpolis renderer already drives the person's terminals over pty IPC, so a compromised renderer can already run any command. Findings that only matter once the renderer is compromised are therefore defence in depth, not release blockers. That covers S1 (except the relative-root part), S4, S8 and the IPC side of S7.
- They are parked to after 2.0, in the integration holder, as hardening.
- Why: they add no capability beyond what a compromised renderer already has.
- Cost if wrong: a reviewer later calls it a gap, and we harden in 2.0.x.

**Fixed for 2.0** (these matter even with an honest renderer, because the inputs are repository content or the environment):

| Finding | Goes to |
|---|---|
| S2 | WP4c, together with K1 |
| S3 | The AGT agent: dedicated read-only agent profiles for Ask and Designer, with MCP off for Codex, and an allowlist or the strongest equivalent for Antigravity |
| S5 | WPS, as part of C1's environment stripping (clone and update environment built from an allowlist) |
| S6 | WP5 (`projectKey.ts`): case-preserving keys on case-sensitive volumes, plus migration |
| `.gitignore` bounded read (from S7) | WP4c |
| Relative root containing `..` (from S1) | WP4c: the IPC gate requires an absolute, normalized path |
| S9 | EXP |
| S10 | UI agent (tiny `askRunner` guard) |
