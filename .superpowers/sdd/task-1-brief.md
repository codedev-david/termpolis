### Task 1: `modelRelaunch.ts` — the interrupt-and-relaunch orchestrator

**Files:**
- Create: `src/renderer/src/lib/modelRelaunch.ts`
- Create: `tests/renderer/modelRelaunch.test.ts`

**Interfaces:**
- Consumes: `claudeModelArg(model: string | undefined | null): string` from `src/renderer/src/lib/modelBroker.ts` (existing, unchanged — returns `` ` --model ${alias}` `` for a validated alias, `''` otherwise).
- Produces: `relaunchClaudeWithModel(alias: string, io: RelaunchIO): Promise<void>` and the `RelaunchIO` interface (`{ write: (data: string) => void; sleep: (ms: number) => Promise<void> }`) — Task 2 imports both.

- [ ] **Step 1: Write the failing tests**

Create `tests/renderer/modelRelaunch.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { relaunchClaudeWithModel } from '../../src/renderer/src/lib/modelRelaunch'

function fakeIo() {
  const writes: string[] = []
  const sleeps: number[] = []
  return {
    writes,
    sleeps,
    write: (data: string) => { writes.push(data) },
    sleep: async (ms: number) => { sleeps.push(ms) },
  }
}

describe('relaunchClaudeWithModel', () => {
  it('sends Ctrl+C, two Ctrl+D presses, then relaunches with --model and --continue', async () => {
    const io = fakeIo()
    await relaunchClaudeWithModel('sonnet', io)
    expect(io.writes).toEqual(['\x03', '\x04', '\x04', 'claude --model sonnet --continue\r'])
  })

  it('validates the alias the same way claudeModelArg does (no injection)', async () => {
    const io = fakeIo()
    await relaunchClaudeWithModel('sonnet; rm -rf /', io)
    expect(io.writes).toEqual([])
  })

  it('no-ops for an empty/placeholder alias', async () => {
    const io = fakeIo()
    await relaunchClaudeWithModel('', io)
    expect(io.writes).toEqual([])
  })

  it('waits between each keystroke with the documented timing', async () => {
    const io = fakeIo()
    await relaunchClaudeWithModel('opus', io)
    expect(io.sleeps).toEqual([150, 150, 400])
  })

  it('builds the relaunch command for every valid Claude alias', async () => {
    for (const alias of ['fable', 'opus', 'sonnet', 'haiku']) {
      const io = fakeIo()
      await relaunchClaudeWithModel(alias, io)
      expect(io.writes[3]).toBe(`claude --model ${alias} --continue\r`)
    }
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/renderer/modelRelaunch.test.ts`
Expected: FAIL — `Cannot find module '../../src/renderer/src/lib/modelRelaunch'` (file doesn't exist yet).

- [ ] **Step 3: Write the implementation**

Create `src/renderer/src/lib/modelRelaunch.ts`:

```typescript
// Relaunches a terminal's Claude Code process on a different model instead of
// hot-swapping in place. Claude Code (v2.1.153+) treats `/model <alias>` typed
// directly as "switch AND save as my new global default", rewriting
// ~/.claude/settings.json — so a per-terminal picker that types that command
// corrupts every other terminal's next launch. `--model` at launch is
// documented session-only, and `--continue` resumes the prior conversation in
// the same directory, so this achieves a real per-terminal switch instead.
//
// The exit sequence (Ctrl+C, then Ctrl+D twice) is Claude Code's own documented
// keyboard-shortcut behavior (see interactive-mode docs): Ctrl+C normalizes to
// an idle, empty prompt (clears input, or interrupts a running turn); Ctrl+D's
// first press shows an exit confirmation hint, and a second press within its
// documented 800ms window exits. Only call this for a terminal AUTHORITATIVELY
// known to be running Claude Code (Termpolis itself launched it) — a
// heuristically output-detected "Claude-like" terminal might be a different
// program that would just exit on the first Ctrl+D instead of consuming it.

import { claudeModelArg } from './modelBroker'

const CTRL_C = '\x03'
const CTRL_D = '\x04'
const NORMALIZE_DELAY_MS = 150
const CONFIRM_DELAY_MS = 150 // stays well under Claude Code's documented 800ms Ctrl+D exit window
const EXIT_SETTLE_MS = 400

export interface RelaunchIO {
  write: (data: string) => void
  sleep: (ms: number) => Promise<void>
}

export async function relaunchClaudeWithModel(alias: string, io: RelaunchIO): Promise<void> {
  const modelArg = claudeModelArg(alias)
  if (!modelArg) return
  io.write(CTRL_C)
  await io.sleep(NORMALIZE_DELAY_MS)
  io.write(CTRL_D)
  await io.sleep(CONFIRM_DELAY_MS)
  io.write(CTRL_D)
  await io.sleep(EXIT_SETTLE_MS)
  io.write(`claude${modelArg} --continue\r`)
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/renderer/modelRelaunch.test.ts`
Expected: PASS — all 5 tests green.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/lib/modelRelaunch.ts tests/renderer/modelRelaunch.test.ts
git commit -m "$(cat <<'EOF'
Add modelRelaunch: interrupt-and-relaunch instead of /model hot-swap

Claude Code v2.1.153+ persists a directly-typed /model <alias> as the
new GLOBAL default (rewrites ~/.claude/settings.json), instead of
scoping to the current session. This isolates the fix as a pure,
independently-tested orchestrator; wiring into the terminal UI is next.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

