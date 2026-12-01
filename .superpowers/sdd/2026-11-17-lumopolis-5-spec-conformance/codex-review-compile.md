# Independent review: the compile pipeline (Codex on david-linux, 2026-11-23, main at 9dc50530)

**Status:** unverified, so each finding must be confirmed against the code before it is fixed. There are no Critical findings.

## Important

**K1. A symlink listed by git lets a world read files outside its project.**
- Trigger: commit `config.ts` as a symlink to a file outside the repository.
- The reader follows the link, so the target's text can reach the labeller (and the model) or be stored as evidence.
- Fix: confine source, report, manifest and excerpt reads to the root (by realpath), and reject anything that is not a regular file before reading it.
- Where: `worldHost.ts:229`, `:789`, `:987`.

**K2. A FIFO can hang the host's compile queue after the client times out.**
- `readCapped` awaits `open` before it checks the file type.
- Fix: open with O_NONBLOCK where the platform supports it, check the handle with fstat, and carry the cancel through to host work.
- Where: `worldHost.ts:229`, `worldClient.ts:409`.

**K3. An older, slower compile can overwrite a newer world.**
- Compile A takes its snapshot and pauses in the linked-plan lookup. Compile B takes a snapshot and saves. Then A saves the old snapshot over B's.
- Fix: give each project a generation number before the snapshot is taken, and reject superseded saves.
- Where: `worldClient.ts:463`, `worldHost.ts:895`.

**K4. A watched edit made during the first compile is dropped.**
- `notifyChanged` returns early for a project that is still unknown, so nothing re-runs the compile.
- Fix: buffer the change and replay it after the first save.
- Where: `worldClient.ts:596`.

**K5. Changes inside a slug-collision group move annotations to another file.**
- Trigger: `a!.ts`, `a$.ts` and `a%.ts` share a base and tag. Renaming `a!.ts` shifts the path-order suffixes, so `a%.ts` inherits the annotation that belonged to `a$.ts`.
- Fix: derive the suffix from each building's own stable anchor, and check identity when migrating annotations.
- Where: `group.ts:421`, `:796`, `annotations.ts:273`.

**K6. Naming a large building is quadratic.**
- Trigger: 20k files `item00000.ts`…`item19999.ts`, each importing the next.
- `frontDoor` walks from every member, which is about 2e8 node visits.
- Fix: cap the work, with a deterministic fallback.
- Where: `group.ts:628`, `:812`.

**K7. An unrelated package's tests can mark a building verified.**
- Trigger: `src/billing/parser.ts` and `src/search/parser.ts`. The global basename fallback links `src/search/parser.test.ts` to billing's parser too.
- Fix: prefer resolved imports; otherwise limit the fallback to the same package or folder, and drop ambiguous matches.
- Where: `compile.ts:205`, `testStatus.ts:320`.

**K8. An empty git listing falls back to a walk that brings ignored source back in.**
- Trigger: compile `scratch/` when the root `.gitignore` ignores `scratch/`. Git returns nothing, so the walk maps `scratch/secret.ts`.
- The walk also misses nested ignore files in exported projects.
- Fix: treat a successful empty listing as authoritative, and apply ignore rules scoped to each folder in non-git walks.
- Where: `fileSnapshot.ts:126`, `:146`, `rootIgnore.ts:64`.

**K9. Scoped recompiles keep stale district labels forever.**
- A district's name and subtitle are copied from the previous world, while its touched buildings are relabelled under synthetic district ids.
- Where: `compile.ts:259`.

**K10. The labeller accepts uncited text inside a cited field.**
- Trigger: `how: "Parses CSV. Encrypts every record."` with one citation. Both sentences survive.
- Floor names written by the model also pass with no citation.
- Spec section 5 says every output must cite evidence and uncited sentences are dropped.
- Where: `label.ts:296`, `:362`.

## Minor

**K11. A single source file over 100 MB makes the project look empty** ("no source files found").
- Fix: keep a listed regular file as a member even when its contents are skipped.
- Where: `fileSnapshot.ts:238`, `index.ts:2823`.

**K12. An unborn repository with staged files is stamped clean.**
- A failed `rev-parse HEAD` discards the good porcelain status.
- Where: `index.ts:2803`.

## Routing (controller)

- **K5 and K6 → WP5**, which owns the `group.ts` slugs and unique ids.
- **K7, K9, K10 and K12 → Codex patches written on david-linux** (worktrees `~/repos/termpolis-lbl1` and `-lbl2`). They are applied on the laptop on branch t13/lbl, tested and reviewed here.
- **K1, K2, K3, K4, K8 and K11 → WP4c**, starting from main after WP4a lands, because WP4a owns `worldHost`, `worldClient` and `fileSnapshot`.

**Ruling:** K1 counts as security-relevant, since content outside the project could be sent to the model, so WP4c is release-blocking.
- Why: no file content outside the chosen root may ever be read.
- Cost if wrong: about one day.
