# Lumopolis spec conformance audit

- Spec: `docs/superpowers/specs/2026-11-15-world-view-design.md` (314 lines, approved 2026-11-15, amended 2026-11-16)
- Code audited: `main` at `59551ad4`
- Date: 2026-11-16
- Method: every concrete requirement numbered with its spec line. Each was traced to code and test, and checked for real reachability in the UI (wired through preload/IPC, not just defined). The key negative findings were re-checked by hand: chip click, pane frame, honesty prompt, ask/design proxy env, `world_annotate`, the type schema, the git env, and main-thread graph build.

Status key: **I+T** = IMPLEMENTED+TESTED, **I-U** = IMPLEMENTED-UNTESTED, **PARTIAL**, **MISSING**, **DIVERGES**. Two more labels mark items outside 2.0: **SCOPED OUT** (the spec defers it: section 8 line 283, section 11 line 313, or section 5.12 line 220) and **WEBSITE PENDING** (the termpolis-web demo, not audited).

Path abbreviations: `tR` = `src/renderer/src/world/engine/threeRenderer.ts`, `cWV` = `src/renderer/src/world/engine/createWorldViewer.ts`, `sM` = `src/renderer/src/world/engine/sceneModel.ts`, `W/` = `src/renderer/src/components/World/`, `tw/` = `tests/renderer/world/`, `te/` = `tests/electron/`, `ts/` = `tests/shared/`.

## Counts

| Status | Count |
|---|---|
| IMPLEMENTED+TESTED | 62 |
| IMPLEMENTED-UNTESTED | 17 |
| PARTIAL | 35 |
| MISSING | 6 |
| DIVERGES | 6 |
| SCOPED OUT (spec) | 5 |
| WEBSITE PENDING | 8 |
| **Total** | **139** |

## Requirement table

| # | Spec line | Requirement | Status | Code | Test |
|---|---|---|---|---|---|
| 1 | 4 | Everything a person sees says "Lumopolis"; internal code keeps `world` | I+T | W/WorldToolbar.tsx:53, W/WorldView.tsx:403, src/renderer/src/components/CommandPalette/CommandPalette.tsx:41, Sidebar/Sidebar.tsx:203 | tw/AppWorld.test.tsx:103, tw/WorldView.test.tsx:372, e2e/world-view.spec.ts:232 |
| 2 | 33 | Lumopolis is a **pane beside terminals** rendering the current project | DIVERGES | W/worldPane.tsx:13-17 (`position: fixed`, zIndex 40, full window under the title bar), src/renderer/src/App.tsx:1231-1239 | e2e/world-view.spec.ts:232 | 
| 3 | 34, 157-158 | Detail cards for every building and connection (what it does, parts, tech, why, in/out, how often) | I+T | src/renderer/src/world/engine/cards.ts:45-91 | tw/cards.test.ts:20, e2e/world-view.spec.ts:256 |
| 4 | 35 | Built and proposed in one world; the difference is computed **and shown** | PARTIAL | src/shared/world/reconcile.ts:38-65, sM:91-93 | ts/worldReconcile.test.ts:60, e2e/lumopolis-sources.spec.ts:227 |
| 5 | 36 | Answers move the camera, highlight, play flows; every claim links to evidence | PARTIAL | W/useWorldAsk.ts:121, W/WorldAnswer.tsx:17-57 | tw/WorldAsk.test.tsx:109, e2e/world-ask.spec.ts:310 |
| 6 | 37, 148, 179 | Change by pointing ("Point out a change", draftProposal from conversation) | SCOPED OUT | src/shared/world/answerProtocol.ts:67-69 drops draftProposal (correct per 313) | ts/worldAnswerProtocol.test.ts:87 |
| 7 | 38, 184 | "What the agent just did", before/after snapshots, change tours, "Ask about this change" | SCOPED OUT | none (phase 3, line 283) | - |
| 8 | 39, 197 | Export world as one HTML file | SCOPED OUT | none (phase 5, line 283) | - |
| 9 | 40 | Public interactive demo on termpolis.com | WEBSITE PENDING | - | - |
| 10 | 50, 93 | Every claim has a state; guesses look different (fog **and dashed lines**) | PARTIAL | sM:53-63 (fog), sM:151 (dash only when proposed), cards.ts:19-24 | tw/sceneModel.test.ts:22, tw/cards.test.ts:20 |
| 11 | 51, 140 | Positions stable between visits and small changes | I+T | src/main/world/layout.ts:119-166, sM:104-110 | te/worldLayout.test.ts:59,67; tw/sceneModel.test.ts:88 |
| 12 | 52 | "Not a screensaver": every visual carries meaning | I-U | judgement item; every mark maps to data (sM) | none |
| 13 | 53 | Never adds typing lag or main-process stalls | PARTIAL | src/main/index.ts:2676-2678 (`buildCodeGraph` tree-sitter on main for an unindexed project), src/main/world/worldSettings.ts:40-41,62-63 (sync fs) | none (no perf guard) |
| 14 | 54 | Labelling and conversation token cost: cached, incremental **and visible** | MISSING | label cache exists (src/main/world/label.ts:396-423), but no token or cost figure anywhere in the UI | none |
| 15 | 55 | No "open a terminal and type a command"; real in-app UI | I+T | src/renderer/src/App.tsx:329-350, W/WorldView.tsx:341-346 | tw/AppWorld.test.tsx:171, e2e/lumopolis-sources.spec.ts:213 |
| 16 | 59, 124 | Compiler runs off main in a utility process | I+T | src/main/world/worldClient.ts:452, src/main/world/worldHost.ts:532 | te/worldClient.test.ts:95, te/worldHostImports.test.ts:76 |
| 17 | 59 | No synchronous file I/O or spawning on main in the world path | PARTIAL | worldSettings.ts:40-41,62-63 sync reads and writes; index.ts:2675 `graphSnapshot` sync; index.ts:2678 graph build on main | none |
| 18 | 60 | EDR-clean compiler; `endpointActivityGuard` CI gate covers world code | I+T | worldHost.ts:118-174 | te/endpointActivityGuard.test.ts:36 |
| 19 | 61, 188 | World tools only through the gateway route, not new top-level MCP tools | I+T | src/main/world/worldGatewayTransport.ts:240, src/main/mcpGateway/index.ts:92-106 | te/mcpGateway.test.ts:459, te/worldGatewayTransport.test.ts:51 |
| 20 | 62 | Renderer target ES2020 (no `.at()`) | I+T | tsconfig.web.json:16-18; no `.at(` under any world folder | renderer typecheck |
| 21 | 63 | `three` added with the lockfile committed | I-U | package.json:212,229; package-lock.json:4607,10280 (0.160.0) | none (config fact) |
| 22 | 64, 138, 171 | All AI requests (labelling, ask, design) go through the Headroom token proxy | PARTIAL | labelling only: index.ts:2617-2620 (`claudeLaunchEnv`). Ask and design use `deliverSecondOpinion` with plain `process.env` (index.ts:3881-3885) | none for the proxy env |
| 23 | 65, 306 | A setting turns AI labelling off, giving an unlabelled world; no agent installed gives an unlabelled world | I+T | W/../SettingsPane/LumopolisSettings.tsx:43-66, index.ts:2621, worldHost.ts:334-357 | tests/components/LumopolisSettings.test.tsx:16, te/worldClient.test.ts:361, te/worldLabel.test.ts:239 |
| 24 | 66 | Repo coverage gate 97/96/95/96; e2e blocking and sharded | I+T | vitest.config.ts thresholds | CI |
| 25 | 83 | District = hexagonal platform with name and subtitle | I-U | tR:472-491, cWV:295-300 | tw/createWorldViewer.test.ts:629 (subtitle text only) |
| 26 | 84 | Building per service or component | I+T | sM:112-119 | tw/sceneModel.test.ts:67 |
| 27 | 85 | Floors stack in pipeline order, bottom to top | I-U | tR:544-570 | tw/sceneModel.test.ts:82 (count only) |
| 28 | 86 | Externals as floating orbs | I-U | tR:607-628, sM:120 | tw/sceneModel.test.ts:67 (placement only) |
| 29 | 87 | Conduit = curved line | I+T | sM:145-148, tR:636-643 | tw/sceneModel.test.ts:133 |
| 30 | 88 | Packets: shape and colour by cargo type, **with a legend** | PARTIAL | tR:373-378, 660-671; W/WorldLegend.tsx:66-77 shows colours only, no shapes | tw/WorldLegend.test.tsx:10 |
| 31 | 89 | Built = solid | I+T | sM:61-66, tR:530-570 | tw/sceneModel.test.ts:13 |
| 32 | 90 | Proposed = pulsing wireframe; dashed conduits | I+T | sM:62,151; tR:548, 644-651, 1370 | tw/sceneModel.test.ts:51, e2e/lumopolis-sources.spec.ts:201 |
| 33 | 91 | Verified = green ring rotating above the building | I-U | sM:65, tR:591-599, 1352 | tw/sceneModel.test.ts:13 (flag only) |
| 34 | 92 | Built without tests = amber edges | I+T | sM:64, tR:542 | tw/sceneModel.test.ts:13 |
| 35 | 93 | Uncertain or unknown = fog; dashed lines | PARTIAL | fog sM:53-58; inferred or uncertain edges are never dashed (sM:151), yet W/WorldLegend.tsx:87 says "Dashed: planned or a guess" | tw/sceneModel.test.ts:22 |
| 36 | 94, 161 | Process shell, translucent, coloured by process, optional layer | I+T | sM:116, tR:514-528 | e2e/world-view.spec.ts:288 |
| 37 | 96 | Bloom | I-U | tR:292-300 (only at the high quality setting) | none |
| 38 | 96 | Exponential fog | I+T | tR:392-393, viewMath.ts:19-21 | tw/viewMath.test.ts:21 |
| 39 | 96 | Starfield and drifting dust parallax | I-U | tR:306-357 (dust only at the high quality setting) | none |
| 40 | 96 | Light pooling on platforms | I-U | tR:482-484 | none |
| 41 | 96 | Eased camera flights | I-U | tR:837-850 | tw/createWorldViewer.test.ts:505 (mocked renderer) |
| 42 | 96, 160 | Double-click explodes a building floor by floor, with work flowing up | I-U | cWV:348-358, tR:571-590, 1332-1350 | tw/createWorldViewer.test.ts:488 (mocked); no e2e double-click |
| 43 | 96 | Flow pulses | I+T | cWV:442-448, tR:1027-1045 | tw/createWorldViewer.test.ts:654 |
| 44 | 96 | Three themes: Neon, Blueprint, Glass | I+T | themes.ts:17-21, W/WorldToolbar.tsx:68-76 | tw/WorldView.test.tsx:212, e2e/world-visual.spec.ts:526 |
| 45 | 96 | Respects reduced motion | PARTIAL | cWV:105-114 covers flights, packets, dust and auto-rotate; ring spin (tR:1352), fog drift (1362-1368), wireframe pulse (1370) and selection ring (1372) still animate | tw/createWorldViewer.test.ts:258, e2e/world-engine.spec.ts:110 |
| 46 | 100 | Versioned JSON per project in per-user data, keyed by the code-graph project key | I+T | src/main/world/worldStore.ts:13-17,47 | te/worldStore.test.ts:51,86 |
| 47 | 103-115 | WorldDoc schema as written | DIVERGES | src/shared/world/types.ts:13-20,39: no `claims[]` on Building or WorldEdge (uses how/why arrays), `twoWay` instead of `direction`, no `layers.built` (built items at top level), BuildStatus `built` where the spec says `observed` | ts/worldValidate.test.ts:15 |
| 48 | 116-117 | Claim and Evidence types | I+T | types.ts:5-9 | te/worldLabel.test.ts:94 |
| 49 | 120 | Every card sentence is a Claim; inferred marked; mostly-inferred gets fog; "verified" = linked test passed or a person confirmed | PARTIAL | cards.ts:19-24 tags inferred; but no claim is ever produced as `observed` or `verified` (label.ts:209-225 forces `inferred`), there is no person-confirm path, and cards show no evidence | tw/cards.test.ts:20 |
| 50 | 124, 141 | Every compiler stage cached and incremental | PARTIAL | only labelling is cached (label.ts:396-423); structure, detectors and grouping re-run in full (compile.ts:337-355) | te/worldCompile.test.ts:253 |
| 51 | 126 | Structure stage: code graph plus directory tree | I+T | index.ts:2674-2686, compile.ts:337-355 | te/worldCompile.test.ts:104 |
| 52 | 128 | Detector: Electron IPC | I+T | src/main/world/detectors/ipc.ts:4-20 | te/worldDetectors.test.ts:34 |
| 53 | 129 | Detector: MessagePort, `utilityProcess.fork`, Worker | PARTIAL | detectors/processes.ts:8-9,15-16; no MessagePort detector | te/worldDetectors.test.ts:55,71 |
| 54 | 130 | Detector: child process spawns | PARTIAL | detectors/processes.ts:10 covers spawn, spawnSync and execFile; misses exec, execSync and `child_process.fork` | te/worldDetectors.test.ts:76 |
| 55 | 131 | Detector: local and outbound HTTP | I+T | detectors/http.ts:4-10 | te/worldDetectors.test.ts:106 |
| 56 | 132 | Detector: env-var hand-offs | I+T | detectors/env.ts:7-47 | te/worldDetectors.test.ts:125 |
| 57 | 133 | Detector: file watchers | I+T | detectors/watch.ts:4-7 | te/worldDetectors.test.ts:190 |
| 58 | 134 | Detector: MCP servers and clients | I+T | detectors/mcp.ts:6-12 (clients only through `mcpServers` config) | te/worldDetectors.test.ts:171 |
| 59 | 136 | Detectors are a pluggable list | I+T | detectors/index.ts:21-40 | te/worldDetectors.test.ts:28 |
| 60 | 137 | Grouping by directories, import density and boundaries; AI renames and merges stay `inferred` | PARTIAL | group.ts:1-25,442; AI renames applied as plain names (label.ts:289-294); no merge suggestions | te/worldGroup.test.ts:256 |
| 61 | 138, 306 | Labelling with the default headless agent's cheapest model, from bounded excerpts (signatures, comments, docs, commits, memory decisions) | PARTIAL | hard-wired to Claude Haiku (index.ts:2654-2661); excerpts are file heads and boundary lines only, with no commits, docs or memory (label.ts:79-112) | te/worldLabel.test.ts:513 |
| 62 | 138 | Every labelled output cites evidence ids; uncited sentences dropped | PARTIAL | how/why need citations (label.ts:209-225); names, subtitles, techLabel, rate, cargo, stack and glossary are accepted uncited (label.ts:244-301) | te/worldLabel.test.ts:119 |
| 63 | 138 | Labels cached by content hash; only changed parts re-labelled | I+T | label.ts:396-423, compile.ts:148-188 | te/worldLabel.test.ts:84,358 |
| 64 | 139, 307 | Status from existing results only: Vitest/Jest JSON, JUnit XML, transcript runs, CI via `gh`; never runs tests | PARTIAL | testStatus.ts:22-28,265-311: JSON and JUnit work; the transcript parser exists but `transcriptRuns` is never passed; no `gh` source | te/worldTestStatus.test.ts:35,351 |
| 65 | 307 | No results gives amber "no test results yet", never green | PARTIAL | amber `gap` is correct (testStatus.ts:309), but the card copy reads "Built · no tests" (cards.ts:10); the spec wording is absent | te/worldTestStatus.test.ts:376 |
| 66 | 140 | Seeded stable layout; free slots next to neighbours; re-layout only on request (reachable) | I+T | layout.ts:119-166, W/WorldToolbar.tsx:104-111, W/WorldView.tsx:459-475 | te/worldLayout.test.ts:59, te/worldHost.test.ts:418 |
| 67 | 141 | Watcher-driven updates recompile only the affected buildings, debounced | PARTIAL | debounced 1500 ms (index.ts:2692-2703) but the whole world is rebuilt; only labelling is per building (compile.ts:456-500) | te/worldCompile.test.ts:580 |
| 68 | 143 | Acceptance: Termpolis repo recovers the prototype's buildings **and main connections** | PARTIAL | all 9 buildings asserted; only 3 connections (IPC, memory-host fork, proxy); gateway, code graph, swarm and remote bridge links not asserted | te/worldAcceptance.test.ts:170-233 |
| 69 | 147 | Proposal = overlay; its claims start `proposed` | I+T | src/main/world/planOverlay.ts:29-103, designPatch.ts:195,215 | te/worldPlanOverlay.test.ts:40 |
| 70 | 148, 217 | Agents write proposals through gateway tools | I+T | worldGatewayTransport.ts:92-108,203-236 | te/worldGatewayTransport.test.ts:276 |
| 71 | 149 | Plan vs built: new = wireframe, **changed = wireframe outline around solid**, **removed = fading**, done = solid | PARTIAL | new and done work (sM:91-93,117); changed only gets a glow pulse (changeAnimation.ts:81-92); removed plan items do not fade | ts/worldDiff.test.ts:20, e2e/lumopolis-sources.spec.ts:227 |
| 72 | 150, 220 | Imagine→Approve→Build→Observe→Verify; approval into swarm worktrees; Evolve archive | SCOPED OUT | none; nothing half-shipped in the UI (W/BuildItDialog.tsx:79-85) | - |
| 73 | 156 | Hover a building: highlight its connections, dim the rest, show connection labels | I+T | cWV:221-229,359-376, tR:788-815, interaction.ts:13-32 | tw/createWorldViewer.test.ts:542, e2e/world-visual.spec.ts:550 |
| 74 | 157 | Click a building: card with status, process, what it does, parts, chips, why, in, out | I+T | cards.ts:45-72 | e2e/world-visual.spec.ts:558 |
| 75 | 158 | Click a connection **or its label**: connection card | I+T | cWV:146, tR:655-681, cards.ts:74-91 | e2e/world-visual.spec.ts:583,627 |
| 76 | 159 | Click a technology chip: plain-English explanation, with every use lit up | PARTIAL | techCard and usesTech exist (cards.ts:94-112), but W/WorldCard.tsx:47 only handles `[data-node],[data-edge]`, so **clicking a chip does nothing**; reachable only through an agent `openCard`; the glossary otherwise appears only as a hover title | tw/cards.test.ts:108 (function only) |
| 77 | 160 | Double-click explode with work flowing up the floors | I-U | see #42 | none in e2e |
| 78 | 161 | Layer: job or technology labels | I+T | W/WorldToolbar.tsx:36-37, cWV:280 | tw/WorldView.test.tsx:186 |
| 79 | 161 | Layer: what runs where | I+T | W/WorldToolbar.tsx:39, tR:514-528 | e2e/world-view.spec.ts:288 |
| 80 | 161 | Layer: label every line | I-U | W/WorldToolbar.tsx:40, tR:1255-1285 | tw/WorldView.test.tsx:186 (toggle only) |
| 81 | 161 | Layer: planned parts on or off | I+T | W/WorldToolbar.tsx:41, sM:91-94 | tw/sceneModel.test.ts:197, e2e/lumopolis-sources.spec.ts:200 |
| 82 | 161 | Layer: proposal selector | MISSING | no control in W/WorldToolbar.tsx; proposals revealed only by a draftProposal action (cWV:467-478) | none |
| 83 | 161 | Layer: before/after | SCOPED OUT | none; needs the 5.7 snapshots (phase 3, line 283) | - |
| 84 | 162 | Generated tours: "how the technology fits together" and "follow a request" | I+T | src/main/world/compile.ts:307-320, W/WorldToolbar.tsx:77-90 | te/worldCompile.test.ts:167, e2e/world-view.spec.ts:304 |
| 85 | 162 | Journeys made up on the spot by the conversation | I+T | cWV:452-466, W/useWorldAsk.ts:68 | tw/useWorldAsk.test.ts:58,232 |
| 86 | 163 | Orbit and zoom | I-U | tR:277-286 (OrbitControls) | none |
| 87 | 163 | WASD/QE flight | I-U | tR:1177-1192, 1311-1323 | none |
| 88 | 163 | Esc to the overview | I+T | cWV:408-417, W/WorldView.tsx:364-384 | tw/createWorldViewer.test.ts:280, e2e/world-engine.spec.ts:77 |
| 89 | 163 | Bookmarks | MISSING | no bookmark code anywhere in the engine or the pane | none |
| 90 | 164 | Semantic zoom: districts far, buildings middle, floors and labels close | PARTIAL | only the name-label budget scales with distance (viewMath.ts:189-193); geometry is the same at every distance; floor labels only when exploded | tw/viewMath.test.ts:181 |
| 91 | 164 | Instancing and level of detail for large repositories | MISSING | every floor is its own BoxGeometry (tR:530-570); no instancing, no geometry LOD | none |
| 92 | 165 | 2D **map** fallback without WebGL **and for accessibility** | PARTIAL | fallback2d.ts:10-25 is a list, not a map; it appears only automatically (W/WorldView.tsx:87,435), with no manual accessibility switch; the heading shows the hashed `projectKey` (fallback2d.ts:23) | tw/WorldView.test.tsx:321 |
| 93 | 169 | Chat bar inside Lumopolis, text | I+T | W/WorldAsk.tsx:155-163 | tw/WorldAsk.test.tsx:86, e2e/world-ask.spec.ts:256 |
| 94 | 169 | Voice: existing `useVoiceInput` **tap-or-hold** reused as-is; transcript goes to the world | PARTIAL | mic tap only, hold-to-talk not wired (W/WorldAsk.tsx:52,164-174); the hook gained an `onTranscript` sink (src/renderer/src/hooks/useVoiceInput.ts:42-46) | tw/WorldAsk.test.tsx:286,315 |
| 95 | 170 | Question carries selection, camera region, **active proposal**, evidence, capped by a **token** budget | PARTIAL | selection, region and evidence are sent; no active proposal; cap is 12,000 characters (askContext.ts:8,132-159) | te/worldAskContext.test.ts:26,40 |
| 96 | 171, 305 | Hidden read-only one-shot via headlessExec, **primed with the project primer**, deadline, **user's default agent and model**, **through the proxy**, summary carried | DIVERGES | askRunner.ts:87-90 and index.ts:2704-2708: no primer (deliberate comment), always Claude with no model, no proxy env; the 90 s deadline and summary are correct | te/worldAskRunner.test.ts:31,121 |
| 97 | 172-175 | Answer protocol: text plus focus, highlight, flow, tour and openCard | I+T | answerProtocol.ts:6-11,34-71, actionQueue.ts:16 (also adds `reset`) | ts/worldAnswerProtocol.test.ts:15,50-78, e2e/world-ask.spec.ts:256 |
| 98 | 313 | draftProposal not offered in the app in 2.0 | I+T | answerProtocol.ts:67-69 | ts/worldAnswerProtocol.test.ts:87 |
| 99 | 177 | Pane carries out actions **as the text appears** | PARTIAL | no streaming: actions play 700 ms apart after the whole answer arrives (W/useWorldAsk.ts:121) | tw/useWorldAsk.test.ts:232 |
| 100 | 177 | Each claim in an answer links to evidence **and to world items** | PARTIAL | evidence chips exist (W/WorldAnswer.tsx:17-57); a chip links to a part only when its ref happens to be a part id | tw/WorldAsk.test.tsx:217,256, e2e/world-ask.spec.ts:310 |
| 101 | 178 | Honesty rule: unsupported answers say so explicitly; related items stay fogged | MISSING | ROLE (askContext.ts:13) and ANSWER_PROTOCOL (answerProtocol.ts:6-11) contain no such instruction; fog never reacts to an answer | none |
| 102 | 180, 270 | Spoken answers via `speechSynthesis`, off by default, text always shown | I+T | W/WorldAsk.tsx:60-86, LumopolisSettings.tsx:69-90 | tw/WorldAsk.test.tsx:348, tests/components/LumopolisSettings.test.tsx:91 |
| 103 | 191 | `world_read`: items, cards, evidence, plan vs built, by region or ids | PARTIAL | worldGatewayTransport.ts:76-90,188-201 return districts, buildings, edges and evidence only; no cards, no plan-vs-built, no plan items | te/worldGatewayTransport.test.ts:71 |
| 104 | 190 | `world_propose`: create or update a proposal overlay | I+T | worldGatewayTransport.ts:92-108,203-236 (writes a linked design that compile overlays) | te/worldGatewayTransport.test.ts:276,390 |
| 105 | 191 | `world_annotate`: attach a claim with evidence to an item | MISSING | not anywhere in `src`; callTool knows two tools (worldGatewayTransport.ts:242-246) | none |
| 106 | 299 | World tools are a built-in trusted provider that skips the "ask" policy | I+T | src/main/mcpGatewayRuntime.ts:119-165, index.ts:2756 | te/mcpGateway.test.ts:459 |
| 107 | 304 | One line in the project primer about `gateway_call` world_* | I+T | src/main/contextPrimer.ts:98-103,587; index.ts:2743-2746 | te/contextPrimer.test.ts:53,72 |
| 108 | 201 | Website: standalone page with cards, chips, tours, layers, themes, double-click | WEBSITE PENDING | - | - |
| 109 | 202 | Website: prototype data reviewed vs code; later the compiler's own export | WEBSITE PENDING | - | - |
| 110 | 203 | Website: scripted Ask bar, demo label, download link, wireframe proposal question | WEBSITE PENDING | (`draftProposal` handled in cWV:467-478 for the demo) | - |
| 111 | 205 | Website: `lumopolis.html`, linked from the hero and nav, lean homepage teaser | WEBSITE PENDING | - | - |
| 112 | 206 | Website: Three.js vendored at a pinned version | WEBSITE PENDING | - | - |
| 113 | 207-209 | Website: phones (touch, pinch, reduced tier, fallback), poster first, no extra tracking | WEBSITE PENDING | - | - |
| 114 | 210, 314 | Website goes live with 2.0 | WEBSITE PENDING | - | - |
| 115 | 216 | Three ways in: this project, any folder, git URL (from the home) | I+T | W/WorldHome.tsx:55-87, src/main/world/ipc.ts:279-322 | tw/WorldHome.test.tsx:87,153,188,210, e2e/lumopolis-sources.spec.ts:163 |
| 116 | 216 | URL cloned read-only and shallow into Termpolis data, indexed and compiled | I+T | src/main/world/gitSource.ts:44-58,222-224 (`--depth 1 --filter=blob:none`, `<userData>/world/repos/<hash>`) | te/worldGitSource.test.ts:113, te/worldIpcSources.test.ts:58 |
| 117 | 216 | https and ssh only; **git asks for nothing interactively**; no `file://` or `ext::` | PARTIAL | gitSource.ts:41 and 248-253 set `protocol.file.allow=never`, `GIT_ALLOW_PROTOCOL=https:ssh` and `GIT_TERMINAL_PROMPT=0`, but nothing stops a credential-manager GUI prompt (no `GCM_INTERACTIVE=never` / `credential.interactive=false`) | te/worldGitSource.test.ts:103,132 |
| 118 | 216 | Termpolis never reads credentials itself; private repos use the user's git setup | I+T | no credential reads in world code; git's own helper is inherited (gitSource.ts:248) | te/endpointActivityGuard.test.ts:36 |
| 119 | 217 | Design something new by voice or text; agent drafts a design world; all wireframe, claims `proposed` | I+T | W/DesignStart.tsx:24-79, src/main/world/designer.ts:225-235, designPatch.ts:195,215 | te/worldDesigner.test.ts:62, e2e/lumopolis-sources.spec.ts:187 |
| 120 | 217 | Refine by conversation; design patch applied on screen | I+T | W/useWorldAsk.ts:89-103, designer.ts:237-247 | tw/useWorldAsk.test.ts:281, e2e/lumopolis-sources.spec.ts:204 |
| 121 | 217 | Agents in terminals write the same designs through `world_propose` | I+T | worldGatewayTransport.ts:92-108, contextPrimer.ts:103 | te/worldGatewayTransport.test.ts:276 |
| 122 | 218 | Build it: **the default agent** in a new terminal in a chosen empty folder, reading the design through `world_read` | DIVERGES | W/BuildItDialog.tsx:28-39 offers Claude Code profiles only and preselects the first one, not the user's default agent; empty-folder confirm and the `world_read` prompt are correct (ipc.ts:366-400) | te/worldIpcSources.test.ts:168,185, e2e/lumopolis-sources.spec.ts:213 |
| 123 | 218 | The folder's world carries the design as its plan layer | I+T | index.ts:2648-2652,2680-2684, planOverlay.ts:29-103 | te/worldCompile.test.ts:478 |
| 124 | 218 | As files appear the compiler runs; planned buildings rise and turn solid when matched | I+T | index.ts:2692-2703, diff.ts:13, changeAnimation.ts | e2e/lumopolis-sources.spec.ts:224-237 |
| 125 | 218 | New or changed buildings pulse briefly after every recompile | I+T | cWV:522-544, changeAnimation.ts:81-110, diff.ts:51 | tw/createWorldViewer.test.ts:903, e2e/world-engine.spec.ts:116 |
| 126 | 220 | Lumopolis home lists the choices and recent worlds | I+T | W/WorldHome.tsx:111-146, ipc.ts:334-353 | tw/WorldHome.test.tsx:87,109, e2e/lumopolis-sources.spec.ts:191 |
| 127 | 220 | Toolbar switcher moves between worlds | I+T | W/WorldSwitcher.tsx:14-35, W/WorldView.tsx:421 | tw/WorldViewSources.test.tsx:107, e2e/lumopolis-sources.spec.ts:188 |
| 128 | 245 | `runtimeNames` filled from code (OpenTelemetry names, **deployment manifests**) and **editable by hand** | PARTIAL | OpenTelemetry names only (compile.ts:76-78,104-107,412-419); no manifests; no edit path in the UI or the patch ops | te/worldCompile.test.ts:195 |
| 129 | 246 | `live` layer reserved in the doc | I-U | types.ts:39 (`live?: unknown`) | none (type only) |
| 130 | 247 | Renderer drives line width, colour and building heat from data | PARTIAL | width from a text match on `rate` into 3 fixed widths, colour from cargo (sM:41-45,68-79); no building heat; the `live` override is never fed | tw/sceneModel.test.ts:141,155,161 |
| 131 | 248 | Evidence kinds can grow (`trace`, `metric`, `log`, `deploy`) | I+T | types.ts:6-7 | ts/worldValidate.test.ts:15 |
| 132 | 65 | Rendering fully local; only evidence and summaries leave, through the agent | I-U | renderer has no network calls; labelling and ask send bounded excerpts | none |
| 133 | 285, 309 | 100% per-folder coverage for src/shared/world, src/main/world and the engine; **only the one Three.js drawing file** excluded | DIVERGES | vitest.config.ts:164-167 set 100%, but 123-126 exclude **two** engine files (`threeRenderer.ts` and `createWorldViewer.ts`), plus a c8-ignore block around the utilityProcess fork (worldClient.ts:440-467) | coverage config |
| 134 | 309 | The Three.js wrapper is covered by e2e screenshots and interaction tests | PARTIAL | e2e covers drawing, click, hover, line card, Esc, toast, themes and pixel levels; never explode, WASD/QE, rings, packets, dust, bloom or orbit | e2e/world-engine.spec.ts:61-136, e2e/world-visual.spec.ts:505-640 |
| 135 | 308 | Worlds keyable by a named workspace (`design:<id>`) | I+T | designer.ts:66 | te/worldDesigner.test.ts:62 |
| 136 | 308 | A plan-only world = a world with an **empty built layer** | DIVERGES | design worlds store planned parts as top-level `proposed` buildings with `layers.plan` empty (designPatch.ts:122-129), the reverse of the spec's model; looks the same on screen | ts/worldDesignPatch.test.ts:48 |
| 137 | 307 | The compiler never runs tests itself | I+T | testStatus.ts reads files only | te/worldTestStatus.test.ts:35 |
| 138 | 34, 159 | Plain-English technology glossary shown with the cards | PARTIAL | glossary only as a chip `title` tooltip (cards.ts:27); the glossary card is unreachable by click (see #76) | tw/cards.test.ts:35 |
| 139 | 157-158 | Card sentences show their state and link to evidence | PARTIAL | only the `inferred` tag (cards.ts:19-24); no evidence links and no proposed or verified state on cards | tw/cards.test.ts:20,31 |

## Gaps, most visible to a user first

1. **#2 DIVERGES: not a pane beside terminals.** Lumopolis is a full-window overlay (`W/worldPane.tsx:13-17`, fixed, zIndex 40) that covers every terminal. The spec says "a Lumopolis pane in Termpolis, beside terminals".
2. **#76, #138 PARTIAL: technology chips are dead.** Clicking a chip on any card does nothing (`W/WorldCard.tsx:47` ignores `data-tech`). The glossary card and the "every place it's used lit up" view can only be reached through an agent's `openCard`.
3. **#89 MISSING: bookmarks.** There is no save or recall of camera views.
4. **#101 MISSING: honesty rule.** The ask prompt never tells the agent to say when the evidence doesn't support an answer, and fog never responds to an answer. This is the spec's first anti-goal ("a confident, pretty lie").
5. **#14 MISSING: token cost not visible.** No token or cost figure for labelling or conversation anywhere (spec anti-goal, line 54).
6. **#99, #100, #5 PARTIAL: answers don't play while being read.** Actions start only after the whole answer arrives, and evidence chips link to world items only by accident of ref format.
7. **#122, #96, #22, #61 DIVERGES/PARTIAL: Claude only, and ask/design skip the proxy and primer.** Build it offers only Claude profiles and preselects the first, not the default agent. Ask and design runs get no primer, no model choice and no Headroom proxy env (`index.ts:2704-2708`, `3881-3885`). Labelling is hard-wired to Haiku.
8. **#71, #4 PARTIAL: plan vs built visuals incomplete.** A changed part gets a glow pulse instead of a wireframe outline around the solid building, and removed plan items don't fade.
9. **#82 MISSING: proposal selector layer.** Impact is low in 2.0, since each folder has at most one linked design.
10. **#30, #35, #10 PARTIAL: legend inaccuracies.** The packet legend shows colours but not shapes. The legend says "Dashed: planned or a guess", yet inferred or uncertain lines are never dashed.
11. **#45 PARTIAL: reduced motion.** Ring spin, fog drift, wireframe pulsing and the selection ring keep animating.
12. **#90, #91 PARTIAL/MISSING: semantic zoom and instancing/LOD.** Only label budgets change with distance. Nothing is instanced, so large repositories may stutter.
13. **#92 PARTIAL: 2D fallback.** It is a list, not a map, appears only when WebGL is missing (no accessibility switch), and its heading shows the hashed project key.
14. **#94 PARTIAL: voice.** Tap only; the hold-to-talk half of "tap-or-hold" isn't wired.
15. **#139, #49 PARTIAL: cards don't show evidence or claim states** beyond an "inferred" tag. No claim ever becomes `observed` or `verified`, and there is no person-confirm path.
16. **#65 PARTIAL: status copy.** It reads "Built · no tests" where the spec says "no test results yet".
17. **#95 PARTIAL: ask context.** No active proposal is sent, and the cap is 12,000 characters rather than a token budget.
18. **#117 PARTIAL: clone can still prompt.** Nothing disables a credential-manager GUI prompt for private https URLs. On this monitored laptop that is also an EDR-alert risk, because git would invoke the OS credential store under Termpolis.
19. **#105, #103 MISSING/PARTIAL: gateway tools.** `world_annotate` does not exist, and `world_read` returns no cards and no plan vs built.
20. **#13, #17 PARTIAL: main-thread work.** For an unindexed project, the tree-sitter code-graph build runs on main inside the world path (`index.ts:2678`). `worldSettings.ts` uses sync fs on main.
21. **#50, #67 PARTIAL: incremental compile.** Every run re-reads, re-detects and re-groups the whole project; only labelling is incremental.
22. **#64 PARTIAL: test result sources.** Transcript test runs are parsed but never wired in, and there is no `gh` CI source.
23. **#60, #62, #61 PARTIAL: labelling honesty.** AI renames aren't marked `inferred`. Names, subtitles, chips, rate and glossary are accepted without citations. Excerpts omit commits, docs and memory decisions.
24. **#53, #54 PARTIAL: detectors.** No MessagePort detector, and no exec, execSync or `child_process.fork` detection.
25. **#68 PARTIAL: acceptance test.** Only 3 of the prototype's main connections are asserted.
26. **#128, #130 PARTIAL: section 5.11 slot-ins.** `runtimeNames` comes only from OpenTelemetry names and cannot be edited by hand. There is no data-driven building heat, and line width is a 3-step text match.
27. **#47, #136 DIVERGES (internal): schema.** No `claims[]` on buildings or edges, `twoWay` instead of `direction`, no `layers.built`, `built` instead of `observed`, and design worlds store plan items as built-layer `proposed` buildings.
28. **#133 DIVERGES (internal): coverage exclusion.** Two engine files are excluded from coverage (`createWorldViewer.ts` as well as `threeRenderer.ts`), not "the one Three.js drawing file".
29. **IMPLEMENTED-UNTESTED (visible features with no test of the drawn result):** #42/#77 double-click explode, #86 orbit/zoom, #87 WASD/QE, #33 rotating green ring, #37 bloom, #39 starfield and dust, #40 light pooling, #41 eased flights, #25 hexagonal district platforms, #27 floor order, #28 orbs, #80 label every line (#134 is the umbrella). Also #12, #21, #129 and #132, which are judgement, config or type facts.
