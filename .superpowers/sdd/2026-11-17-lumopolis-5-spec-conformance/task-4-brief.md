### Task 4: Your agent, model, primer and proxy for every Lumopolis run (#96, #22, #61 model)

**Files:**
- Modify: `src/main/world/worldSettings.ts` (`WorldSettings`, plus `DEFAULT_WORLD_SETTINGS` with `worldAgent: 'claude'`)
- Modify: `src/main/headlessExec.ts` (`ExecRequest.baseUrl`, Codex argv)
- Modify: `src/main/world/askRunner.ts` (`AskRunnerDeps`)
- Modify: `src/main/world/designer.ts` (`DesignerDeps`)
- Modify: `src/main/world/ipc.ts` (`world:ask`, `world:design-draft`, `world:design-refine` accept `model`)
- Modify: `src/main/index.ts:2614-2662` (labelling `llm`), `:2700-2712` (ask runner), `:2632-2640` (designer)
- Modify: `src/shared/world/types.ts` (`AskRequest.model?: string`)
- Modify: `src/renderer/src/components/World/useWorldAsk.ts`, `DesignStart.tsx`, `src/renderer/src/components/SettingsPane/LumopolisSettings.tsx`
- Test: `tests/electron/worldSettings.test.ts`, `tests/electron/headlessExec.test.ts`, `tests/electron/worldAskRunner.test.ts`, `tests/electron/worldDesigner.test.ts`, `tests/electron/worldIpc.test.ts`, `tests/renderer/world/useWorldAsk.test.ts`, `tests/components/LumopolisSettings.test.tsx`

**Interfaces:**
- Consumes: `estimateTokens` (Task 3).
- Produces:
  - `WorldSettings.worldAgent: ExecAgent`. An unknown value on disk becomes `'claude'`.
  - `ExecRequest.baseUrl?: string` (Codex only). It becomes `-c openai_base_url="<url>"`, TOML-quoted the same way `codexLinkedJobMarker` quotes. Other agents ignore it.
  - `AskRunnerDeps` adds:
    - `agent(): ExecAgent`
    - `runEnv(agent: ExecAgent, cwd: string): Promise<{ env: Record<string, string>; baseUrl?: string }>`
    - `primer(cwd: string): Promise<string | null>`
  - `DesignerDeps` adds `agent` and `runEnv`, but no primer. Ruling: a design runs in an empty folder with no project to prime from.
  - `agentMissingMessage(agent: ExecAgent): string`, which gives `"<Name> isn't installed. Choose another agent in Settings › Lumopolis."`.
  - In `index.ts`, `worldRunEnv(agent, cwd)`:
    - claude: `{ env: (await claudeLaunchEnv(cwd)) ?? {} }`
    - codex: `{ env: {}, baseUrl: (await codexLaunchUrl('lumopolis', undefined)) ?? undefined }`
    - gemini: `{ env: {} }`
- Ruling, Gemini: Headroom has no Gemini route for any Termpolis launch, so a Gemini world run goes direct, the same as a Gemini terminal does. Task 16 amends spec §3 to match.
- Ruling, #61: spec §10 says labelling follows "a per-user default-agent setting" once one exists. `worldAgent` is that setting. Labelling uses `cheapModelFor(worldAgent, modelCatalog)`, and goes through `worldClaudeExec` for Claude or through `runHeadless` with `worldRunEnv` for the other agents.

- [ ] **Step 1: Write the failing tests**

```ts
test('worldSettings: worldAgent defaults to claude; "codex" round-trips; "llama" on disk reads as claude', ...)
test('runHeadless(codex, baseUrl) passes -c openai_base_url="http://127.0.0.1:9/x" before the prompt token; claude ignores baseUrl', ...)
test('askRunner runs the settings agent with the request model, the runEnv env and baseUrl, the primer dep, write:false, noRemember:true', () => {
  expect(exec).toHaveBeenCalledWith(expect.objectContaining({ agent: 'codex', model: 'gpt-5.5-mini', env: { A: '1' }, baseUrl: 'u', write: false, noRemember: true }),
    expect.objectContaining({ primer: expect.any(Function) }))
})
test('an unsafe model id in the request is dropped, not passed', ...)  // 'x; rm' => model undefined
test('a missing agent CLI (ENOENT) answers agentMissingMessage at once', ...)  // ok:false, error "Codex isn't installed. Choose another agent in Settings › Lumopolis."
test('designer drafts with the settings agent and model, and without a primer', ...)
test('useWorldAsk sends the Default Models id for the Lumopolis agent; "auto" sends no model', ...)
test('Settings › Lumopolis offers Claude Code, Codex and Gemini CLI, and saves worldAgent', ...)
```

- [ ] **Step 2: Run them and see them fail.** Run `V` on the seven files. Expected: FAIL.
- [ ] **Step 3: Implement it.** The renderer reads the agent with `worldSettingsGet` and the model with `getAgentModelDefaults()[agent]`. `ipc.ts` checks the model with `isSafeModelId` from `src/main/modelCatalog.ts`. Token estimates (Task 3) add `primerChars / 4`.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV` (the World files), then `V tests/electron/headlessExec.test.ts` (repo gate), then `TSC`. Expected: PASS.
- [ ] **Step 5: Commit** with the message `lumopolis: ask, design and labelling use your Lumopolis agent and model, the primer and the proxy`

---

