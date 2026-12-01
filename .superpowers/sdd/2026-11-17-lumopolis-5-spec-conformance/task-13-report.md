# Task 13 report

Status: done. world_annotate gateway tool, world_read cards and plan.

- world_annotate (worldGatewayTransport.ts): cwd or designKey, same messages as world_read/world_propose. Always state observed; evidence kind person is rejected (PERSON_EVIDENCE_MESSAGE). Text capped 400, evidence 8 (annotations.ts caps; EVIDENCE_KINDS now exported). No evidence left after filtering gets a default transcriptStep evidence, because the annotation store requires at least one. "No part with that id." passes through; other failures give a clean message.
- Listed only via the gateway (lumopolis); no top-level MCP tool. Description under 300 chars, tested.
- evidencePath.ts: absolute inside root becomes relative; outside dropped; relative ".." escape throws. Existing files judged by real path only (a link inside the root that leads out counts as outside); nonexistent ones by written path. Case-insensitive on win32 through folderSafety.isInside.
- world_read cards/plan flags: host filterWorld builds cards (cardText.ts) and plan. plan comes from each proposal's stored reconcile (written by reconcilePlan at compile, incl. changed) plus removes; a hand-sketched proposal has all buildings as missing.
- cardText shares helpers with the HTML card through new shared/world/cardFacts.ts (status text, allBuildings/Edges, nodeName, notInDesign, runsIn); cards.ts now imports them. A test checks every claim of the HTML card appears in the text.
- Tests: 107 in the four touched suites, 1913 in the wider world and main-index run; world, cardFacts and cards.ts coverage 100/100/100/100. TSC and eslint clean.

Concern: plan reflects the last compile, not live; a design edited since shows after the next recompile.

## Fix round 1

- I1: evidence ref capped at 512 and excerpt at 400 (ellipsis) in annotations.ts cleanClaim, so the gateway and the pane IPC share it. Tests cover both caps, exact-length values, and that cardText and world_read echo only the capped values.
- I2: world_read with a designKey and plan:true is refused (DESIGN_PLAN_MESSAGE: plan applies to a project world). Test added. The earlier "hand-sketched proposal has all buildings missing" remark applies only to a project world's own proposals.
- Minors: plan proposals now carry planAt (time of the compile they reflect; absent for a proposal with no compile); world_annotate result reports dropped (evidence items outside the root); description unchanged and still under 300 chars (tested).
- Checks: 1917 tests across world plus main-index suites; world, cardFacts and cards.ts at 100/100/100/100; TSC and eslint clean.
