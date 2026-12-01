# WP-LOOK-B finish brief (2026-11-29)

Plan: docs/superpowers/plans/2026-11-24-wp-look-holotable.md, Tasks 10, 11 and 12 (done on batch/look-b at b9d27627).
Design: docs/superpowers/specs/2026-11-24-lumopolis-holotable-look-design.md. Rulings: signoff-decisions.md (D1-D3, LB-1,
the Task 11 grade order, the Task 12 Flat MAX condition). Testing rules: .superpowers/ci-runs.md (CI-2: every vitest,
coverage, mutant, lint, typecheck and e2e run happens on GitHub Actions; nothing heavy on this laptop).

Worktree: C:\Users\DavidEngelhart\repos\termpolis-lookb, branch t60/look-b, pushes to batch/look-b.
It has a node_modules junction to main's checkout: you may keep it for editor and type lookups, but run nothing from it.

## Work, in order
1. **Rebase** t60/look-b onto origin/main (4ce12a1e or newer). A Linux trial rebased all 7 commits with no conflicts.
   Push the rebased branch to batch/look-b (force-with-lease is allowed for this rebase only; say so in the report) and
   send the lead the new sha AT ONCE with SendMessage to "main", before going on: WP-LOOK-C starts on top of it.
2. **LB-1, the themes.ts merge.** worldAcceptance.test.ts:221 and :231 fail on main+B because B's five holo* modules
   win the threeRenderer cluster under GROUPCAP's building cap and pull codeGraph.ts into a building named 'ipc'.
   The Linux trial showed: merging holoPalette, holoMarks, holoShaders, holoSlab and holoStage into the existing
   themes.ts gives 13/13 in worldAcceptance; a standalone holotable.ts still fails both. Redo that merge here
   (module-level sections with clear headers, exports unchanged in name, every import updated, no re-export shims
   left behind). Prove worldAcceptance 13/13 and the GROUPCAP churn guard (400 projects) green on Actions, before
   and after. Update the plan's file lists for Tasks 10-12 and Task 16's bundle check (HOLO_SLAB marker) to the new
   location. Do not change any grouping rule.
3. **The Flat condition (signoff, WP-LOOK-B Task 12):** at Flat slabs blend by MAX, so a dimmed slab over its brighter
   plate can vanish. Add a named test (unit on the drawn state, and an e2e pixel check in world-visual at Flat) that a
   fogged and a fading district still read differently from a lit one, through plate or outline. Red first if it fails;
   fix through the plate or outline, not by giving up MAX (the white-out budget 0.197% must hold).
4. **Known failures stay honest:** the draw-call total (80/55/40) held for plan Task 13 and the selection/focus 3:1
   against the brightest slab held for look spec §7 (Tasks 14/15) stay as named known failures pointing at their
   tasks. Do not weaken or delete them.
5. **Full proof at the final head:** whole unit suite os=all, Windows coverage (gates lines 97 / fn 96 / branches 95 /
   stmts 96), task=static, mutants on every guard you add or change (equivalence argument per survivor), e2e soaks on
   3 OSes (e2e-soak.yml) for world-visual, world-engine, world-platform, world-responsive. 100% changed-line coverage.
   A CI-1 draft PR "CI: LOOK-B (do not merge)" for test.yml, closed after the run.

## Rules
- Red test, then fix, then green, with the Actions run ids as evidence.
- Commits: lowercase `lumopolis:` subject that states the behaviour; trailer
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Push only to batch/look-b (and wip/lookb-<n> throwaways, deleted after). Never touch main.
- No npm install / npm ci on this laptop. EDR rules: no process, network or credential-store enumeration; no
  credential-signature words on command lines.
- Never end a turn waiting with nothing live: watch your runs with `gh run watch` in the background.
- A2.1 (batch/look-a2-1) lands on main before you; when it does, the lead tells you and you rebase once more.

## Report (under 300 words)
Rebased sha, the LB-1 commit and its worldAcceptance/churn-guard run ids, the Flat test names red→green, mutants,
coverage, suite/static/soak run ids, the CI-1 PR, and the pushed final sha.
