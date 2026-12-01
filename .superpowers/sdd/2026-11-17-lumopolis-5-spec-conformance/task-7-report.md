# Task 7 report: asking with the active proposal, token budget, tap-or-hold voice

## Changes
- src/main/world/askContext.ts: ASK_TOKEN_BUDGET=3000, MAX_SUMMARY_TOKENS=300 (estimateTokens-based `fits`). MAX_PROMPT_CHARS and MAX_SUMMARY_CHARS stay exported, derived (x4), because designer.ts imports them. New PROPOSAL section (title, summary claims with evidence labels, planned parts, missing parts) placed after DETAIL and ahead of OTHER. Drop order is now strict: OTHER names are cut first (binary search), then PROPOSAL, then detail demoted one at a time; ROLE, protocol, question and summary core never drop. fitNames takes the budget through `fits`.
- src/shared/world/types.ts: `AskRequest.proposalId?: string`.
- src/main/world/ipc.ts: `proposalField` whitelists proposalId (non-empty string, <=128 chars; else dropped) in askRequestOf.
- src/main/world/askRunner.ts: looks up `req.proposalId` in `doc.layers.plan`; unknown id or none sends no proposal.
- useWorldAsk.ts: optional 4th arg `proposalId`, read through a ref at send time; sent only when defined.
- WorldAsk.tsx: mic button uses onPointerDown/Up/Cancel with tapOrHoldKeydownAction/KeyupAction, pointer capture (setPointerCapture), primary button only; click toggles only for keyboard (detail 0) or when not in tapOrHold / no start+stop. `voice` override gained optional start/stop. Mode read from `useTerminalStore(s => s.voiceSettings.pushToTalkMode)`.
- Tests: worldAskContext, worldAskRunner, worldIpc, WorldAsk, useWorldAsk.

## Evidence
- Vitest: 49 files importing main/index or world/ipc plus all world tests: 94 files passed, 3450 tests passed.
- Coverage (src/main/world/** and components/World/**, merged): every file 100/100/100/100.
- TSC node and web clean; eslint 0 errors (warnings only, pre-existing).
- E2E world-ask.spec.ts: 5 passed, 1 skipped (pre-existing skip). Built with Tailwind 3 config restored temporarily; reverted, git status shows only intended files.

## Decisions
- Task 10 plug-in point: WorldAsk.tsx, the 4th argument of `useWorldAsk(...)`, currently `doc?.layers.plan.find((p) => p.reconcile)?.id`. Replace it with the selected proposal id from LayerState.proposal (pass it down as a WorldAsk prop or read it there). Runner and ipc need no change.
- Strict drop order changes old behaviour (detail used to be demoted while all names stayed). Two existing context tests were updated: a selected building now keeps its detail while names are cut, and in the 60-building case the demoted names are cut past the budget.
- A short pointercancel leaves a tap recording (hands-free), a long one stops, via tapOrHoldKeyupAction.

## Concerns
- shared/world coverage was not re-run in full (only types.ts changed there, types only).
