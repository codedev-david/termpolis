## Global Constraints

- User-facing copy says "Lumopolis"; code uses `world`.
- World folders stay at 100% coverage. The repo gate is lines 97 / functions 96 / branches 95 / statements 96, and is never lowered.
- Only real in-app UI, never "open a terminal and type".
- The MCP tool-description budget is nearly full: new agent tools go through the trusted gateway (`lumopolis/...` via gateway_call), not new top-level MCP tools.
- Hosted US models only (Claude Code / Codex / Gemini CLI).
- No sync fs or long work on the Electron main thread.
- Never `npm install`. Renderer target is ES2020 (no `.at`).
- Commit directly to main.
- Test-only hooks are inert unless NODE_ENV==='test' or the probe flag is set.

**Plan-wide conventions:**

- **Unit test run (`V`):** `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER && export PATH="/c/Program Files/Git/cmd:$PATH" && npx vitest run <files>`
- **Scoped coverage (`COV`):** `V` plus `--coverage --coverage.include=<each changed file under src/shared/world, src/main/world, src/renderer/src/world/engine, src/renderer/src/components/World>`. Expected: every listed file shows 100 / 100 / 100 / 100.
- **Typecheck (`TSC`):** `npx tsc --noEmit -p tsconfig.node.json --composite false && npx tsc --noEmit -p tsconfig.web.json --composite false`. Expected: no output.
- **e2e (`E2E`):** run `npx electron-vite build` once. Then run `TERMPOLIS_E2E_PREBUILT=1 npx playwright test <spec>`. Never rebuild `out/` while Playwright is running.
- **Commit:**
  - Run `git pull --rebase --autostash` first.
  - Write the message to a temp file and commit with `git commit -F <file>`. Never use `-m @'…'@`.
  - The message starts `lumopolis: ` and ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
