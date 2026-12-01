# MODELHOME (was "Auto, Opus first") — report

Branch `t27/opusfirst`, rebased onto main 015b7247, pushed to `refs/batch/opusfirst`.
Commits: `5b66c4ea` router, `cf0ab094` settings, `0d2af9a2` docs (head).

## Design

The home model:
- A Claude terminal started on **Auto** routes freely, the same as before. That path in `routePrompt` is untouched, and its routes never carry a `down` key (there is a test for this).
- Any other Claude terminal has a **home**, which comes from one of these:
  - the Default Models pick or a pinned profile model (`aiProfiles` calls `router:home` after launch);
  - a pick in the pane's Model menu (`setRouteHome`, which replaces the old `pinRoute`);
  - for "Agent's own default", or a command that names its own `--model`, what the session's own main request asks for. The proxy now reports `asked` when routing rewrote the model, and main learns home from `r.asked ?? r.model`. A `/model` switch inside the session moves the home too.

Step-down (`src/main/messageRouter.ts` `routeFromHome`, `src/shared/smartRoute.ts` `fromHome`/`homeRoute`):
- A message steps down only when the routed label is cheaper than home **and** its confidence is at least `DOWN_MIN_CONFIDENCE = 0.55` (= `OVERRIDE_CONFIDENCE`). Anything else runs on home.
- It never goes above home. A Sonnet home never sees Opus, and a home pane's subagents are capped at home, or at what they asked for if that is higher (`routeAgentTask`, with `clampEffort`).
- The first message of a session steps down freely (cold cache).
- A later step-down goes through the existing `decideSwitch` re-read economics. Moving up from one step-down to a stronger model that is still under home is `needs-stronger`.

The proxy's guard (`modelRoute.ts`):
- A route carrying `down: true` applies only to a request asking for a pricier family than the target. Equal or cheaper requests go out as asked.
- This keeps an unknown home safe (main measures against the dearest family until it learns home).
- If the API refuses a step-down, the route drops its effort too, so the request runs on home as the session asked.

**Return-to-home economics.** Going back home is unconditional, with no `decideSwitch` gate:
1. Home is the user's explicit choice of quality. The step-down was a saving taken only while it paid, not a new baseline.
2. The step-down was already gated: free on the first message, and only when the re-read paid on later ones.
3. Gating the return would be a trap. In a long session (>150k) whose home cache went cold while it sat on Haiku, `decideSwitch` would refuse the move up, so the conversation would drift onto the cheaper model for good, against the user's choice.

The cost is one cold re-read on home per down-then-back excursion. The first-message step-down costs nothing (nothing cached), and a later one is taken only when its saving covers its own re-read.

Price rank (future-proofing):
- `BY_PRICE` = `rankByPrice(PRICE)` (output price, then input price), plus `priceRank` and `cheaper`. These replace both hard-coded ladders (switchEconomics and messageRouter).
- The model menu's savings in `modelBroker` come from `PRICE`.
- Step-down targets are the aliases (haiku, sonnet), which always mean the newest model in each family.
- A home the router can't place gets no routing: Fable (no PRICE entry), or an unknown model. The chip reads "Fable · not routed" (or the model's name, or "This model"), its title says why, and the teach menu is hidden.

**What still needs code for a new family.** `rankByPrice` slots any priced family in by itself (tested with a made-up `nova`). Making Fable or a new family routable needs:
- a `PRICE` entry;
- the `RouteFamily` union, `ROUTE_FAMILIES` / `isFamily`;
- `EFFORT_OF` / `EFFORT_RANGE`;
- `modelFamily`'s substring match;
- `DEFAULT_MODEL_IDS` / `MODEL_NAME` / `PROFILES`;
- seeds or labels if the classifier should ever *pick* it. As a home only, the first five are enough.

Modes:
- `RouterMode` is `'every' | 'off'`, default `'every'`.
- Main's `setRouterMode` and the renderer's `getRouterMode` both map a saved `'auto-panes'` or `'all'` to `'every'`. The renderer also rewrites the stored key.
- New labels: "Every Claude terminal (steps down from its start model) and Codex" and "Off".
- Codex: routed as today on Auto. A Codex command that sets its own effort is left as it is (see concern 2).

UI:
- The Claude row shows a new "home" hint when a named model or "Agent's own default" is saved. The Auto hint is shortened.
- The Model per message hint is rewritten in plain words.
- Wrap fix: the hints use `min-w-0 break-words whitespace-normal`, the panel is `min-w-0`, and the routing select changed from `min-w-[16rem]` to `w-[16rem] min-w-0 max-w-full`, so the longer label can't push the row past the panel edge.

## Seed measurement

Method: `src/shared/routerSeeds.ts` seeds (haiku 34, sonnet 32, opus 30, keep 24), the real embedder, leave-one-out kNN, and the real `routeMessage`, from an Opus home. I did not read `~/.claude/projects`, did not run `routerEval.eval.ts`, and did not commit the scratch eval.

| Bar | Light seeds (66) that step down | Opus seeds wrongly down |
|---|---|---|
| 0.40 | 55 (83.3%) | 3/30 |
| 0.45–0.55 | **46 (69.7%)**: haiku seeds 7→haiku and 15→sonnet; sonnet seeds 23→sonnet and 1→haiku | **0/30** |
| 0.60 | 29 (43.9%) | 0 |
| 0.70 | 28 (42.4%) | 0 |

So 46 of the 66 light seeds step down (69.7%) and 20 stay home. **0.55 is the top of the 0.45–0.55 plateau**:
- Going lower to 0.40 buys 9 more step-downs but sends 3 design seeds down.
- The old 0.6 bar loses 17 of the step-downs and gains nothing in safety.
- 0.55 is also the existing `OVERRIDE_CONFIDENCE`, so one number governs "sure enough to override".

From a Sonnet home, 7/34 haiku seeds go to Haiku at every bar (limited by the existing Haiku caps), and 1/32 sonnet seeds go wrongly to Haiku. Requiring a model vote (no rule-only step-down) changed almost nothing (45/66 at 0.55), so the word rules' sure build rule (0.75) is allowed to step down on its own.

## Files

- shared: `switchEconomics.ts` (`rankByPrice`, `BY_PRICE`, `priceRank`, `cheaper`); `smartRoute.ts` (`DOWN_MIN_CONFIDENCE`, `homeRoute`, `fromHome`, exported `clampEffort`, and RouteEvent `unplaced` plus the reasons home / at-home / unplaced).
- main: `messageRouter.ts` (modes, home / unplaced / routed state, `setTerminalHome`, home learning, `routeFromHome`, subagent cap); `index.ts` (`router:home` IPC, `setRoute` passes `down`); `headroomProxy/modelRoute.ts` (`down` target + guard, refusal drops step effort); `proxyMain.ts` and `proxySupervisor.ts` (`asked` on results, `down` on route frames).
- preload / types: `routerHome`.
- renderer: `lib/messageRoute.ts` (modes, labels, migration, chip text and titles, `setRouteHome`); `lib/aiProfiles.ts` (tells main the launch home); `lib/modelBroker.ts` (savings from PRICE); `TerminalPane.tsx` (a pick sets home; no teach menu for unplaced); `DefaultModelsSettings.tsx` (hints, wrap).
- docs: `docs/DOCUMENTATION.md`, `README.md`. **PRIVACY.md is unchanged**: it never states which Claude terminals are routed, and nothing new is read or sent (the proxy already knew each request's model).

## Tests (TDD)

New:
- `tests/shared/modelHome.test.ts` (8): price rank, a new family slots in, savings from PRICE, the bar, step-down, unsure stays home, never above home, keep.
- `tests/main/messageRouterHome.test.ts` (17): modes and migration, down then home, unsure, never above, re-read economics and `needs-stronger`, refusal, keep, home learning and unplaced, unknown home, `setTerminalHome` inputs, off / Auto, Codex own-effort, subagent cap, unknown terminal, `/model` to the step-down model, a refusal ending the step, unplaced during the vote.
- `tests/electron/modelRoute.test.ts`: `asked` on routed results, the down guard (3 cases), refusal drops the step effort.
- `tests/electron/messageRouteWiring.test.ts`: the down flag reaches the child and survives a respawn.
- `tests/electron/cov-main-index.test.ts`: `setRoute` passes `down` end to end; `routerClassify` was added to its memoryClient mock.
- `tests/electron/mainIpcMemory.test.ts`: the `router:home` IPC.
- renderer and components: mode migration, chips for home / at-home / unplaced, `setRouteHome`, the new home hint, the wrap classes (jsdom has no layout, so the test pins the wrapping classes and that the select can shrink), a pick sets home instead of pinning, unplaced has no teach menu, `aiProfiles` reports the launch home and stays silent for Auto, agent default, a command's own `--model`, and Codex.

Red evidence:
- Before the main and shared code: "Test Files 4 failed (4); Tests 21 failed | 23 passed (44)": `setTerminalHome is not a function`, `BY_PRICE` undefined, `homeRoute is not a function`, expected 'auto-panes' to be 'every', no `down` on the RouteFrame, no `asked` on the result.
- Renderer and settings run against the old `messageRoute.ts`: 9 failed (the mode default and migration, the chips, `setRouteHome`, the home hint, the wrap classes).
- `noteRefused` effort: "expected { family: null, effort: 'low' } to deeply equal { family: null, effort: null }".

Existing tests changed (they enumerate modes, or asserted the old pick-turns-routing-off behaviour):
- `messageRouter.test.ts`: modes, and a non-Auto pane is now routed.
- `messageRouterCodex.test.ts`: an own-effort Codex command is not routed even with the old 'all'.
- `mainIpcMemory.test.ts`: the router:configure modes.
- `renderer/messageRoute.test.ts`: the mode list.
- `DefaultModelsSettings.test.tsx`: the mode list and hint wording.
- `TerminalPane.test.tsx`: a pick calls `routerHome`, not `routerPin`.
- `cov-main-index.test.ts`: `setProxyRoute` takes a 5th argument.

No other existing assertion was changed.

## Verification

- Related suites (250 files, 7423 tests) pass. Full unit suite after the rebase onto 015b7247: 1123 files passed, 7 skipped; 31867 tests passed, 72 skipped (`--retry=1`). The run also logged 1 unhandled error, a vitest-pool `write EPIPE` from a worker fork (pool IPC, not a test assertion); no test failed.
- Coverage of touched files against base (same test set):

| File | Base | Now |
|---|---|---|
| `messageRouter.ts` | stmts 99.52 / branch 96.95 | 99.7 / 97.97 |
| `proxyMain.ts` | 95.06 / 91.03 | 95.11 / 91.15 |
| `switchEconomics.ts` | 100 | 100 |
| `modelRoute.ts` | 99.58 / 99.57 | 99.58 / 99.59 |
| `proxySupervisor.ts` | 97.8 / 96.69 | 97.82 / 96.82 |
| `DefaultModelsSettings.tsx` | 100 / 96.77 | 100 / 97.05 |
| `modelBroker.ts` | 96 / 95.65 | unchanged |

  `smartRoute.ts`, `messageRoute.ts` and `aiProfiles` stay at 100. Lines and functions are 100 on every touched file that was 100.
- Typecheck: `tsconfig.web.json` clean; `tsconfig.node.json` has the 3 pre-existing TS6307 only; `tsconfig.test.json` clean.
- eslint on the touched files: 0 errors (warnings pre-existing).
- No `.at` or `Object.hasOwn` in renderer code, and no `*Sync` names. LF endings. e2e: no spec enumerates the labels.

## Concerns

1. **Home unknown and really cheaper.** A pane on "Agent's own default" whose session actually runs Haiku or Sonnet: the first message is measured against Opus, so the chip can name a step-down (e.g. "Sonnet") that the proxy then doesn't apply, because the request already asks for that model or a cheaper one. Home is learned on the first result, and later chips are right.
2. **Old 'all' users.** A Codex command that sets its own `model_reasoning_effort` is no longer routed (the brief keeps Codex "as today" and the 'all' mode is gone).
3. **In-flight results.** A result that lands just after a Model menu pick can briefly set home back to the old model, until the next request on the new one.
4. **Home follows the session's request.** `opusplan`, or Claude Code falling back to another model, moves the home with it. That is deliberate: it's what the session asks for.
5. **Fable** stays unplaced until it has a price; see the list under Design.
