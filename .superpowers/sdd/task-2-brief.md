### Task 2: Wire the relaunch into the terminal's model picker

**Files:**
- Modify: `src/renderer/src/components/TerminalPane/TerminalPane.tsx:31` (import), `:278` (add derived value), `:1384-1392` (onChange + tooltip), `:299` (comment)
- Test: `tests/components/TerminalPane.test.tsx:1128-1177` (the `describe('live model picker ...')` block)

**Interfaces:**
- Consumes: `relaunchClaudeWithModel(alias, io): Promise<void>` from Task 1's `modelRelaunch.ts`. `agentFromCommand(command): AgentInfo | null` from the already-imported `agentDetector.ts` (used here for a second, narrower check). `modelSwitchCommand(alias): string` from `modelBroker.ts` (existing, unchanged — stays in use for the fallback branch).
- Produces: nothing new consumed elsewhere — this is the UI integration endpoint.

**Why the safety gate:** `badgeAgent = agentFromCommand(agentCommand) ?? agent.detectedAgent` resolves truthy from EITHER an authoritative launch (Termpolis itself typed `claude ...` into this terminal) OR a heuristic output-scrape (`agentDetector.ts`'s `AI_AGENT_PATTERNS`, matching text like "claude" or "anthropic" anywhere in the output) — both produce the identical `{name: 'Claude Code', ...}` shape, so the existing `badgeAgent?.name === 'Claude Code'` picker-visibility check cannot tell them apart. Sending Ctrl+D twice into a real Claude Code session is safe (documented behavior); sending it into a plain bash shell that merely *looks* Claude-like in its output is not — bash exits on the very first Ctrl+D at an empty prompt, with no confirmation stage. So the relaunch path is gated on the authoritative check specifically (`agentFromCommand(agentCommand)`, ignoring the heuristic fallback); the heuristic-only case keeps today's `/model` hot-swap, unchanged.

- [ ] **Step 1: Write/update the failing tests**

In `tests/components/TerminalPane.test.tsx`, replace the two tests at lines 1146-1162 (inside `describe('live model picker (single-agent hot-swap)', ...)`) with:

```typescript
    it('shows the picker for an authoritatively-launched Claude terminal and relaunches with --model + --continue on change', async () => {
      vi.useFakeTimers()
      withClaudeTerminal('claude --dangerously-skip-permissions')
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      await vi.runAllTimersAsync()
      expect(mockWriteToTerminal).toHaveBeenNthCalledWith(1, 'term-1', '\x03')
      expect(mockWriteToTerminal).toHaveBeenNthCalledWith(2, 'term-1', '\x04')
      expect(mockWriteToTerminal).toHaveBeenNthCalledWith(3, 'term-1', '\x04')
      expect(mockWriteToTerminal).toHaveBeenNthCalledWith(4, 'term-1', 'claude --model sonnet --continue\r')
      vi.useRealTimers()
    })

    it('switches models back and forth midstream, relaunching each time', async () => {
      vi.useFakeTimers()
      withClaudeTerminal('claude --dangerously-skip-permissions')
      render(<TerminalPane {...defaultProps} />)
      const picker = screen.getByTestId('model-picker')
      for (const alias of ['opus', 'sonnet', 'haiku', 'opus', 'fable']) {
        mockWriteToTerminal.mockClear()
        fireEvent.change(picker, { target: { value: alias } })
        await vi.runAllTimersAsync()
        expect(mockWriteToTerminal).toHaveBeenNthCalledWith(4, 'term-1', `claude --model ${alias} --continue\r`)
      }
      vi.useRealTimers()
    })

    it('falls back to the plain /model hot-swap for a heuristically-detected (not authoritatively-launched) session', async () => {
      withClaudeTerminal(undefined)
      const { useAgentDetection } = await import('../../src/renderer/src/hooks/useAgentDetection')
      ;(useAgentDetection as any).mockReturnValue({ detectedAgent: { name: 'Claude Code', icon: 'fa-solid fa-robot', color: '#D97706' } })
      render(<TerminalPane {...defaultProps} />)
      fireEvent.change(screen.getByTestId('model-picker'), { target: { value: 'sonnet' } })
      expect(mockWriteToTerminal).toHaveBeenCalledTimes(1)
      expect(mockWriteToTerminal).toHaveBeenCalledWith('term-1', '/model sonnet\r')
      ;(useAgentDetection as any).mockReturnValue({ detectedAgent: null })
    })
```

Leave the two tests after this block (`does NOT show the picker for a plain (non-agent) terminal`, `sends nothing for the placeholder option`) exactly as they are — both still apply unchanged.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/components/TerminalPane.test.tsx -t "live model picker"`
Expected: FAIL — the first two tests still see `/model sonnet\r` (old behavior) instead of the 4-call sequence; the third test currently gets the interrupt sequence too (no safety gate exists yet), not the plain `/model` fallback.

- [ ] **Step 3: Implement**

In `src/renderer/src/components/TerminalPane/TerminalPane.tsx`, change the import at line 31 from:

```typescript
import { CLAUDE_MODEL_OPTIONS, modelSwitchCommand } from '../../lib/modelBroker'
```

to:

```typescript
import { CLAUDE_MODEL_OPTIONS, modelSwitchCommand } from '../../lib/modelBroker'
import { relaunchClaudeWithModel } from '../../lib/modelRelaunch'
```

Insert this line right after line 278 (`const badgeAgent = agentFromCommand(agentCommand) ?? agent.detectedAgent`), before `useTranscriptWatcher(...)`:

```typescript
  // Only an authoritatively-launched Claude session (Termpolis itself typed the launch
  // command) is safe to interrupt-and-relaunch — see modelRelaunch.ts's file comment.
  // A heuristically output-detected "Claude-like" terminal might be a different program
  // that would just exit on the first Ctrl+D (plain bash does, at an empty prompt)
  // instead of consuming it like Claude Code does, so that case keeps the old hot-swap.
  const isAuthoritativeClaudeSession = agentFromCommand(agentCommand)?.name === 'Claude Code'
```

Update the comment at line 299 from:

```typescript
  // Local hot-swap model for this terminal's Claude agent (sends /model on change).
```

to:

```typescript
  // Local hot-swap model for this terminal's Claude agent — relaunches with
  // --model/--continue for an authoritatively-launched session (see
  // isAuthoritativeClaudeSession above); falls back to a plain /model hot-swap
  // for a heuristically-detected session we can't safely interrupt.
```

Replace the picker `<select>` block at lines 1379-1399 (the non-disabled branch) from:

```tsx
            ) : (
              <select
                data-testid="model-picker"
                value={liveModel}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => {
                  e.stopPropagation()
                  const alias = e.target.value
                  setLiveModel(alias)
                  const cmd = modelSwitchCommand(alias)
                  if (cmd) window.termpolis.writeToTerminal(terminalId, cmd + '\r')
                }}
                title="Switch this Claude agent's model on the fly (takes effect next message). Cheaper models save tokens."
                className="text-[10px] font-medium text-[#e0e0e0] bg-[#2d2d2d]/90 hover:bg-[#0e639c] border border-[#3c3c3c] hover:border-[#1177bb] rounded px-1.5 py-1 transition-colors outline-none"
              >
                <option value="">Model…</option>
                {CLAUDE_MODEL_OPTIONS.map((m) => (
                  <option key={m.alias} value={m.alias}>{m.label}{m.note ? ` · ${m.note}` : m.savingsPct > 0 ? ` · ${m.savingsPct}% cheaper` : ''}</option>
                ))}
              </select>
            )
```

to:

```tsx
            ) : (
              <select
                data-testid="model-picker"
                value={liveModel}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => {
                  e.stopPropagation()
                  const alias = e.target.value
                  setLiveModel(alias)
                  if (isAuthoritativeClaudeSession) {
                    void relaunchClaudeWithModel(alias, {
                      write: (data) => window.termpolis.writeToTerminal(terminalId, data),
                      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
                    })
                  } else {
                    const cmd = modelSwitchCommand(alias)
                    if (cmd) window.termpolis.writeToTerminal(terminalId, cmd + '\r')
                  }
                }}
                title="Switch this Claude agent's model (restarts this terminal's session on the new model and resumes your conversation, when Termpolis launched it; cheaper models save tokens)."
                className="text-[10px] font-medium text-[#e0e0e0] bg-[#2d2d2d]/90 hover:bg-[#0e639c] border border-[#3c3c3c] hover:border-[#1177bb] rounded px-1.5 py-1 transition-colors outline-none"
              >
                <option value="">Model…</option>
                {CLAUDE_MODEL_OPTIONS.map((m) => (
                  <option key={m.alias} value={m.alias}>{m.label}{m.note ? ` · ${m.note}` : m.savingsPct > 0 ? ` · ${m.savingsPct}% cheaper` : ''}</option>
                ))}
              </select>
            )
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/components/TerminalPane.test.tsx`
Expected: PASS — full file green (not just the `-t` filter this time, to catch any collateral breakage elsewhere in this large test file).

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/components/TerminalPane/TerminalPane.tsx tests/components/TerminalPane.test.tsx
git commit -m "$(cat <<'EOF'
Wire model-relaunch into the terminal picker, gated on authoritative launch

Only relaunches (interrupt + --model --continue) when Termpolis itself
launched this terminal's Claude session. A heuristically output-detected
session keeps the old /model hot-swap, since blindly sending Ctrl+D into
an unconfirmed non-Claude shell would exit it on the first press.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

