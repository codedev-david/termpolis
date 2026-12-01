### Task 3: Clarify the e2e test's scope and run full verification

**Files:**
- Modify: `e2e/model-switch-proof.spec.ts:6-9` (top comment only)

**Interfaces:**
- Consumes: nothing new.
- Produces: nothing new — this task is a comment clarification plus a full-suite verification gate, no behavior change.

**Why no assertion changes:** this e2e test's `createTerminal()` helper creates a plain terminal (not launched through an AI-profile flow), so it has no authoritative `agentCommand` — its Claude session is faked purely via an echoed output marker (heuristic detection only). Under Task 2's safety gate, that's exactly the fallback path that still sends `/model <alias>` unchanged. The test's assertions are already correct for that path; only its comment needs updating so a future reader doesn't wonder why `/model` is still being sent after this fix ships.

- [ ] **Step 1: Update the comment**

In `e2e/model-switch-proof.spec.ts`, replace lines 6-9:

```typescript
// Proves live model switching works MID-SESSION on a real Claude terminal: launch Claude,
// wait for the model picker to appear (which only happens once the terminal is detected as
// an AI/Claude terminal), then switch models back and forth and confirm each `/model <alias>`
// is delivered into the running session. Production Termpolis must be closed.
```

with:

```typescript
// Proves live model switching works MID-SESSION for a HEURISTICALLY-detected Claude
// terminal (no authoritative launch command — Termpolis can't safely interrupt a session
// it didn't launch itself, so this path intentionally keeps the plain `/model <alias>`
// hot-swap; see modelRelaunch.ts and TerminalPane.tsx's isAuthoritativeClaudeSession for
// the authoritatively-launched path, which relaunches instead and is covered by
// tests/components/TerminalPane.test.tsx + tests/renderer/modelRelaunch.test.ts).
// Production Termpolis must be closed.
```

- [ ] **Step 2: Run the full unit/component test suite**

Run: `npx vitest run`
Expected: PASS — every test file green, including the two touched in Tasks 1-2.

- [ ] **Step 3: Run the e2e test**

Run: `npx playwright test e2e/model-switch-proof.spec.ts`
Expected: PASS, unchanged from before this plan (confirms the comment-only edit didn't alter behavior).

- [ ] **Step 4: Commit**

```bash
git add e2e/model-switch-proof.spec.ts
git commit -m "$(cat <<'EOF'
Clarify model-switch-proof.spec.ts now covers the heuristic-only path

No assertion changes — this e2e test's terminal has no authoritative
agentCommand, so it already exercises the fallback branch added in the
previous commit. Comment-only, to avoid future confusion.

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

