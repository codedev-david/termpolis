# Task 13 review (world_annotate, world_read cards and plan)

Scope note: the diff file was truncated by the tool viewer, so I read the changed sources directly (worldGatewayTransport.ts, worldHost.ts, evidencePath.ts, cardText.ts, cardFacts.ts, cards.ts, annotations.ts) and `git show 1d1531fb`. I did not re-run tests.

## Spec compliance

Verdict: spec compliant, with two items to flag.

- P2 holds: parseAnnotateArgs rejects kind `person` (worldGatewayTransport.ts parseAnnotateArgs), and the claim is built with `state: 'observed'` regardless of input. The input schema has no `state` field.
- Gateway only: listTools adds WORLD_ANNOTATE under `lumopolis`; no top-level MCP tool. Description is under 300 chars (tested).
- Evidence paths: evidencePath.ts handles absolute-inside to relative, outside dropped, `..` rejected, realpath compare via isInside (case-insensitive on win32), and a link that leads out of the root counts as outside.
- cwd or designKey, with world_read-style validation (usableCwd, checkDesignKey, same messages). Caps reuse MAX_ANNOTATION_TEXT and MAX_ANNOTATION_EVIDENCE.
- cardText shares helpers with the HTML card through shared/world/cardFacts.ts.
- Flag A (plan source): `plan` is not computed by calling Task 10's reconcilePlan. worldHost.proposalPlan reads the stored `p.reconcile`, which reconcilePlan wrote at compile (including `changed`). This honours the brief's wording ("Consumes PlanReconcile.changed") but not the "stateless reconcilePlan" ruling in the strict reading. See concern 1.
- Flag B (plan on a design key): see Important I1.

## Judgement on the implementer's concerns

1. Stale plan: this is a real staleness, and the report understates it. worldClient.read (worldClient.ts, `read`) does not recompile and does not call refreshIfStale; only `get` does. A design edited since the last compile will report old missing, changed and extra. It is not fabricated (it is the last compiled truth) but is unlabeled. Fix, cheap: include `planAt` (or the compile time) in each proposal entry so an agent can tell, or call refreshIfStale from the gateway read when plan:true. Minor to Important; I rate it Minor because the pane has the same lag and the background refresh covers the HEAD change.
2. Default transcriptStep evidence: not fabrication. The ref states the true provenance ("noted by an agent through world_annotate"), the state stays `observed`, and nothing implies a file or test. It is acceptable under the anti-goal. Two small weaknesses: the kind `transcriptStep` reads as a real transcript pointer in the UI, and the agent is not told which of its evidence items were dropped (the response returns only a count). Minor: return `dropped: n`.
3. Renderer sharing: sound. cardFacts.ts imports only types from `./types`, is pure and ES2020, and has no Node imports. cards.ts already imported from shared/world (types, reconcile), tsconfig.node.json includes src/shared, and tsconfig.web pulls shared files in by import. The implementer reports both TSC projects clean. The Node-only code (fs/promises, path) stays in main/world/evidencePath.ts and cardText.ts.

## Security

- Path traversal: handled. Relative `..` throws; absolute outside is dropped; symlink and junction escapes are judged by realpath; a nonexistent path is judged as written. Evidence refs are never read from disk, only normalised.
- id validation: any non-empty string is accepted and the host rejects unknown ids ("No part with that id."). Fine.
- designKey: checked against DESIGN_KEY_RE before use. Fine.
- cwd: goes through usableCwd and rootFor. Fine.
- Caps: text 400 (sliced), evidence count 8, annotations per item 20 (existing), world_read limit 100 and ids 200 bound the cards payload.

## Issues

### Important
- I1. Per-field size is uncapped: `ref` and `excerpt` of each evidence item have no length cap anywhere (parseAnnotateArgs; annotations.ts cleanClaim line 36 keeps `e.ref` and `e.excerpt` as given). An agent can store 8 x huge strings per claim, 20 claims per item, on any number of items. They persist to the annotation file, and cardText.ts line 15 and the `evidence` array in world_read echo them back into every other agent's context. Fix: cap ref (about 300) and excerpt (about 1000) in cleanClaim so the pane and the gateway share the cap, and add a test. The tool schema also lacks maxLength on ref and excerpt.
- I2. `world_read {designKey, plan:true}` is misleading. For a design world the buildings live in `doc.buildings`; `layers.plan` holds only the removals proposal (designPatch.ts removePart). proposalPlan then returns `missing: p.buildings.map(...)` = `[]` for that proposal, which reads as "nothing missing". The design-versus-built comparison exists only in the project world's linked proposal. Fix: reject or omit `plan` for a designKey read (or say so in the field description), and drop the "hand-sketched proposal has all buildings missing" claim in the report. A test covers a hand-sketched proposal with buildings, but no real design world.

### Minor
- M1. Prompt-injection surface: claim text and evidence from one agent are echoed to another through cards. They are labelled `[observed]` with their evidence, which is the right mitigation; consider a header line "agent notes" in the card. No change required.
- M2. Concern 1 and Concern 2 follow-ups above (planAt in the plan payload; `dropped` count).

## Strengths
- The trust rules (observed only, no person evidence) are enforced at the parser and again when the claim is built, so a schema bypass cannot reach `verified`.
- The realpath logic handles nonexistent files and win32 case deliberately, with injected deps for tests.
- Sharing cardFacts means the HTML and text cards cannot drift; a test checks every HTML claim appears in the text.

## Assessment

- Spec compliance: compliant (flags A and B above).
- Task quality: Needs fixes: I1 (uncapped ref and excerpt) and I2 (plan on a design key) before this ships to agents. Everything else is minor.
