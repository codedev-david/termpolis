# OPENDIFF: the world draws differently on its second open

## The bug
Opening the same world twice in one app session gives two different pictures. Found by DRAG's parity work.
- **High:** deterministic on ubuntu and Windows. **Flat:** intermittent (4,274 px).
- **Where it differs:** a top-left wedge where the grid's far edge differs, as if the second open has a different-size grid plane; and the cyan sparkle points sit in different places. Buildings and bloom are identical.
- **Evidence:** crops and heat maps in `C:\Users\DAVIDE~1\AppData\Local\Temp\claude\6c3e0b63df8cb4f2\2d385b1e-c982-489e-adab-7c6d3bb12ac5\scratchpad\drag\opendiff\`; DRAG's notes in `...\scratchpad\drag\report-notes.txt` (same parent folder). Read both first.

## Leads (unproven: prove or kill each with evidence)
1. `threeRenderer.ts:1481`: `gridSize` comes from `overviewDist` after the FIRST `fitOverview` (:1472), which runs before the district labels are built and measured (second fit at :1492). If label widths are cached across opens (`districtLabel(id)?.w`), the first fit differs between open 1 and open 2.
2. `fitOverview` (:1383) carries state from the previous open: `overviewDir(..., portrait)` takes the last `portrait`, and `turned` persists. A hysteresis that leaks across opens would change `overviewDist`.
3. Sparkles: find which points these are (stars :807, dust :844, fog sprites :1134 all use `Math.random`; check whether the e2e seeds it and what consumes extra draws on the second open). Two opens of one world must place them identically; if randomness is intended, it must be seeded per open, not per session.

The right fix makes a draw a pure function of (model, text, viewport, theme): no state from a previous open changes the picture. Fix the root cause; don't paper over it by re-running fitOverview or by loosening any tolerance.

## Red
A deterministic test that opens the same world twice in one session and fails on the difference, for each cause you confirm (unit pins in tests/renderer/world/ where possible, plus the e2e parity row at tolerance 0 on all 3 OSes). Pin only what passes at base.

## Gates (standard)
- red, then green on 3 OSes, at tolerance 0;
- mutants per fix: 0 survived, 0 invalid, 0 unexpected (quote `unexpected`; equivalent controls use `"expect": "survive"`); a kill counts only where the green had 0 failures on that OS;
- coverage, then `node .github/scripts/changedcov.cjs <json> <base> <head>` unmodified, base = `git merge-base origin/main <head>`, quoted verbatim with exit code;
- static, the world soaks, CI-1 as a draft PR into main, closed after its run;
- **dispatch every run with `gh workflow run <wf> --ref main -f ref=<full 40-char SHA>`**, and quote each job's checked-out SHA;
- no local vitest, tsc or eslint; no npm install; wait on `.superpowers/run-status.json`, never `gh run watch`; always one live waiter;
- work on branch `wip/opendiff` from origin/main; report under 300 words.
