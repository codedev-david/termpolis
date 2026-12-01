# MODELHOME review: home model + step-down router

Range: `015b7247..0d2af9a2` (refs/batch/opusfirst, worktree `termpolis-macswarm`, branch `t27/opusfirst`).
Read: the full diff package, `opusfirst-report.md`, and the touched source in the worktree. Ran the 9 router-related test files (`messageRouterHome`, `modelHome`, `messageRouter`, `messageRouterCodex`, `modelRoute`, `messageRouteWiring`, `messageRoute`, `aiProfilesModel`, `DefaultModelsSettings`): 136/136 pass. I did not re-run the coverage gate, and I did not run `scripts/routerEval`, which reads `~/.claude/projects`.

## Summary

The core design is sound. Home is stored per terminal. Main-conversation routes are marked `down` and the proxy enforces them (`modelRoute.planRequest` drops any `down` route that is not cheaper than what the request asked for), so the main conversation can never run above what the session asked for. The return home skips the cost check, which is correct. Migration, the IPC/preload shape and ES2020 compliance are all fine.

Three spots fall short of the spec:
- Subagents can be routed above home and above what they asked for.
- A Fable home, the biggest saving case, is never routed.
- Own-effort Codex lost routing while the UI text still says it is routed.

The rest is docs accuracy, races that fix themselves, and cleanup.

Counts: **Critical 0 · Important 3 · Minor 10**

---

## Important

### I-1. A subagent's model can go above its home, and above what it asked for
`src/main/messageRouter.ts:429-430`
```ts
const cap = !s.auto && s.home && cheaper(asked, s.home) ? s.home : asked
if (!s.auto && cheaper(cap, model)) { model = cap; effort = clampEffort(cap, effort) }
```
- This computes `cap = max(asked, home)`. The comment above it and the spec both say `min`.
- **What breaks, case 1:** a subagent that asks for Haiku on a Sonnet home is *raised* to Sonnet whenever the classifier votes higher (`routeSubagent` raises at confidence ≥ 0.6). That costs more tokens, which goes against "step down only" and "save tokens no matter what".
- **What breaks, case 2:** a subagent that asks for Opus on a Sonnet home stays on Opus. That contradicts "never above home" and the docs line "a Sonnet home never sees Opus" (`docs/DOCUMENTATION.md:641`).
- Agent routes carry no `down` flag, so the proxy's never-above-asked guard does not cover them.
- The test pins the wrong behaviour: `tests/main/messageRouterHome.test.ts:261-270` asserts haiku-asked → sonnet and opus-asked → opus, under the title "never run above home or what they asked for".

**Fix:**
- Make the ceiling the cheaper of the two: `const cap = !s.auto && s.home && cheaper(s.home, asked) ? s.home : asked`.
- Never let a home-mode subagent's model rise above `asked`. Either pass `down: true` on `setAgentRoute` so the proxy guard applies, or clamp `model` to `cap` whenever `priceRank(model) > priceRank(cap)`.
- Rewrite the test so haiku-asked stays haiku and opus-asked on a Sonnet home becomes sonnet.
- If David wants Claude Code's own Opus subagent pick to be honoured above a Sonnet home, the docs sentence has to change instead. Pick one; today the code and the docs disagree.

### I-2. A Fable home is never routed, and Fable has no price in the price table
- Code: `src/shared/switchEconomics.ts:15` (`RouteFamily = 'opus'|'sonnet'|'haiku'`), `:18` (`PRICE`), and `messageRouter.ts` `placeOf`/`isFamily`.
- **What breaks:** Fable is the most expensive model in the menu (`CLAUDE_FLAGSHIP` in `modelBroker.ts:111-122`), so a Fable home is where stepping down would save the most. Today a Fable home is "unplaced": the router turns itself off for that pane, and the main conversation and subagents run on Fable for every message.
- That meets the letter of "unsure = stay home", but it misses the feature's purpose for the very model David is most likely to choose as his default.
- The same gap blocks the "future-proof" goal: any family outside the three fixed names does the same thing.
- There are now three cost scales that disagree on Fable:
  - `PRICE` has no Fable entry.
  - `MODEL_WEIGHTS` in `src/main/headroom/effectiveUnits.ts:149` puts `fable: 1`, the same as Opus.
  - The `modelBroker.ts` comment says "~2×" Opus.

**Fix:**
- Add `'fable'` to `RouteFamily` and a `PRICE.fable` entry, using Anthropic's published per-token price. Do not guess the number.
- Then extend `isFamily` (messageRouter.ts:125), `ROUTE_FAMILIES`/`isRouteFamily` (modelRoute.ts:62), and `EFFORT_OF`/`EFFORT_RANGE`/`DEFAULT_MODEL_IDS`/`PROFILES`/`MODEL_NAME` in smartRoute.
- Derive `MODEL_WEIGHTS` from `PRICE`, or at least set it to the same ratios, and correct the modelBroker comment.
- Longer term, place unknown families by a price lookup keyed on the model id, so a new model in the dropdown is placed by price rather than by its name.
- If Fable's price can't be confirmed in this batch, list "Fable home is not routed yet" as a known gap in the docs and the hint.

### I-3. Own-effort Codex terminals lost routing, but the Settings text and the menu label still promise it
- Code: `src/main/messageRouter.ts:269-274` (`return s.auto || !s.codex`). Text: `DefaultModelsSettings.tsx:149` ("In Codex terminals it picks the reasoning effort instead") and the mode label in `messageRoute.ts` ("Every Claude terminal … and Codex").
- **What breaks:** a user who had opted into 'all' had every Codex terminal routed. After migration to 'every', a Codex terminal launched with its own `-c model_reasoning_effort` is silently no longer routed, and the UI still tells them it is. This is the implementer's concern 2. The behaviour change itself is defensible (that effort is the user's choice, and so it acts as home), but nothing tells the user.

**Fix (preferred):** treat the command's effort as the Codex home.
- In `routeCodexTurn`, route down only, never above the launch effort. This is the same rule as Claude's home.
- `eligible` then returns true for own-effort Codex in 'every' mode.

**Fix (minimum):** change the hint and the label to say "Codex terminals started on Auto effort", and add a line to the docs.

---

## Minor

### M-1. The step-down chip on the first message can be wrong while home is still unknown (concern 1)
- Code: `messageRouter.ts` `routeFromHome` with `s.home === null`.
- What breaks: a pane with "Agent's own default" has no home until its first proxied result. The first message's chip can say "→ Haiku from Opus" when the session was really on Sonnet, or the step-down is undone a moment later when `learnHome` resets `routed`. The proxy guard means the model used is never wrong, only the label.
- Fix:
  - While `home` is null, defer the notify until `learnHome` confirms.
  - Or emit a corrected event from `learnHome` when it clears `routed`.

### M-2. The menu pick sets home before the relaunch is claimed, and isn't restored if the relaunch fails (concern 3)
- Code: `TerminalPane.tsx:2488` (before `beginModelSwitch` at 2492). The old session's last results can also arrive after the pick and reset the home through `learnHome` (messageRouter.ts:243).
- What breaks: a refused, reverted or failed switch leaves the pane's home on a model it isn't running. A late result from the old session can reset the home to the old model. Both cases fix themselves on the next request, and the proxy guard means the model is never above what was asked, so the cost is one message with the wrong chip or a missed saving.
- Fix:
  - Call `setRouteHome` only after `beginModelSwitch` succeeds, or restore the previous home on refused/reverted.
  - In main, set `s.pendingHome` in `setTerminalHome`. `learnHome` ignores results whose family differs from `pendingHome` until one matches, then clears it.

### M-3. A learned home follows every request, not the first (concern 4)
- Code: `messageRouter.ts:243` (`learnHome(..., r.asked ?? r.model)` on every main result).
- What breaks: under `opusplan`, or after the user runs `/model` inside the session, the home swings between Opus and Sonnet from turn to turn. The chips mislabel and the step-down baseline moves. The never-above-asked guarantee still holds, because the proxy checks each request. The docs (`DOCUMENTATION.md:641`) say "on its first request", which the code doesn't do.
- Fix:
  - Make an explicit home (the launch `--model` or a Model-menu pick) sticky, changed only by another explicit pick.
  - Learn an "Agent's own default" home once.
  - Map `opusplan` to an Opus home.
  - Or keep following every request and change the docs to say "whatever the session asks for".

### M-4. The Settings wrap fix is only partial, and its test checks CSS classes only (concern 6)
- Code: `DefaultModelsSettings.tsx:98` (the Claude default-model select still has `min-w-[16rem]`).
- What breaks: the routing select and the hints now wrap, but the default-model select still forces a 16rem minimum width inside a `min-w-0` column. In a very narrow Settings pane that row can still push past the panel. The jsdom test asserts class names, which is fine for jsdom but proves nothing about layout.
- Fix:
  - Use `w-[16rem] min-w-0 max-w-full` here, matching the routing select.
  - Optionally add a Playwright check at about 360px width that `scrollWidth <= clientWidth` on `settings-default-models`.

### M-5. The docs and the hints overstate or misstate some behaviour
- "a Sonnet home never sees Opus" is false for subagents today (I-1).
- "on its first request" doesn't match the code (M-3).
- "70%" (`DOCUMENTATION.md:641`) is the classifier's leave-one-out rate on its own 120 training seeds. It is not a real-world step-down rate: the cost gate blocks many step-downs after the first message, and leave-one-out on training seeds is optimistic.
- The home hint (`DefaultModelsSettings.tsx:119`, "You pick the model…") also shows when "Agent's own default" is selected, where nothing was picked.
- Fix:
  - Say "the classifier steps 70% of the built-in quick and building examples down; real sessions step down less often after the first message, because each switch must still pay".
  - Give the hint its own wording for "Agent's own default".

### M-6. The mode label "steps down from its start model" is wrong for Auto terminals
- Code: the label in `src/renderer/src/lib/messageRoute.ts`.
- What breaks: Auto terminals route up and down. The label covers home panes only.
- Fix: "Every Claude terminal (steps down from its start model; Auto terminals route freely) …".

### M-7. Dead pin path
- Code: `messageRouter.ts:210` `pinTerminal`, the `router:pin` IPC and preload, and renderer `pinRoute` (messageRoute.ts:139). Only tests use them now.
- What breaks: nothing, but it is dead code that the coverage gate is paying for.
- Fix: remove all of it, or keep it and add a comment saying why.

### M-8. Stale comment
- Code: `src/renderer/src/lib/aiProfiles.ts:143-144`.
- What's wrong: "A command that sets its own effort is routed only when Settings routes every terminal". That is no longer true for Codex (I-3), and for Claude the routing now depends on home.
- Fix: rewrite it.

### M-9. More terminals are now routed by default; worth knowing
- Code: `App.tsx:1069,1110`, `PastAISessions.tsx:184,277`, `WorkspaceList.tsx:53`, `accountSwitchFlow.ts:136,155`, `conductorManager.ts:110`.
- What changes: terminals opened from Welcome, the palette, restored workspaces, Past AI Sessions, account switching and the swarm conductor are now home-routed in 'every' mode, using a learned home (none of them calls `setRouteHome`). This is what the spec asked for ("every Termpolis Claude terminal"), and the proxy guard keeps it safe.
- The swarm conductor being routed is new behaviour. One line in the release notes would avoid surprise.
- Fix: none required. Optionally make swarm terminals call `setRouteHome` with the conductor's model, so their first message isn't affected by M-1.

### M-10. Pre-existing coverage gaps on touched files
- Code: `src/main/headroomProxy/proxyMain.ts`.
- Per the report: branches are at 91.15%, already below the 95% gate at the base commit; statements went from 95.06 to 95.11. `modelBroker.ts` is unchanged at 96/95.65.
- What breaks: nothing new, but the file stays under the gate.
- Fix: backfill branch tests on proxyMain's `asked` and `down` frame paths while that code is fresh. I did not re-run coverage.

---

## The implementer's six concerns

| # | Concern | Judgement |
|---|---|---|
| 1 | First-message chip on an unknown home | Real, cosmetic: **Minor** (M-1) |
| 2 | Own-effort Codex no longer routed | Real; the UI says otherwise: **Important** (I-3) |
| 3 | Race between menu pick, relaunch and the old session's results | Real, fixes itself, the guard holds: **Minor** (M-2) |
| 4 | Home follows every request (opusplan) | Real; docs mismatch: **Minor** (M-3) |
| 5 | Fable home unplaced | **Important** (I-2): it is the biggest saving case |
| 6 | Wrap test is CSS-only | Acceptable for jsdom; one select still has a fixed minimum width: **Minor** (M-4) |

## Other checks

- **Return home skips the cost check:** correct and justified. `back()` sets the route to `{null,null}`, so the request goes to the model it asked for.
- **0.55 bar:** acceptable. "Unsure = stay home" is in place, and the first message steps down without a cost gate. The measurement is optimistic (M-5).
- **Storage migration:** renderer `getRouterMode` rewrites `'auto-panes'` and `'all'` to `'every'` in localStorage. Main `OLD_MODES` maps both to `'every'`. Consistent.
- **IPC/preload:** `router:home(id, model)` validates both arguments in main (`index.ts:1040-1044`); the preload and type shapes match.
- **Pin becomes home:** the Model menu was the only caller, and it now calls `setRouteHome`. The leftover pin path is M-7.
- **Proxy never above home:** true for the main conversation (the `down` guard in `planRequest` plus `noteRefused` dropping effort). Not true for subagents (I-1).
- **Renderer ES2020:** I scanned the diff for `.at(`, `replaceAll`, logical assignment operators, `Object.hasOwn`, `findLast` and `structuredClone`. None found.
- **e2e:** no spec asserts the old labels or chip text; unit tests that did have been updated.
- **Tests:** 136/136 pass in the 9 router-related files.

## Verdict

**Approve with fixes.** Nothing is Critical: the proxy guard means the main conversation can never run above what it asked for, and every race fixes itself.

Fix I-1 before merge. It goes against the core "step down only, never above home" promise for subagents, and the test pins the wrong behaviour.

I-2 and I-3 should land in this batch too, or be listed explicitly in the docs and hints as known gaps. Today a Fable home, the default most likely to be chosen, gets no saving at all, and the Codex text misdescribes the code.

The Minor items can follow.
