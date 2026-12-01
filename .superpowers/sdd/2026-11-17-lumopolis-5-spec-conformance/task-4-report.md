# Task 4 report: your agent, model, primer and proxy for every Lumopolis run

## Changes per file
- src/main/world/worldSettings.ts: `worldAgent: ExecAgent` (default claude; unknown on disk reads as claude; set allowlists via isExecAgent).
- src/main/headlessExec.ts: `ExecRequest.baseUrl` -> `-c openai_base_url="<json-quoted>"` after `-C`, Codex only.
- src/main/world/askRunner.ts: deps `agent/runEnv/primer`; `agentMissingMessage`, `isMissingCli`; model passed only if isSafeModelId; throwing runEnv/primer absorbed; ENOENT returns at once; tokens add primerChars/4.
- src/main/world/designer.ts: deps `agent/runEnv`, no primer (noPrimer:true); model on draft/refine; same ENOENT message.
- src/main/world/ipc.ts: `model` whitelisted (isSafeModelId) on ask, design-draft, design-refine; `worldAgent` in the settings patch.
- src/main/index.ts: `worldRunEnv`; designer, ask runner and labelling use the settings agent (labelling: cheapModelFor, claude via worldClaudeExec, others via runHeadless + worldRunEnv).
- src/shared/world/types.ts, src/preload/index.ts, src/renderer/src/types/index.ts: model/worldAgent plumbing.
- Renderer: new World/worldAgentModel.ts (`lumopolisModel`), useWorldAsk.ts, DesignStart.tsx send the Default Models id ("auto"/none sends nothing); LumopolisSettings.tsx agent picker plus Gemini note.

## Tests
- Targeted run of 49 files importing main/index or world/ipc plus world suites: 3043 passed, 1 skipped (the skip pre-exists).
- Merged coverage: every changed file under src/main/world, src/shared/world and src/renderer/src/components/World at 100/100/100/100 (src/main/world/** still 100 after the merge).
- headlessExec.ts: 100 stmts / 99.28 branches / 100 fn / 100 lines (gate 97/96/95/96). LumopolisSettings.tsx: 100 across.
- TSC clean (both configs); eslint 0 errors (warnings only, pre-existing kind).
- e2e/world-ask.spec.ts: 5 passed, 1 skipped (labelling-on chip test, skipped by the spec). Renderer build needed the Tailwind 3 config temporarily; reverted, git status shows only intended files.

## Decisions
- ENOENT regex also matches PowerShell "is not recognized as".
- Model validated both in ipc and runner/designer (defence in depth).
- Token estimate uses the real `primerChars` from the run.
- Gemini note shown whenever Gemini is selected; labelling copy now "uses your agent's cheapest model".
- Existing tests updated for the new default-agent behaviour: worldAskRunnerCited, mainIpcMemory, worldIpcSources.

## Concerns
- mainIpcMemory's mock client has no `applySettings`, so `world:settings-set` returns an error after storing the value; my new test reads the value back via settings-get.
