# MODELHOME fix 1: re-review

Range `f5c626fd..afb7a190` (614655b9, 22f0e30c, cc34bd38, afb7a190), 37 files. Read-only: no code changed. The fix report was checked against the code, not trusted.

## Verdict

**Changes needed (small).** Nothing is Critical. The proxy's `down` guard (`modelRoute.ts:330`) still means a main request never runs on a dearer family than it asked for.

Two Important gaps remain in the subagent path, and each breaks a promise the docs now make in so many words ("From home the router only steps down", "a Sonnet home never sees Opus, its subagents included"):

- **I-1:** a refused family makes a home pane's subagents run above home.
- **I-2:** a home pane's subagents can run at a higher effort than they asked for.

Both fixes are a few lines each. The Minor items can follow.

Counts: **0 Critical, 2 Important, 5 Minor.**

## What was verified

**Tests at afb7a190.** I used a scratch worktree with the node_modules junction, removed in the safe order afterwards.
- These 7 files pass, 106/106: messageRouterHome, modelHome, messageRouterCodex, switchEconomics, modelRoute, messageRouter and renderer messageRoute.

**Revert checks.** Each check reverted one fix and re-ran the tests:
- With the I-1 ceiling put back to `asked` alone, "a home pane's subagents never run above home or what they asked for" fails.
- With the proxy `down` guard disabled, "rewrites only to a model cheaper than the one the session asks for" fails.
- Both fixes are pinned.

**Old I-1, the subagent cap.** It is closed for the normal path. At `messageRouter.ts:431` the ceiling is the cheaper of home and asked. The test covers both directions: asked below home, and asked above home. See I-1 below for the refusal path.

**Old I-2, the price table.** It is closed. `switchEconomics.ts` PRICE matches the given rates exactly:

| Family | Rates per MTok | Cache read | Write |
|---|---|---|---|
| Fable 5.2 | $8 / $40 | 0.025x = $0.20 | 1.25x = $10 |
| Opus 5.5 | $4 / $20 | 0.05x = $0.20 | 1.25x = $5 |
| Sonnet 5.5 | $2 / $10 | 0.05x = $0.10 | |
| Haiku 5.5 | $0.10 / $0.50, and $0.50 / $2.50 above 100K of prompt | 0.1x | 1.25x |

- The table is dated 2026-11-03 and is the one source: `MODEL_WEIGHTS` (effectiveUnits) and the modelBroker tier weights derive from it.
- `BY_PRICE` = haiku < sonnet < opus < fable.
- `HAIKU_MAX_CTX` is gone, replaced by `ratesAt`.
- The table, the order, the long tier and the per-family cache reads are pinned in switchEconomics.test.ts.

**Old I-3, Codex.** It is closed. `routeCodexTurn` treats the request's own effort as home, steps down only at a confidence of 0.55 or more with `lighterCodex`, and caps keep at home. An effort it can't read is not routed. All of this is pinned in messageRouterHome.test.ts:249-294. Auto Codex terminals still route freely, as before.

**M-2 to M-8.** All are closed:
- `homeHere` runs only after a successful relaunch.
- The home is learned once and stays sticky when explicit.
- The select width is fixed.
- The hint, doc and label text is updated.
- No `routerPin`, `pinRoute`, `pinTerminal` or `router:pin` is left in src, tests or docs.
- The stale comment is gone.

**Never above home or above what was asked (the model).** I checked these paths: first message, keep, needs-stronger, back home, a refused step-down, Fable home (TOP_LABEL never steps Fable down to Opus), opusplan, "Agent's own default" with an unknown home, and Codex. On each one the model is at or below both home and asked. The proxy guard backs up the main-conversation paths. The exceptions are I-1 and I-2.

**Future ids.** None of these crash:
- `claude-opus-6` is placed as opus, `claude-sonnet-6-1` as sonnet, and a bare `fable` as fable.
- An id with no family is unplaced: the pane is not routed and its subagents are left alone. The chip says "claude-nova-1 · not routed".
- An over-long id becomes `other`.

## Important

### I-1. After one refusal, a home pane's subagents run above home for the rest of the pane's life
- **Code:**
  - `src/main/messageRouter.ts:432`: `const model = allowed(route.label, s.refused, ceiling) ?? asked`.
  - `allowed` (`:280`) climbs from the label up to the ceiling only.
  - `isRefusal` (`modelRoute.ts:390`) counts any 400 or 404 on a rewritten request as a refusal of that family.
  - The retry resends the original body (`modelRoute.ts:373`).
- **Scenario** (reproduced with a scratch vitest, not committed):
  1. A Sonnet home pane. Claude Code starts an Opus-asking subagent. The router caps it at Sonnet, so the proxy rewrites it to Sonnet.
  2. That rewritten request gets any 400: a malformed tool schema, an over-long request, a transient error. The proxy resends the original Opus body, so it runs on Opus, above home. `noteRefused` then marks `sonnet` refused for the terminal.
  3. Every later Opus-asking subagent with a Sonnet label: `allowed('sonnet', {sonnet}, 'sonnet')` returns null and falls back to `asked`. The probe gave `setAgentRoute('t', 1, { family: 'opus', effort: 'medium' })`, and the event said `model: 'opus'`.
  4. So the Sonnet home's subagents run on Opus until the terminal is relaunched.
- **Contradiction:** docs/DOCUMENTATION.md:643 says "a Sonnet home never sees Opus, its subagents included", and :645 says "never above the pane's home".
- **Fix:**
  - On a home pane (`!s.auto`), when the climb to the ceiling finds nothing, search downward from the ceiling for the first family that is not refused (Sonnet refused leads to Haiku). Fall back to `asked` only when nothing at or below the ceiling is left.
  - In the docs' "If your account refuses the model" line, say that the one retried request, and that last fallback, run as Claude Code asked even above home.
  - Optionally narrow `isRefusal` for model refusals to a 404, or a 400 whose error names the model, so a generic 400 does not mark a family refused.
  - Add a test: a Sonnet home with `refused: 'sonnet'`, and an Opus-asked subagent goes to Haiku, never Opus.

### I-2. A home pane's subagent can run at a higher effort than it asked for, at up to about 2.3x the output cost
- **Code:** `src/main/messageRouter.ts:433-434`. `askedEffort` is computed but only reported. `effort = model === route.label ? route.effort : clampEffort(model, route.effort)` takes the classifier's effort even when it is above what the subagent asked for, or above the model's default.
- **Scenario** (reproduced):
  - An Opus home with an Opus-asked subagent, no effort, and a design-sounding task: it is sent at `{ family: 'opus', effort: 'xhigh' }`. Opus's default is medium, and EFFORT_OUT is 1.4 against 0.6, so about 2.3x the output tokens.
  - A Sonnet home with a Sonnet-asked subagent and the same task: sent at xhigh. Sonnet's default is high.
  - A plain "build" task on an Opus home gets `high`, still above Opus's medium default.
  - The swarm conductor is now routed by default (Minor M-4). Its prompt asks for "Sonnet reviewers at medium effort" (DOCUMENTATION.md:276), and those reviewers can be raised to high or xhigh.
- **Contradiction:** docs :643 says "From home the router only steps down". The main conversation at home never has its effort raised: `back()` sends `effort: null`; struggling is documented separately. Only subagents are raised, and they are the one place the user can't see it before it is billed.
- **Fix:**
  - On a home pane, cap the effort at what the subagent asked for. Let `capE = effortOrDefault(model, model === asked ? askedEffort : null)`, then `effort = s.auto ? (current) : lighter(route.effort, capE)`.
  - Leave Auto panes as they are.
  - Add a test that an Opus-asked subagent with no effort on an Opus home is never sent above medium, and that an asked `medium` stays at or below medium.

## Minor

### M-1. A stale home after a session-side `/model` is not purely cosmetic
- **Code:** `messageRouter.ts:385`. `back()` and at-home events report `model: home`, not `s.current`. `learnHome` (`:200`) never updates an explicit or already-learned home.
  - A `/model` typed into Claude's own prompt is not seen by Termpolis. The Termpolis menu's typed branch does call `homeHere`.
  - A LimitCard switch is also not seen.
- **Scenario** (reproduced): an explicit Haiku home, then the user types `/model opus` inside Claude.
  - Every message runs on Opus, since the proxy guard makes it run as asked.
  - Nothing is cheaper than Haiku, so nothing ever steps down.
  - The chip says "Haiku · stays on the model this terminal started on" while the bill is Opus.
  - The same happens with an Opus home after `/model sonnet`, and with opusplan outside plan mode (the chip says Opus, it runs Sonnet).
- **Impact:** the model never goes above what the request asked for. So it is a misleading cost signal plus missed step-downs, not an over-spend by the router.
- **Fix:**
  - Show `s.current` in at-home and home events when it differs from home, for example "Opus (home Haiku)".
  - Or, after N consecutive main results asking for a family other than an explicit home with no route in force, emit one notice and offer "make Opus this terminal's home".

### M-2. The docs understate the Opus to Haiku break-even by half
- **Code:** docs/DOCUMENTATION.md:643: "to Haiku pays up to about 50,000 tokens".
- **Computed** with `messageCost` and `decideSwitch` (warm Opus at medium, cold Haiku at low, PROFILES.haiku, 10% bar): the step pays all the way to about 98,500 tokens. It saves about 76% at 98K, and its prompt plus 1,500 grow then crosses Haiku's 100K line. The report's table sampled only 50K and 100K, so "about 50K" is the sampling.
- **Other figures:**
  - Opus to Sonnet breaks even at about 24K at medium and about 15K at high, so "below about 20,000" is fair.
  - Fable to Sonnet breaks even at about 103K to 112K, so "about 100,000" is fair.
- **Fix:** write "up to just under 100,000 (where Haiku's long-prompt rate starts)". Optionally add a `decideSwitch` test at 98K (cheaper) and 99K (switch-costs-more) so the figure is pinned.

### M-3. The "at-home" explanation is wrong when the message was surely simple
- **Code:** `src/renderer/src/lib/messageRoute.ts:104`. 'at-home' reads "this message is not surely simple, so it stays on the model this terminal started on".
- **Scenario:** a Haiku home with a message voted Haiku at 0.95 (nothing is cheaper), or a step-down target that is refused. The router returns `reason: 'at-home'` and the tooltip says the message was not surely simple, which is false.
- **Fix:** give the router a distinct reason (for example `nothing-cheaper`) when the label was a sure step-down but no allowed family is below home. Or make the text neutral: "stays on the model this terminal started on".

### M-4. The conductor is routed by default, and no doc says so (earlier M-9 and M-1 carry over)
- **Code:** `conductorManager.ts:110` creates the conductor with compression on and no autoModel. It is a home pane with a learned home, and `setRouteHome` is never called.
- **What happens:**
  - Its subagents are capped at the learned home, and their effort can be raised (I-2).
  - Its first message is measured against DEAREST while the home is unknown, which is safe thanks to the proxy guard. That is the earlier M-1, still open: the fix report does not mention M-1, M-9 or M-10.
- **Consistency:** this matches the mode label "Every Claude terminal". But neither docs/DOCUMENTATION.md (Swarm section, :276) nor the README says the swarm is now routed. The conductor's reviewer and fixer effort claims are not guaranteed while I-2 stands.
- **Fix:**
  - Add one sentence to the swarm section ("the conductor and its subagents are routed like any Claude terminal; Off turns it off").
  - Optionally call `setRouteHome` with the conductor's model.
  - List M-1 and M-10 (proxyMain branch coverage, still under the gate) as deferred in the fix report.

### M-5. effectiveUnits ignores Haiku's long-prompt rate
- **Code:** `src/main/headroom/effectiveUnits.ts:169-172`. `MODEL_WEIGHTS.haiku` = 0.1/4 = 0.025 for every bill, and `ratesAt` is not used.
- **Scenario:** a Haiku request with a 150K prompt bills at $0.50 input, which is weight 0.125. The headroom units count it at a fifth of that. This affects display and attribution only, not routing.
- **Fix:** where the prompt size is known, weight with `ratesAt('haiku', prompt).in / PRICE.opus.in`. Otherwise note it in MODEL_WEIGHT_NOTE.
- **Nit:** the `W_CACHE_READ` comment calls 0.1x "the dearest share". It is the largest ratio. Fine as written.

## Behaviour changes the report flags

- **Conductor routed by default:**
  - Safe for the model: the proxy guard holds, and subagents are capped at home.
  - Not yet safe for effort (I-2).
  - Consistent with the label, but undocumented (M-4).
- **Stale home after a typed `/model`:**
  - Never routes above what the request asked for.
  - Not purely cosmetic: the cost signal is wrong and step-downs are lost (M-1).

## Docs, Settings copy and hints

- They are true to the code except for:
  - The Opus to Haiku figure (M-2).
  - The two subagent promises (I-1, I-2).
  - The at-home tooltip (M-3).
- Settings hints:
  - The Auto, "Agent's own default", picked-model and Codex ("down from the effort the terminal's command sets, or freely on Auto") hints match `aiProfiles.ts` and `routeCodexTurn`.
  - The 46/66 (70%) and 7/34 figures are worded as the classifier's leave-one-out rate, as the report measured.

## Round 2 (0497f467, rebased onto 07e0442d)

### Verdict
**Changes needed (small).** Round 2 adds 0 Critical, 1 Important and 4 Minor findings.
- Round 1's I-1 and I-2 are closed in the router.
- One path still sends a home pane's subagent above the effort it asked for: the proxy's struggling escalation.
- M-1, M-2, M-4 and M-5 are closed. M-3 is closed, but it brings in a wording problem (R2-M2).

### What was verified
- **Tests:** a scratch worktree at 0497f467, with the node_modules junction. Six files: messageRouterHome, proxyMainBranches, switchEconomics, renderer messageRoute, headroomProxyModel and modelRouteEffort. 97 of 97 pass.
- **Revert checks:**
  - With `allowedBelow` removed, "after a refused step down, a home pane's subagents look further down" fails.
  - With the subagent effort cap disabled, "a home pane's subagent never thinks harder than it asked" fails.
  - Both fixes are pinned.
- **Probes:** a temporary test file, since deleted. Results:
  - **Fable home, subagent asks Fable, Opus refused, a design task:** it runs on Fable at high. That is not above home.
  - **Sonnet home, subagent asks Haiku at high, a design task:** it runs on Haiku at medium. The ceiling is the cheaper of the two, and the effort is clamped to Haiku's range.
  - **Sonnet home, subagent asks Sonnet at max:** it runs at xhigh, which is under the cap.
  - **Haiku home, session asks Opus (/model), a sure quick message:** it runs on Opus and the router sets no model. The chip reads "Opus (home Haiku)" and the tooltip explains why. The reason is `nothing-cheaper`. It never routes up.
  - **Sonnet home, session asks Opus, a sure quick message:** it steps down to Haiku (`down: true`). The proxy applies this, because Haiku is cheaper than the Opus the session asked for. So on an ask that differs from home the router still steps down whenever the target is under home.
- **M-2 break-evens:** I recomputed them independently from `messageCost` and `decideSwitch`, sampled every 250 tokens with a 10% bar and the current model warm.

  | Step down | Pays up to |
  |---|---|
  | Opus medium → Haiku | 98,500 |
  | Sonnet high → Haiku | 98,500 |
  | Opus medium → Sonnet | 24,500 |
  | Opus high → Sonnet | 40,750 |
  | Fable high → Sonnet | 112,500 |
  | Fable high → Haiku | 129,000 |

  - These match the report exactly. The rounded figures in the docs ("just under 100,000", "about 25,000 (about 40,000 at high effort)", "about 110,000", "about 130,000") are fair.
  - The new switchEconomics test pins each edge.
- **I-1, the paths still above home:** both are documented and acceptable.
  - When every model at or below the ceiling is refused, the subagent runs as asked.
  - The proxy's one retry after a refusal resends the original request.
  - An Auto pane is unchanged.
  - Unplaced homes still return null.
  - Codex is not touched: it has no subagent routing.
- **M-1's choice is truthful and safe.**
  - The router never sets a model above home, and the proxy guard (modelRoute.ts:330) never moves a request up.
  - With a Haiku home and an Opus ask, nothing steps down. The tooltip says how to get savings back: pick Opus as the home.
- **M-4:** the swarm docs line is accurate. The `learnHome` correction fires only when the home is first learned and the step-down was not under it, and the test covers both sides.
- **M-5:** `modelUnits(…, prompt)` is correct and its tests pass. It still has no production caller (`git grep`), so nothing changes in the app.
- **Cleanup:** the junction was removed with `rmdir` before `worktree remove`. Main's node_modules is intact.

### Important

**R2-I1. Struggling escalation still raises a home pane's subagent above the effort it asked for.**
- **Where:** `planRequest`, modelRoute.ts:353–356. It applies `escalation()` to every target, agent targets included, up to `ESCALATE_CAP` (xhigh).
- **Probe:**
  - A routed pane. A subagent asks for Sonnet at medium (the conductor's reviewers). The router answers Sonnet at medium.
  - The subagent's conversation has 4 failing tool turns.
  - The request goes out at **xhigh**, with `escalated: 2`.
  - A subagent's `human` index never changes, so the raise lasts the rest of that subagent's life, not just "until your next message".
- **Why it matters:**
  - The new docs at DOCUMENTATION.md:650 promise that a subagent runs "never at more effort than it asked for".
  - The I-2 cap was meant to keep the conductor's reviewers at medium.
- **Fix:** David picks one.
  - (a) The router marks a home pane's agent routes (for example a `cap` flag on `setAgentRoute`). `planRequest` then clamps escalation for those routes to the asked effort, or skips it.
  - (b) Keep struggling for subagents and qualify :650 and :651: "struggling can still add up to two levels, to xhigh, for a subagent whose tool calls keep failing; that lasts for the rest of the subagent".

### Minor

**R2-M1. The chip names a step-down that the proxy will not apply when the session asks for a cheaper model.**
- **Where:** messageRouter.ts:424 and :439.
- **Probe:**
  - Opus home. The session asks for Haiku (a /model typed in it), so `s.current` and `s.asks` are both Haiku.
  - A sure building message (vote Sonnet 0.9) goes to `needs-stronger`, with `setRoute` set to Sonnet/medium and `down: true`.
  - The chip reads "Haiku → Sonnet · medium".
  - The proxy's guard (modelRoute.ts:330) runs the message on Haiku as asked.
- **Impact:** it is safe, because nothing routes up. But the chip is wrong, and `s.routed` stays Sonnet until the next result clears it.
- **Fix:** in `routeFromHome`, a step-down target must be cheaper than `s.asks ?? home`. Otherwise `back()`, which already names the model that runs.

**R2-M2. `nothing-cheaper` fires on a Sonnet home for every sure Sonnet message, and the tooltip then suggests the account refused a model.**
- **Where:** `surelySimple` (messageRouter.ts:228) tests `!cheaper(home, label)`, which includes `label === home`. The text at messageRoute.ts:111 reads "no cheaper model your account allows fits it".
- **Probe:** a Sonnet home with a sure Sonnet building message gets reason `nothing-cheaper`. Haiku is allowed; the message simply needs Sonnet. This is the most common message on a Sonnet home.
- **Fix:**
  - Give `nothing-cheaper` only when the label is cheaper than home but refused, or when home is the cheapest model.
  - For `label === home` on any other home, use a reason such as `fits-home`: "this message fits the model this terminal started on".
  - Drop "your account allows" in the Haiku-home case, where nothing is cheaper at all.

**R2-M3. The docs still say a Sonnet home never sees Opus.**
- **Where:** DOCUMENTATION.md:644 says "It never goes above home, so a Sonnet home never sees Opus, its subagents included".
- **Problem:**
  - A session that itself asks for Opus runs its main messages on Opus: opusplan in plan mode on a picked Sonnet home, or a typed /model opus.
  - messageRouterHome.test.ts pins this: a learned Sonnet home followed by `main('t','opus','opus')` gives `model: 'opus', home: 'sonnet'`.
  - The new "What you see" text explains the chip, but this absolute sentence is left standing.
- **Fix:** reword to: "The router never moves a message above home; the session itself can ask for more (opusplan's planning turns, a /model typed in it), and the header then shows it."

**R2-M4. The proxyMainBranches reset test does not pin the behaviour it names.**
- **Where:** tests/electron/proxyMainBranches.test.ts:74 asserts only `not.toMatchObject({ status: 502 })`.
- **What actually happens:** the result is `{ error: 'aborted' }`.
- **Revert check:** I changed both `res.destroy()` calls (proxyMain.ts:160 and :169) to `res.end()`, and the file still passes 3 of 3. With `end()`, a stream cut short ends cleanly and looks complete to Codex, which is the failure this test says it guards.
- The other two tests (the result frame, and TLS to a plain server giving 502) do pin real behaviour.
- **Fix:** `expect(r).toEqual({ error: 'aborted' })`, or at least `toHaveProperty('error')`.


## Round 3

Reviewed 8415a44a, which is 36879e36 (round 2 rebased onto 45c68e76) plus the round-3 commit: 14 files, +164/-38. I compared the rebased round 2 against 0497f467 diff by diff and found no difference. None of the files in the memory commits between 07e0442d and 45c68e76 overlaps the 38 MODELHOME files. In a scratch worktree at 8415a44a, the 12 focused files pass: messageRouter, messageRouterCodex, messageRouterHome, cov-main-index, headroomProxyModel, messageRouteWiring, modelRoute, modelRouteEffort, proxyMainBranches, renderer messageRoute, modelHome and switchEconomics (359 tests).

**Verdict: Approved, with 3 Minor follow-ups (0 Critical, 0 Important).** The ruling on R2-I1 is implemented correctly on every ordinary path: a home pane's struggling subagent is raised only up to the terminal's own effort, never above it, and Auto panes are unchanged. R2-M1 to R2-M4 are fixed, and each fix is pinned by a test that fails when the fix is reverted. The three Minors are edge cases and test gaps. None of them blocks the merge.

### R2-I1: the per-terminal effort the proxy remembers

The proxy records the effort at `modelRoute.ts:335`, as `effortOrDefault(asked, askedEffort)`. It does so only when `isMain` said main, and only after the `!hasTools` return (`:328`) and the `!isRouteFamily(asked)` return (`:331`). The ceiling is set at `:370`.

- **Which request sets it.** Only the main conversation sets it: with keys, `isMain` needs `key === known.key`, or a compaction restart on the same family. It records the effort the main *asked* for, not the step-down's routed effort and not an escalated one. That is the terminal's own setting, which is what the ruling means. Requests without tools (titles, quota checks) never touch it (probe P5).
- **Model change mid-session.** The value follows the main, because a `/model` switch keeps the same first message and so the same key (probe P2):
  - `/model haiku` with no effort: the cap drops to medium, Haiku's default. A Sonnet-medium reviewer is not raised.
  - Opus at max: the cap is `lower(xhigh, max)`, which is xhigh, the same as Auto.
- **Ranks across families.** Effort ranks are compared across families: an Opus home at its default medium caps a Sonnet subagent at medium. That is the ruling taken literally. If it should be Opus-medium meaning "Sonnet-high-ish", that is a design call for David, not a bug.
- **New session id.** The first request with tools in the new session sets the effort at once. When that request is on an unrouted model, no effort is known, and the subagent is not raised (probe P4, and the round-3 test).
- **Auto panes.** Agent picks carry no `home` (`messageRouter.ts`, both `set(id, key, …)` sites use `s.auto ? {} : { home: true }`). The ceiling stays at `ESCALATE_CAP`, and the Auto test pins xhigh.
- **No lowering.** `bumpEffort` never lowers: a subagent that asked above the terminal's effort keeps what it asked for. This fits "raised only up to".

Mutations at 8415a44a:

| Mutation | Result |
|---|---|
| Ceiling set to always `ESCALATE_CAP` | 4 tests fail |
| Effort record at `:335` removed | 2 fail |
| `?? base` changed to `?? ESCALATE_CAP` | 1 fails |
| `pick?.home === true` dropped in index.ts | cov-main-index fails |

**R3-M1 (Minor): a stale effort once the main moves to a model the router does not route.**
- **Where:** `modelRoute.ts:331`, the early return, against the comment at `:367-369`.
- **Scenario:** a Sonnet-high main, then the main switches to `claude-nova-1` at low (same key, so still main). The early return comes before `:335`, so the recorded effort stays high. A struggling home subagent is then raised to high (probe P3: `effort=high escalated=1`).
- **Why it matters:** the comment says such a subagent is "not raised at all while that is unknown". That holds only when the unrouted model was the session's first.
- **Fix:** in the `!isRouteFamily(asked)` return, when `main`, delete the recorded `effort`.

**R3-M2 (Minor): a key-0 request on the main's family overwrites the recorded effort.**
- **Where:** `modelRoute.ts:311-313` (`isMain`'s no-key branch) and `:335`.
- **Scenario:** wireCompress does not parse a body over 10M characters, or one that is not JSON (`wireCompress.ts:609-612`). Such a request has key 0, and a subagent on the session's own family then counts as main, as it has since v1.57. The new consequence: its asked effort replaces the terminal's. Probe P1: a Sonnet-high main, then a key-0 Sonnet-medium request, then a struggling home reviewer stays at medium. After the main's next request it is back at high.
- **Why it matters:** the main is usually blocked on the Task tool while its subagents run, so the wrong cap can last for the whole subagent run. It errs in either direction, but never above xhigh.
- **Fix:** rare and bounded. Record the effort only when `key > 0`, since a key-0 request cannot be told apart from a subagent. A key-0 main then just keeps the last known value.

### R2-M1 to R2-M4

- **R2-M1: fixed.**
  - `top` = `s.asks` when it is cheaper than home, else home (`messageRouter.ts:435`). A step-down must be cheaper than `top` (`:437`), so an Opus home whose session asks Haiku no longer shows "Haiku → Sonnet": `back()` names Haiku, with home beside it.
  - Mutations: removing the `top` check fails 2 tests, and `top = home` fails 1.
  - See R3-M3 for the second `top` use at `:454`.
- **R2-M2: fixed.** `stayReason` (`:234-237`) gives each case its reason:

  | Situation | Reason |
  |---|---|
  | Not surely simple, a TOP vote, or a vote above home | `at-home` |
  | Haiku home | `nothing-cheaper` |
  | Label at or above what runs | `same` |
  | Cheaper than what runs but refused | `refused` |

  - I traced every way `want` can end up null:
    - `label === home` gives `same`.
    - A label refused all the way up to home gives `refused`.
    - A label below home but at or above the session's cheaper ask gives `same`. The chip then carries `home`, so the tooltip shows the "the session itself asks for …" text (`messageRoute.ts:120-122`), not the reason text.
  - The learnHome correction calls `stayReason` without `top` (default home). That is right, because a learned home is what the session asks.
  - The renderer texts read correctly, and the `refused` text does not say "not surely simple".
  - Mutations: always `same`, always `refused`, `refused` judged against home instead of `top`, and dropping `nothing-cheaper` each fail 1 or 2 tests.
- **R2-M3: fixed.** The docs now say the router never moves a message above home, that the session itself can ask for more (`opusplan`, a typed `/model`), and that the chip never names a step down that is not below what runs. This matches the code.
- **R2-M4: fixed.** The test asserts `toEqual({ error: 'aborted' })`. With `res.destroy()` changed to `res.end()` at `proxyMain.ts:160` and `:169`, it now fails (1 of 3).

**R3-M3 (Minor): two hops of the round-3 chain are untested.**
- **`proxyMain.ts:341`:** the child handler passes `r.home` to `setAgentRoute`. I dropped it (`…, r.on)`) and ran all 20 test files that import proxyMain: 331 tests pass. Every home subagent would then climb to xhigh again, which is R2-I1 back, with nothing red.
  - The handler sits inside the `/* v8 ignore start */` child entry (`:322-390`). messageRouteWiring checks only the supervisor's frame. The `route` frame's `down` has the same gap, so this is a pre-existing pattern.
  - Fix: move the frame decode into an exported pure function (for example `applyRouteFrame(msg)`) and test it, for `home` and `down` both.
- **`messageRouter.ts:454`:** the check after `decideSwitch` (`!cheaper(model, top)`). Changing `top` to `home` there passes messageRouterHome (28/28).
  - Reachable case: an Opus home whose session asks Sonnet, `s.current` Sonnet, and a sure-Haiku message that `decideSwitch` keeps on Sonnet for the cache. With `top`, it goes `back()` (the chip names Sonnet, with home Opus beside it). With `home`, it sends a `down` route the proxy then ignores, and the chip shows the cache reason without the "session asks" text.
  - Fix: add one test for that case.

### Regressions

- The round-3 diff changes nothing outside the R2 findings.
- The rest of the 38-file diff is byte-identical to what I reviewed in round 2.
- The rebase onto 45c68e76 brought in only memory-embedder files.
- No new failures in the focused set.

### index.ts at 91.7% branches: pre-existing, in my view

I did not run coverage on main. Four things in the code point to the number being pre-existing:

1. **No per-file floor.** `vitest.config.ts` holds no threshold for `src/main/index.ts`. The 95% branch gate is global, so the file's own number does not fail CI.
2. **The file has always lagged.** The config comment records index.ts as "the worst offender by far" (43.7% branches at v1.25.5). It has been below the global figure ever since.
3. **The changed line is old code with one new arm.** `git blame` puts `setAgentRoute` at line 1021 in f220bd76 (v1.57.0, 2026-11-09), with `pick?.down === true` in the same shape on the line above. Round 3 adds one `pick?.home` optional-chain branch pair, and both arms run: cov-main-index fails when `home` is dropped, and the `pick === null` path is the existing `on: false` case. New branches that are all covered can only raise the file's ratio.
4. **The diff is far too small to move the number.** The whole MODELHOME diff touches 16 lines of index.ts. The file on main has roughly 700 branch points (281 `if (`, 164 `?.`, 83 `??`, 110 `||`, 62 `&&`), so about 1,400 arms. Going from 95% to 91.7% would take about 45 new uncovered arms.

So 91.7% is main's own level. Raising it is a backfill job on the file, not something to fix in this branch.

### Probes and cleanup

- **Probes:** a temporary `tests/electron/zzProbe.test.ts` in the scratch worktree held P1 to P5. I deleted it afterwards.
- **Mutations:** applied one at a time and restored from the original text. The worktree was clean afterwards.
- **Cleanup order:** I removed the junction with `rmdir` before `worktree remove`. `node_modules\vitest\package.json` is still present in the main repo.
