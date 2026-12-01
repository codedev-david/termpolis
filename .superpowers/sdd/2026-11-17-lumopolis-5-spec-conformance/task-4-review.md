### Spec Compliance
- ✅ Spec compliant. Every binding requirement and controller ruling is present in the diff (checked from the diff alone, no tests re-run).
  - worldSettings.ts: `worldAgent` defaults to 'claude'; an unknown value on disk, and an unknown value in a patch, is rejected via `isExecAgent`.
  - headlessExec.ts:96,118: `baseUrl` is Codex-only, emitted as `-c openai_base_url=<JSON.stringify>` before the prompt token. The `-C` splice sits before it; claude and gemini ignore it. Quoting is the same JSON style as `codexLinkedJobMarker`. The URL comes from `codexLaunchUrl`, never from the renderer.
  - askRunner.ts: deps `agent`, `runEnv`, `primer`; `agentMissingMessage` copy is verbatim with the display names Claude Code, Codex and Gemini CLI; ENOENT returns at once; tokens add `ceil(primerChars/4)`.
  - designer.ts: deps `agent` and `runEnv`, no primer (`noPrimer: true`).
  - index.ts: `worldRunEnv` matches the brief per agent; labelling uses `cheapModelFor(worldAgent)`, with claude via `worldClaudeExec` and the others via `runHeadless` plus `worldRunEnv`.
  - Model safety: `isSafeModelId` is checked in ipc.ts (ask, design-draft, design-refine) and again in the runner and designer, so an unsafe id is dropped.
  - P4: `model` and `worldAgent` are whitelisted and validated in ipc.ts.
  - P11: the Gemini note "Gemini: not compressed (no proxy route)" shows in the Settings picker whenever Gemini is selected.
  - If `runEnv` or `primer` throws, the run proceeds without it (ask, design and labelling).
  - Renderer: `useWorldAsk` and `DesignStart` send the Default Models id, and "auto" sends no model. The picker offers all three agents.
- Security: `model` is restricted to `[A-Za-z0-9._-]{1,64}` with a leading alphanumeric, and `baseUrl` is main-originated. No process enumeration or credential-store reads were added.

### Strengths
Defence in depth on the model id. Cancel is re-checked after `runEnv`. Tests cover the throw, unsafe-model, ENOENT, PowerShell and primer-token cases. The `lumopolisModel` helper never throws, and the picker reverts optimistically on a failed save.

### Issues
#### Critical / Important
None.
#### Minor
- askRunner.ts:318 `isMissingCli`: `/ENOENT|is not recognized as/` is matched against the agent's whole stderr. A run that fails for another reason and mentions ENOENT (for example a file missing inside the project) would be reported as "agent not installed". Fix: match only `spawn <bin> ENOENT`, or `code === -1` plus ENOENT.
- designer.ts imports `agentMissingMessage` and `isMissingCli` from askRunner. Cosmetic: they would sit better in a small shared module.
- Report concern, mainIpcMemory mock lacking `applySettings`: test-only, harmless.

### Assessment
**Task quality:** Approved
**Reasoning:** All requirements, rulings and security checks are met, with the coverage claim consistent with the added tests (100% on the world files, per the report). Only low-risk polish items remain.
