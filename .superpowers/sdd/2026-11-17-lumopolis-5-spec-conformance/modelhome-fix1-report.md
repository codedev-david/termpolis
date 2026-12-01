# MODELHOME fix round 1: report

- **Branch:** `t27/opusfirst`, in worktree `C:\Users\DavidEngelhart\repos\termpolis-macswarm`.
- **Base:** rebased onto origin/main f5c626fd.
- **Pushed to:** `refs/batch/opusfirst`.
- **Final sha:** `afb7a190400a031d0a9ff08cb48115e91e44ca82`. That is the 4th of 4 commits; the first 3 are the original MODELHOME commits, rebased.

## Per finding

### I-1. Subagent cap

A subagent's cap is now the cheaper of the pane's home and the model it asked for.

- `src/main/messageRouter.ts:431`, in `routeAgentTask`.
- **Auto pane:** the ceiling is Opus, or the model asked for if that is cheaper.
- **Home pane:** the ceiling is the cheaper of home and asked.
- **`allowed(f, refused, ceiling)`** (`messageRouter.ts:280`): when it climbs past a refused model it never goes above the ceiling.
- **Effort:** taken from the route when the route's own model is used, and clamped otherwise.
- **Tests:** `tests/main/messageRouterHome.test.ts` covers a Sonnet home with an Opus-asking subagent, an asked model cheaper than home, and the refused climb.

### I-2. Prices

There is one table, `PRICE`, in `src/shared/switchEconomics.ts:26-38`, under the dated comment "Anthropic published first-party rates, 2026-11-03". Next to it:

- `CACHE_WRITE = 1.25`.
- `ratesAt()` (`:41`) gives Haiku's long tier.
- `PROFILES.fable`.

What changed elsewhere:

- **Haiku limit:** `HAIKU_MAX_CTX` is removed. Haiku's above-100K card plus the cost gate now stop a cold, large switch to Haiku. The test is now "150K warm Opus → `switch-costs-more`".
- **Fable:** `fable` is a `RouteFamily`. It was added to:
  - `BY_PRICE`;
  - `ROUTE_FAMILIES` and `DEFAULT_MODEL_IDS` (`claude-fable-5-2`), in `src/main/headroomProxy/modelRoute.ts:60`;
  - the renderer `RouteModel` and `MODEL_NAME`, in `src/renderer/src/lib/messageRoute.ts`.
- **Fable's step-downs:** the classifier never votes Fable. From a Fable home only its Haiku and Sonnet labels step down, never to Opus.
- **`MODEL_WEIGHTS`** (`src/main/headroom/effectiveUnits.ts:152-165`) comes from `PRICE`:
  - each weight is the input rate over Opus's: Sonnet 0.5, Haiku 0.025, Fable 2, other 1;
  - `modelUnits` uses each family's own cache-read ratio;
  - the lookup uses `hasOwnProperty`, so `'constructor'` is not read as a model.
- **Model menu savings** come from the same table. The `modelBroker.ts:26-31` comments are dated, and Sonnet saves 50% and Haiku 98%.
- **Unknown ids:** an id the router doesn't know maps to its family by name. `modelFamily()` (`effectiveUnits.ts:141`) is used by `placeOf` (`messageRouter.ts:162`), so `claude-opus-…` is Opus and `opusplan` is Opus. A model of no known family stays unplaced, for example "claude-nova-1 · not routed".

**Price table (USD per million tokens):**

| Family | Input | Output | Cache read | Cache write |
|---|---|---|---|---|
| Fable | 8 | 40 | 0.025x | 1.25x |
| Opus | 4 | 20 | 0.05x | 1.25x |
| Sonnet | 2 | 10 | 0.05x | 1.25x |
| Haiku | 0.10 (0.50 above 100K) | 0.50 (2.50 above 100K) | 0.1x | 1.25x |

**Re-measurement.** I measured the 0.55 bar on the seeds, each left out in turn, with the real bge-small embedder. The scratch eval was not committed.

| Home | Bar | Light seeds that step down | Heavier seeds stepped down |
|---|---|---|---|
| Opus | 0.45 / 0.50 / **0.55** | 46/66 (69.7%) | 0 |
| Opus | 0.60 | 29/66 (43.9%) | 0 |
| Opus | 0.70 | 28/66 (42.4%) | 0 |
| Fable | any | same as Opus | 0 |
| Sonnet | 0.45 to 0.70 | 7/34 (20.6%) | 1 sonnet seed → haiku |

The step-down share is a classifier result, so the prices don't change it. 0.55 keeps the full 46/66 and steps down no design seed, while 0.60 loses 17 good step-downs. **The bar stays at 0.55.** "46 of 66" is still true, and it is now worded as the classifier's own leave-one-out rate.

**Cost gate.** For a later step down, I compared the saving when the home is warm and the target is cold. "Old" is 5/25, 3/15 and 1/5 with a 0.1x cache read; "new" is the table above. A switch passes when it saves at least 10%.

| Conversation | Opus→Sonnet | Opus→Haiku | Sonnet→Haiku | Fable→Sonnet | Fable→Haiku |
|---|---|---|---|---|---|
| 5K | old 13% / new 26% | 58% / 94% | 47% / 91% | new 70% | new 98% |
| 20K | -3% / 4% (fail) | 24% / 88% | -6% fail / **80% pass** | 57% | 94% |
| 50K | fail / fail | -1% fail / **81% pass** | -51% fail / **67% pass** | 36% | 89% |
| 100K | fail | fail / fail (long tier) | fail | 11% pass | 20% pass |
| 150K and up | fail | fail | fail | fail | fail |

- **Haiku:** at the new rates, steps down to Haiku pay up to about 50K of conversation, where before they paid only below 20K.
- **Sonnet from Opus:** still only below about 20K.
- **From Fable:** pays up to about 100K.
- **Check:** `decideSwitch` agreed with every row.

### I-3. Codex own-effort terminals

These terminals are now routed by effort only. Before, they were left as they were.

- **Code:** `routeCodexTurn` (`messageRouter.ts:453-485`) treats the effort the command asked for as home:
  - **keep:** capped at home;
  - **step down:** only when confidence is at least 0.55 and the effort is lighter (`lighterCodex`, `:108`);
  - **at home:** `set()` sends null, so the request goes as the command asked.
- **Auto Codex terminals** still route freely.
- **Eligibility:** `eligible()` (`:273`) no longer excludes them.
- **The UI tells the truth:**
  - mode label: "Every Claude terminal (steps down from its start model; Auto terminals route freely) and Codex";
  - Settings Codex hint: "down from the effort the terminal's command sets, or freely on Auto" (`DefaultModelsSettings.tsx:156-157`);
  - the `aiProfiles.ts:143-147` comment;
  - the docs.
- **Test:** `tests/main/messageRouterCodex.test.ts`, "routed down from it, never up".

### M-2. Home after a Model-menu pick

`setRouteHome` now runs only once the terminal runs the pick. In `TerminalPane.tsx`:

- **`homeHere()`** (`:2492`) is called on a successful relaunch (`:2525`), and at once for a `/model` typed into the session (`:2535`).
- **A refused, reverted or failed switch** reverts the picker and never moves the home.
- **Late results from the old session** can't reset a picked home, because a picked home is sticky (M-3).

I did not add the pick-generation counter. A counter gives wrong answers here:

- `beginModelSwitch` holds the pane's claim until the switch's then/catch has run, so a second pick is refused before it touches anything. Each outcome therefore belongs to the one switch that ran.
- I built the counter first, and the new test caught it. A refused second pick bumped the counter and voided the first switch's success, so the home never moved.
- Gating on "latest pick" would also leave the home on Opus if an early-released claim let a newer pick through and that pick was refused by the relaunch lock.

Tests in `tests/components/TerminalPane.test.tsx`:

- the home moves only after the relaunch;
- a refused second pick mid-switch leaves exactly one `routerHome` call, for the first pick;
- a refused switch never sends its home.

### M-3. Learning the home

- **Learned once:** `learnHome` (`messageRouter.ts:200`) sets a home only while there is no explicit home, no home and no unplaced model.
- **Explicit homes are sticky:** an explicit home (`s.explicit`, set at `:187` by a launch `--model` or a menu pick) never changes from results.
- **opusplan:** maps to Opus through `modelFamily`.
- **Tests:** `messageRouterHome.test.ts`.

### M-4. Default-model select width

`DefaultModelsSettings.tsx:98` changed from `min-w-[16rem]` to `w-[16rem] min-w-0 max-w-full`. A class test was added.

### M-5. Docs

All in `docs/DOCUMENTATION.md`:

- **Mode label** updated.
- **"Where it starts"** (`:643`):
  - an "Agent's own default" home is learned once from the first request (opusplan is an Opus home), and a picked home stays;
  - "a Sonnet home never sees Opus" now includes subagents;
  - 70% is now worded as the classifier's leave-one-out rate on its own built-in examples (46/66 from Opus or Fable, 7/34 from Sonnet). Real sessions step down less after the first message, because each switch must pay. It also gives where the cost gate passes at the 2026-11-03 rates.
- **"Models it cannot rank"** (`:644`):
  - Fable is no longer "not routed";
  - adds the dated price list, the family-by-name rule, and the "claude-nova-1 · not routed" example.
- **"When it moves"** (`:647`): the 180K Haiku limit is replaced by Haiku's above-100K rate.
- **"Subagents"** (`:649`): never above home or the model asked for.
- **Codex** (`:657`): a command that sets `model_reasoning_effort` is routed down from it, never above it.
- **Settings hint:** "Agent's own default" now has its own wording ("starts on Claude Code's own default model…") at `DefaultModelsSettings.tsx:117-122`. The picked-model hint shows only for a real pick.
- **README:** carries none of these claims.

### M-6 and M-7

- **M-6:** the mode label is done.
- **M-7:** the pin path is removed everywhere:
  - in src: `pinTerminal`, the `router:pin` IPC, the preload, the type, `pinRoute`, `s.pinned`;
  - in tests: TerminalPane, cov-main-index, mainIpcMemory, messageRoute, messageRouter*.

### M-8. aiProfiles comment

Rewritten at `src/renderer/src/lib/aiProfiles.ts:143-147`:

- Auto Codex routes freely;
- own-effort Codex steps down from that effort;
- a command with its own endpoint, provider or profile is launched as it is;
- Claude homes are routed in main.

## Verification

**Typecheck:** `typecheck:web`, `typecheck:test` and `typecheck:node` are all clean after the rebase.

**Lint:** 0 errors. The 445 warnings were already there.

**Full unit suite after the rebase:** 31,955 passed, 3 failed, 72 skipped.

- The 3 failures are `accountsChooserE2eMock` (Codex on gitbash PTY), `codeIngest` (real-git submodules) and `worldGitHttps` (local git server).
- They are real-git or PTY timing tests, outside this change. Re-run alone after the rebase, all three files pass: 67 passed, 3 skipped.
- Before the rebase, these and `mainThreadHotPaths` and `memoryPrimerHook` failed under load the same way, and passed when re-run alone: 134 of 134.
- Before the rebase, the run also caught two real failures from Fable becoming a family:
  - `modelRoute.test.ts` expected `isRouteFamily('fable')` to be false;
  - `modelRouteEffort.test.ts` used 'fable' as the invalid id.
  - Both are fixed.

**Coverage on the touched source files:**

| File | Lines | Functions | Branches | Statements |
|---|---|---|---|---|
| messageRouter.ts | 100 | 100 | 98.05 | 99.69 |
| modelRoute.ts | 100 | 100 | 99.19 | 99.17 |
| routerModel.ts | 98.7 | 95 | 97.18 | 99.07 |
| effectiveUnits.ts | 100 | 100 | 100 | 100 |
| switchEconomics.ts | 100 | 100 | 100 | 100 |
| smartRoute.ts | 100 | 100 | 100 | 100 |
| effortLevels.ts | 100 | 100 | 100 | 100 |
| routerSeeds.ts | 100 | 100 | 100 | 100 |
| messageRoute.ts | 100 | 100 | 100 | 100 |
| DefaultModelsSettings.tsx | 100 | 100 | 97.36 | 100 |
| modelBroker.ts | 100 | 100 | 95.65 | 96 |

For routerModel, I added a test that the embedder throwing gives null and a retry later. The uncovered function is the `loadSeeds` `.catch`, which was already uncovered before this change.

**e2e soaks:** skipped. No e2e spec covers the router, Model per message, the route chip or the default-model settings: a grep of `e2e/` for those found nothing.

## Notes for the reviewer

- **The swarm conductor is now routed by default.** Mode `every` routes every Claude terminal Termpolis starts through the proxy, the conductor's included. One on a picked model steps down from it.
- **A chip can show the home while the session asks for less.** If the session itself later asks for a cheaper model than a sticky explicit home (for example `/model haiku` typed by hand, or a LimitCard switch, which does not call `setRouteHome`), the chip may still name the home. The proxy never routes above what the request asked for, so the only cost is the label.

## Fix round 2

The fixes are in commit 0497f467 on t27/opusfirst. It is rebased onto origin/main 07e0442d and pushed to refs/batch/opusfirst. Every fix was written test-first.

### I-1. Refused subagent model
- `routeAgentTask` (messageRouter.ts) now has a further fallback when the climb to the ceiling is refused.
  - On a home pane, the new `allowedBelow(ceiling, refused)` searches DOWN from the ceiling. It never goes above the ceiling.
  - Only when every model at or below the ceiling is refused does the subagent run as Claude Code asked.
  - An Auto pane is not searched downward.
- Test (the review's case): a Sonnet home, one 400 on Sonnet, then an Opus subagent request. It now runs on Haiku. With Haiku refused too, it runs as asked (Opus).

### I-2. Subagent effort
- On a home pane, a subagent's effort is capped at the effort it asked for. When it asked for none, the cap is that model's default (`effortOrDefault`).
- An Auto pane's subagent can still be raised, for example to xhigh.
- Tests:

  | Pane | Subagent asks | Sent at |
  |---|---|---|
  | Opus home | no effort | medium |
  | Opus home | low | low |
  | Sonnet home | no effort | high |
  | Sonnet home | medium (the conductor's reviewers) | medium |
  | Sonnet home, routed to Haiku | high | low |

### M-1. A /model typed inside Claude
- I chose the chip option over treating it as a new home. A typed /model cannot be told apart from two other causes that also change the session's ask:
  - `opusplan` outside plan mode;
  - Claude Code's fallback model.
- Treating any change of ask as a new home would therefore move the home wrongly.
- How it works:
  - The router records the session's own ask (`asks`, from main, non-agent proxy results). It is reset when a home is set.
  - When the ask differs from home, a message left alone reports `model: <what runs>` with `home` beside it. The chip reads "Opus (home Haiku)".
  - The tooltip says why, and that picking the model in the Model menu makes it the home.

### M-2. Break-evens
- I sampled `decideSwitch` every 250 tokens: confidence 0.9, the current model warm, route efforts haiku low and sonnet medium. Each step down pays up to the figure below, and there is no pay region after the first no.

  | Step down | Pays up to |
  |---|---|
  | Opus (medium or high) → Haiku | 98,500 |
  | Sonnet → Haiku | 98,500 |
  | Opus medium → Sonnet | 24,500 |
  | Opus high → Sonnet | 40,750 |
  | Fable high → Sonnet | 112,500 |
  | Fable high → Haiku | 129,000 |

- The docs now quote rounded numbers:
  - to Haiku, "just under 100,000" (where Haiku's long-prompt rate starts), or "about 130,000" from Fable;
  - Opus to Sonnet, "below about 25,000 (about 40,000 at high effort)";
  - Fable to Sonnet, "about 110,000".
- A new switchEconomics test pins each edge, so the docs can't drift from the code.

### M-3. Haiku home tooltip
- New reason `nothing-cheaper`. It is used when the vote is surely simple (not keep, not the top label, at or above 0.55, not above home) but no cheaper model is open to the message. That covers two cases:
  - nothing is cheaper than home;
  - the one model it fits is refused.
- The tooltip says no cheaper model the account allows fits, instead of "not surely simple".

### M-4. Swarm docs, earlier M-1 and M-10
- **Swarm docs:** the swarm section of DOCUMENTATION.md now says the conductor and its agents are routed like any Claude terminal, that subagents keep to their model and effort, and that Off turns routing off.
- **Earlier M-1 (first-message chip): closed.** When `learnHome` learns the home and clears a step-down that turns out not to be below it, it now sends a corrected event:
  - the model is the home;
  - `switched` is false;
  - the reason is at-home or nothing-cheaper.
  - A correct step down (still below the learned home) is left alone. Tested.
- **Earlier M-10 (proxyMain branches): closed.** The new tests/electron/proxyMainBranches.test.ts covers:
  - the result frame's agent and escalated fields;
  - a Codex upstream reached over TLS that doesn't speak it (502);
  - a Codex upstream that resets mid-answer.
  - proxyMain branch coverage went from 91.15% to 95.23%. Statements are at 97.77%.

### M-5. Haiku long-prompt rate
- `modelUnits(t, model, prompt?)` in effectiveUnits.ts takes an optional prompt size.
- When a prompt size is given, it weighs the family by `ratesAt(f, prompt).in / PRICE.opus.in`, so Haiku above 100K uses its long rate. Otherwise it uses the old fixed weights.
- modelUnits has no production caller today (tests only), so nothing in the app changes.

### Verification (round 2)
- **Typecheck:** `typecheck:web`, `typecheck:test` and `typecheck:node` are clean after the rebase.
- **Lint:** 0 errors. The 443 warnings were there before. The touched files lint clean.
- **Focused tests:** 35 files, 776 tests passed. That covers messageRouter*, modelHome*, renderer messageRoute, tests/shared and headroomProxyModel.
- **Full suite after the rebase:** 31,997 passed, 7 failed, 72 skipped.
  - The failures are in 5 files: accountsChooserE2eMock, codeIngest, gitSafetyHarness, mainThreadHotPaths and worldGitHttps. They are real-git, PTY or timing tests and none of them touches the router.
  - Re-run alone, all 5 pass: 117 passed, 4 skipped.
- **Coverage, whole suite:** statements 99.3%, branches 98.59%, functions 98.99%, lines 99.64%.
- **Branch coverage of the touched files:**

  | File | Branches |
  |---|---|
  | messageRouter.ts | 98.2% |
  | effectiveUnits.ts | 100% |
  | renderer messageRoute.ts | 100% |
  | shared smartRoute.ts | 100% |
  | proxyMain.ts | 95.23% |

- **e2e soaks:** skipped, as in round 1. No e2e spec covers the router.

## Fix round 3

Commit **8415a44ab96dda4a9b33a7b5045b0248864d134f**, rebased onto origin/main 45c68e76 and pushed to refs/batch/opusfirst. The work was test-first: the new router tests failed against the round-2 router before the fix went in.

### R2-I1. A struggling subagent on a home pane
- **The flag.**
  - A home pane's subagent pick now carries `home: true` (`RoutePick.home`), and the `keep` answer carries it too.
  - The flag goes down the whole path:
    - index.ts `setAgentRoute`;
    - `setProxyAgentRoute(..., on, home)`, which adds `home: true` to the agent-route frame only when it is set;
    - the proxyMain handler;
    - modelRoute `setAgentRoute(..., on, home)`, which accepts only a literal `true`.
- **The terminal's own effort.**
  - modelRoute stores it on the main-conversation entry (`MainConv.effort`). The value is what the main request asks for, or that model's default when it names no effort.
  - It lives on `mains`, which has no eviction, so it is always there when a subagent is seen.
- **The ceiling.**
  - In planRequest, a home subagent's escalation ceiling is `lower(ESCALATE_CAP, main effort ?? base)`. When the main effort is unknown (a main on a model the router doesn't route), the subagent is not raised.
  - bumpEffort never lowers an effort, so this never sends a subagent below the effort it asked for.
  - Auto panes keep ESCALATE_CAP (xhigh).
- **Tests** (modelRouteEffort.test.ts, new describe "a struggling subagent (review R2-I1)"):

  | Case | Result |
  |---|---|
  | Conductor reviewer (Sonnet at medium) on a Sonnet home at high, four failing turns | ends at high, escalated 1 (not xhigh) |
  | The same with no effort written on the main | high (Sonnet's default) |
  | Home at medium | stays at medium, body unchanged |
  | Unrouted main (`claude-nova-1`) | no raise |
  | Auto pane | xhigh, escalated 2, as before |
  | setAgentRoute | marks only a literal `true` as home |

  - messageRouteWiring checks the frame. cov-main-index checks that index.ts passes `home: true` for a home pane's subagent.
  - The existing exact-match pick tests now expect `home: true`.
- **Docs:** the DOCUMENTATION.md Subagents line now says: "A subagent runs at the effort it asked for…; if its tool calls keep failing it gets more thought, up to your terminal's own effort, never more. An Auto pane's subagent may be given more, as far as xhigh." The Struggling line says the same.

### R2-M1. The chip when the session asks for a model cheaper than home
- routeFromHome sets `top`: the session's own ask when that is cheaper than home, otherwise home. A step down must be cheaper than `top`.
- If it isn't, `back()` reports the model that runs, with the home beside it, and sends no route to the proxy.
- Test: an Opus home, `/model haiku`, a sure Sonnet vote. The event is `model: 'haiku'`, `home: 'opus'`, `switched: false`, reason `same`, with no family sent to the proxy. With the session back on Opus, the same vote steps down to Sonnet.

### R2-M2. Why a message stays home
- `surelySimple` is replaced by `stayReason(label, confidence, home, top)`:

  | Situation | Reason |
  |---|---|
  | Not surely simple (keep, the top label, below 0.55, or a label above home) | `at-home` |
  | Home is the cheapest model | `nothing-cheaper` |
  | The label fits what runs | `same` (existing reason) |
  | Otherwise: the cheaper model it fits was refused | new reason `refused` |

- The first-message correction after the home is learned uses the same function.
- Renderer texts:
  - **nothing-cheaper:** "nothing is cheaper than the model this terminal started on, so it stays there"
  - **refused:** "the cheaper model it fits was refused by the API earlier in this terminal, so it stays on the model this terminal started on"
- Tests:
  - the refused step-down test now expects `refused`;
  - a Sonnet home with a sure Sonnet vote gives `same`;
  - a Haiku home still gives `nothing-cheaper`;
  - the renderer title test covers both texts.

### R2-M3. Docs: "a Sonnet home never sees Opus"
- The DOCUMENTATION.md line now reads: "The router never moves a message above home, its subagents included… The session itself can still ask for more (`opusplan`'s planning turns, a `/model` typed in it), and then runs on what it asked for; the pane header shows it."
- The "What you see" line said the router never moves such a message "up or down". It now says "never … up, nor names a step down that is not below what runs", and it describes the three stay reasons.

### R2-M4. The proxyMainBranches reset test
- The test now asserts `expect(r).toEqual({ error: 'aborted' })`. If `res.destroy()` were changed to `res.end()`, the client would get a whole 200 response and the test would fail.

### Verification (round 3)
- **Typecheck:** `typecheck:web`, `typecheck:test` and `typecheck:node` are clean.
- **Lint:** 0 errors. The 443 warnings were there before, and the touched files lint clean.
- **Focused tests after the rebase:** 39 files, 845 passed. They cover messageRouter*, modelHome*, modelRoute*, renderer messageRoute, messageRouteWiring, headroomProxyModel, proxyMainBranches and tests/shared.
- **Full suite with coverage:** 32,005 passed, 9 failed, 72 skipped.
  - The failures are in 4 files: accountsChooserE2eMock, codeIngest, gitSafetyHarness and worldGitHttps. These are real-git, PTY or timing tests that fail only inside the full suite. Re-run alone, all 4 pass: 99 passed, 4 skipped.
  - Whole-suite coverage: statements 99.33%, branches 98.66%, functions 98.99%, lines 99.66%.
- **Branch coverage of the touched files:**

  | File | Branches |
  |---|---|
  | messageRouter.ts | 97.98% |
  | modelRoute.ts | 99.23% |
  | proxyMain.ts | 95.24% |
  | proxySupervisor.ts | 98.45% |
  | renderer messageRoute.ts | 100% |
  | shared smartRoute.ts | 100% |

  - main index.ts is at 91.71% for the whole file (about 6,000 lines, mostly not router code; I did not measure a pre-round baseline). The one line changed here adds `pick?.home === true` to an existing `pick?.` line, and cov-main-index covers both a null pick and a home pick.
- **e2e soaks:** skipped. No e2e spec covers the router.

## Fix round 4

Commits 3ed33b58 and **73b76e54e1dee484e5d48e01d5e5afa05b52fb34**, on top of 8415a44a. origin/main is still at 45c68e76, so no rebase was needed. Both are pushed to refs/batch/opusfirst. The work was test-first: all six new tests failed before the fix.

- **R3-M1.** When the main switches to a model the router doesn't route, planRequest's early return now deletes the stored `effort` on the main entry. A home subagent is then not raised.
  - Tests cover both cases: a Sonnet-high main moving to `claude-nova-1` at low (no raise), and a non-main nova request (the effort is kept, so the raise is to high).
- **R3-M2.** The effort is stored only when `key > 0`. A body that wireCompress could not read (over 10M chars, or not JSON) no longer overwrites it.
  - Test: a key-0 Sonnet-medium request comes after a Sonnet-high main, and the struggling reviewer still goes to high.
- **R3-M3.**
  - proxyMain exports `applyRouteFrame(msg)`, which decodes `route` (with `down`) and `agent-route` (with `on` and `home`). The child handler calls it. There are three tests.
  - New messageRouterHome test: an Opus home whose session asks for Sonnet, on a big warm conversation, with a sure-Haiku message. decideSwitch keeps Sonnet. The event is `model: 'sonnet'`, `home: 'opus'`, `switched: false`, `switch-costs-more`, and no route is sent.
  - Fixing this also corrected `switched` on that path. It is now `s.current !== top` (was `!== home`), so a session's own cheaper ask that simply keeps running is not reported as a switch.
- **Mutations.** Each of these now fails a test:
  - `top` changed to `home` at the step-down check;
  - `r.down` or `r.home` dropped from applyRouteFrame;
  - the R3-M1 `if (main)` inverted;
  - `key > 0` changed to `>= 0`.
- **Checks.**
  - The three typechecks are clean. Lint has 0 errors, and the 443 warnings were there before.
  - Focused tests: 39 files, 852 passed.
  - Full suite with coverage: 32,014 passed and 6 failed. The failures are in accountsChooserE2eMock, codeIngest, mainThreadHotPaths and worldGitHttps, and all four pass alone (85 passed, 3 skipped).
  - Whole-suite coverage: statements 99.33%, branches 98.66%, functions 99%, lines 99.66%.
  - Branch coverage of the touched files:

    | File | Branches |
    |---|---|
    | messageRouter.ts | 97.98% |
    | modelRoute.ts | 99.23% |
    | proxyMain.ts | 95.36% (up from 95.24%) |
