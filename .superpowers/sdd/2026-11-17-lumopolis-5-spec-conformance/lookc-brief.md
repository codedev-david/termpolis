# WP-LOOK-C brief (2026-11-29): conduits, orbs, selection, labels, chrome, export

Plan: docs/superpowers/plans/2026-11-24-wp-look-holotable.md, Tasks 13, 14, 15 and 16 (round 4, XL). Read the plan's
Global Constraints and Review Focus too. Design: docs/superpowers/specs/2026-11-24-lumopolis-holotable-look-design.md.
Rulings: signoff-decisions.md (D1 ice-white #eafaff selection; D2 Holotable replaces Neon; LB-1 the holo modules live
in themes.ts; the §7 contrast row). Testing: .superpowers/ci-runs.md (CI-2: every vitest, coverage, mutant, lint,
typecheck, build and e2e run on GitHub Actions; nothing heavy on this laptop).

## Base and branch
- Base: batch/look-b at the sha the lead gives you (B rebased onto main). B is still in review and may gain small
  fixes; when the lead says B moved, rebase onto the new B head. When B lands on main, rebase onto main.
- Worktree: create C:\Users\DavidEngelhart\repos\termpolis-lookc with `git worktree add -b t61/look-c
  ..\termpolis-lookc <B sha>`. No node_modules; never npm install. Push to batch/look-c (+ wip/lookc-<n> throwaways).
- Mind LB-1: the palette, marks, shaders, slab and stage code now live in themes.ts, not holo*.ts. Where the plan says
  "holoShaders.ts", add to themes.ts's shader section. Do not split themes.ts back into modules (GROUPCAP acceptance
  in worldAcceptance.test.ts:221/:231 fails if the renderer cluster grows); ribbonGeometry.ts is one new module the
  plan asks for: prove worldAcceptance 13/13 still holds with it, or fold it into an existing engine module.

## Must-haves beyond the plan's steps
1. **§7 contrast is NOT waivable** (WCAG 1.4.11, 3:1): the selection mark and the focus ring against the brightest
   lit slab. B holds them as named known failures (`it.fails`, 6 of them). Tasks 14/15's separator stroke must turn
   every one into a passing test. C does not land with any of them still failing.
2. **The draw-call known failure** B holds for Task 13 (the 80/55/40 totals) becomes a passing test in Task 13.
3. Review Focus 3 (white under 0.5% when the busiest Termpolis building is selected, every palette) and 4 (a dash
   still means only a guess or a plan) are e2e-proven on Actions.
4. Copy you add (`Selected part`, any notice) goes in the report's copy table for the lead's sign-off.

## Rules
- Task by task, in plan order, one commit per task with the plan's commit message (lowercase `lumopolis:`), trailer
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Red test, then fix, then green, with the Actions run ids as evidence. Mutants on every new guard (equivalence
  argument per survivor). 100% changed-line coverage; repo gates lines 97 / fn 96 / branches 95 / stmts 96.
- e2e and soaks via e2e-soak.yml on 3 OSes for the specs each task names; `npm run build:world-viewer` runs on CI
  (the bundle checks), never locally.
- Finish: whole suite os=all, Windows coverage, task=static, soaks, and a CI-1 draft PR "CI: LOOK-C (do not merge)",
  closed after the run.
- EDR rules (no process/network/credential-store enumeration, no credential-signature words on command lines).
- GitHub's ~20-job limit makes runs queue: batch independent dispatches, keep a `gh run watch` live in the background,
  never end a turn waiting with nothing running. Report interim progress to "main" with SendMessage after each task.

## Report (under 400 words)
Per task: commit, red→green test names and run ids. Then: the 6 §7 tests and the draw-call test now passing (run ids),
white-fraction numbers per palette, mutants, coverage, suite/static/soak run ids, the copy table, the CI-1 PR, the
pushed sha.
