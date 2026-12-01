# WP5 review: ids and keys (9dc50530..cbc2e84d, branch t8/wp5)

This is a review only: nothing was edited, committed or pushed, no subagents were used, and no e2e tests were run.

Commits reviewed:
- 3500ec8a (ids);
- cbc2e84d (keys).

## 1. Verification run here

| Check | Result |
|---|---|
| worldIdMigration, worldGroup, worldCompile, worldAnnotations, worldRootIgnore, worldFolderSafety, worldAdoption, projectKeyCanonical and swarmMemoryScope, run in the worktree (`PROMPT_COMMAND` and `TERMPOLIS_LIMIT_CHOOSER` unset, Git `cmd` on PATH) | 9 files pass: 290 tests pass and 3 are skipped (the darwin and linux `runIf` cases on this Windows box). Coverage was not re-measured; the report claims projectKey and the scoped world files are at 100%. |
| Reading the code: projectKey.ts, worldAdoption.ts, annotations.ts, compile.ts, idMigration.ts, group.ts (frontDoor), contextPrimer.ts, index.ts prepare, ipc.ts world:get, and the renderer bookmarks | See the findings below |

## 2. Spec conformance

| # | Item | Status | Evidence |
|---|---|---|---|
| G09 | `api.foo.com` and `api-foo.com` merged into one orb | ✅ | compile.ts:319-326 keys an orb by `kind\0punycode`. The ids are `x-<slug>--<shortHash(kind\0ascii)>` on a collision. Test: worldCompile "G09", which includes an agent and a host of the same name. |
| G10 | An IDN host became a bare `x-` | ✅ for the id, see **I4** | The id is `x-xn-...` from `domainToASCII`. Both spellings give one orb. A host that `domainToASCII` refuses keeps its own spelling or takes `u<hash>`. The display name is new Unicode behaviour (I4). |
| G14 | `-2` suffixes renumber | ✅ (residual, see M6) | group.ts `uniqueIds`: a unique base stays plain, a shared base takes `--tag`, and if that still collides it takes `--shortHash(anchor)`. Tests: uniqueIds "comes or goes", groupProject "G14". The only path-order guard left is the residual `-2`, which applies only to an identical base and an identical anchor. |
| G15 | A unicode folder became `d-root` | ✅ | `idSlug` gives `u<hash>`. Test: groupProject "G15 and F03". |
| F03 | An emoji file name became `b-root` | ✅ | `b-u<hash>`, test F03. The same rule applies to an emoji file below a folder. |
| X02 | Linux `~/App` vs `~/app` should be two worlds | ❌ | Keys differ (projectKey.ts:125), but the lowercase alias rejoins them for memory, the primer, world adoption and annotation adoption (**I1**). The re-key also orphans saved views (**I5**). |
| X03 | folderKey vs projectKey, one rule | ✅ partial | `src/shared/caseFolding.ts` is shared by folderSafety, watchGuard and projectKey. folderKey folds on every Mac, while projectKey learns case-kept volumes. That is one platform rule, not one volume rule (M3). |
| S6 | Keys lowercase everywhere | ✅ partial | Linux keeps case. On a Mac, case is kept only after `learnCaseRule` runs, per process and per run (**I3**). |
| K5 | A rename in a slug-collision group moves annotations to another file | ✅ | The anchor is the entry, else the front door, else the first member. idMigration pairs ids only by an identical file set or orb key, one to one. Tests: groupProject "K5" x2, and idRenames "pairs nothing when ... share a key". |
| K6 | Quadratic front-door naming | ✅ (M2) | group.ts:106 and 839-850: a 2,000,000 budget per building, least-imported members first, deterministic. Test: the 20k chain finishes in about 1 s. The budget counts pops, not edges (M2). |
| I6 | Git Bash `/c/Users/DAVIDE~1/repo` never 8.3-expanded | ✅ | `expandShortPath` runs `fileSystemSpelling` first. The Windows test returns early when 8.3 names are off (see the test notes). |
| WP1 F1 | rootIgnore is case-sensitive | ✅ | `foldsCaseAt(root)` compares `.gitignore` and `.GITIGNORE` by dev and ino, falls back to the platform, and adds the `i` flag. Tests cover a fake fs, a real folder and a negated rule. |
| F3 | `person` evidence kind | ✅ (no change needed) | `EVIDENCE_KINDS` already holds `'person'`. |
| Constraint | No *Sync in main, ES2020, no MCP changes, gates | ✅ | No new *Sync calls in the diff. The probe uses `fsp.lstat`. No renderer code changed. No MCP tool descriptions changed. |
| Constraint | Saved data never lost or orphaned; migrations copy | ❌ | Annotations are moved in place (**I2**). Saved views are orphaned on re-key and on renamed ids (**I5**). |

## 3. Findings

### Critical

None.

### Important

**I1. The lowercase alias rejoins two case-distinct folders on Linux and on case-kept Mac volumes, which breaks X02.**

Where: `src/main/projectKey.ts:148`:
```ts
const keys = [hash(c), hash(c.toLowerCase()), legacyProjectKeyOf(pathOrName) as string]
```

Trigger: on Linux, `/home/u/App` and `/home/u/app` both exist and both are used after the upgrade.

The canonical key of `app` after WP5 is `hash('/home/u/app')`. That value is also `App`'s second alias, and the alias is honoured with no date or version bound in four places:
- **Memory.** `matchesProject` in swarmMemory.ts:2049 accepts `opts.projectKeys?.includes(e.projectKey)`, so a memory search or list from `~/App` returns every note `~/app` writes, now and later.
- **Primer.** contextPrimer.ts:364-369 counts `~/app`'s notes in `ownKeys` and treats them as its own.
- **World adoption.** When `~/App` has no world yet (a first open, or after "forget"), `adoptWorldAliases` (index.ts:2881-2884, worldAdoption.ts:37-46) copies `~/app`'s current world, with its hand labels and positions, under `~/App`'s key.
- **Annotation adoption.** `adoptAnnotationAliases` merges `~/app`'s annotations into `~/App` in the same way.

The reverse direction does not happen, because `app`'s aliases are all the same key. So the bleed is one way, `app` into `App`, and it is permanent.

Consequence:
- The spec row X02 ("two worlds") is not met.
- One project's notes and world appear in another project, and the person cannot tell why.

Fix: honour the lowercase alias only for data written before WP5. Options:
1. Stamp every memory entry, world doc and annotation file written from now on with a key version (`keyV: 2`), and accept the lowercase key only for unstamped data.
2. For adoption, copy only from a world or annotation file whose mtime is before the first WP5 run, recorded once in userData.

Either way, add a non-strict Linux test where `~/app` writes a note after the upgrade and a search from `~/App` must not return it.

**I2. Annotations are moved in place, not copied: the "migrations copy, never move or delete" rule is broken.**

Where:
- `src/main/world/compile.ts:668-671`: `renames` goes to `deps.renameAnnotations` on every compile whose previous doc has old-shaped ids.
- annotations.ts `rename`: claims are moved to the new id and the old key is dropped from the file, written atomically.
- The renamed `previous` doc is then saved over the old world file.

Trigger: the first compile after the upgrade of any world with a renamed part: an emoji or unicode name, a `-2` collision, or a merged orb.

Consequence:
- Going back to an older build finds the annotation file and the world doc under ids that build never makes.
- Annotations on every renamed building, district, orb and line are stranded, as are hand labels and positions (the old build's merge by id finds nothing).
- Nothing is deleted from disk, but in that build it is silently orphaned, which is the case the constraint names.
- worldAdoption deliberately copies for the same reason; the id migration does not.

Fix:
- Before the first rename of a key, write a one-time backup copy of the annotation file (`<key>.json.pre-wp5`) and of the world doc, never overwriting an existing backup. Keep the move itself: a plain copy under the old ids could misattribute, because `b-root` can be reused by a different building.
- Or get an explicit ruling from David that the id migration may move. The edge-matrix WP5 section names only the Linux key migration.

**I3. The macOS case probe is per run and per process, and many key sites run before it, so one folder gets two keys on a case-sensitive Mac volume.**

Where: `src/main/projectKey.ts:51-53, 80-101`. `caseKeptRoots` and `caseLearned` are module state; nothing persists them, and nothing loads them at startup. `learnCaseRule` is awaited in only three places:
- `prepare` (index.ts:2880), which runs on `world:get` only;
- `expandAskRoot` (index.ts:4165);
- the memory host's write, search and list (swarmMemory.ts:1480, 2284, 2755), in a different process.

Sync key sites that can run first in main, each giving the folded key:
- the session primer `ownKeys` (contextPrimer.ts:364, called from index.ts:3191, 3313, 4118, 4144, 4780);
- `graphKeyForRoot` for the MCP code tools and the code-graph builds;
- `world:compile` and `world:relayout` (no `prepare`);
- sources upsert, primerCache, and `entityDedupHash` (index.ts:529).

Trigger: a project on a case-sensitive APFS volume (an opt-in format, so rare, but used by developers precisely for this).

Consequence:
- Inside one run, main keys the folder `hash(lower)` until the first `world:get` or Ask, then `hash(Case)`.
- The memory host keys it `hash(Case)` from its first write. So a note written by the agent carries `hash(Case)`, while main's primer `ownKeys` (unprobed) holds only `hash(lower)` and the legacy key. The note is "foreign" and dropped from the unscoped primer.
- The code graph is indexed under both keys.
- A `world:compile` before any `world:get` can write the world under the folded key, and the next `world:get` adopts the other one: the K1/K2 split WPA closed.
- Every restart flips back to folded until something probes again.

Fix: persist the learned case-kept roots in userData (a small JSON file, loaded asynchronously at startup in both main and the memory host, before the first keyed call), or `await learnCaseRule` at every async entry that keys a root (primer build, code-graph build, `world:compile`, `world:relayout`, sources). Add a darwin test where the primer, a memory write and the world key agree on a case-kept fake volume within one run and across a restart.

**I4. An IDN host is now displayed in Unicode, so a punycode homograph in a hostile repository shows as the brand it imitates.**

Where: `src/main/world/compile.ts:325-326`:
```ts
const ascii = domainToASCII(host) || host
return { ascii, name: domainToUnicode(ascii) || host }
```

Trigger: code that writes a host in punycode, for example `fetch('https://xn--pple-43d.com/x')` (Cyrillic а + "pple.com").

Consequence:
- The orb's name, which is what the map, cards, world_read and exports show, becomes "аpple.com", visually identical to apple.com.
- Lumopolis is a tool people use to see where code sends data, so this hides an exfiltration endpoint behind a trusted name.
- The G10 test confirms it: `xn--wgv71a.jp` is shown as `日本.jp`.
- G10 asked only for a readable id, so this is an unrequested user-facing change. Browsers apply mixed-script and confusable rules before showing Unicode, and this code applies none.

Fix:
- Keep the punycode-based id and orb key.
- Show the host as the code wrote it: the first spelling seen, in a stable order.
- Or show the Unicode form only when every label is a single script and the host was written in Unicode, and show punycode otherwise.
- Add a test with a Cyrillic or Latin homograph written in punycode.

**I5. Saved views (bookmarks) are orphaned by the re-key and by renamed ids.**

Where:
- `src/renderer/src/world/engine/bookmarks.ts:9`: the `localStorage` key is `termpolis.world.bookmarks.${projectKey}`.
- `WorldView.tsx:534, 547, 552`: the projectKey is `doc.projectKey`, and `adoptWorldAliases` rewrites it to the new key (worldAdoption.ts:43).
- `WorldView.tsx:558`: a selection id the world no longer has is skipped.

Trigger:
- Linux: every project whose path has an uppercase letter (`~/Projects/...`, `~/Code/MyApp`), which is most of them. The world doc and annotations are adopted under the new key, but the bookmark list stays under the old one and `loadBookmarks(newKey)` returns `[]`.
- Mac: a case-kept volume flips per run (I3).
- Separately, on every platform, a bookmark whose selection names a renamed id (an emoji or unicode building, a `-2` collision, a merged orb) loses its open card.

Consequence: the person's saved views disappear after the upgrade, which is the "saved data silently orphaned by an upgrade" the constraints forbid. The implementer listed "bookmark ids not renamed" as a known concern; the key loss is larger and not listed.

Fix:
- Have `world:get` return the alias keys it adopted from, or all of the root's alias keys. When `loadBookmarks(newKey)` finds nothing, the renderer copies the first alias list it finds to the new key, never deleting the old one.
- Keep the last id-rename map in the doc (for example `idRenamed: {old: new}`, capped), and apply it to `selection` when a bookmark is restored.
- Test both paths.

### Minor

**M1. learnCaseRule answers for the parent's volume, so a project at a volume root gets the wrong answer.** At projectKey.ts:87-95 the swapped name is looked up in the parent directory (`cur.slice(0, cut + 1) + swapped`). For `/Volumes/Work`, that is a lookup in `/Volumes` (the boot volume), so a case-sensitive `/Volumes/Work` is reported as folding. The same applies to a mount point anywhere. Fix: probe an entry inside the folder, as git does with `.git/CoNfIg`, for example the folder's own `.git` against `.GIT`, and fall back to the parent.

**M2. FRONT_DOOR_BUDGET counts stack pops, not edges examined.** At group.ts:843-850, `budget--` runs once per popped node, after its whole `imports[]` list is scanned. A barrel file importing 5,000 members, popped 2,000,000 times across the members' searches, still costs up to 1e10 edge checks in theory. In practice `seen` stops repeats within one search, so the realistic bound is about budget × the average out-degree, which is far below the old quadratic. Fix: decrement once per edge examined, and drop the budget to about 20M edges. The result stays deterministic, because the iteration order is fixed.

**M3. folderKey folds on every Mac, while projectKey keeps case on a case-kept volume.** On a case-sensitive Mac volume, `isInside('/a/proj', '/a/PROJ/x')` (folderSafety) is true, so confinedReader would read a sibling folder that differs only in case. The risk is low: the sibling is still under the user's own tree, and the check is conservative for forbidden folders. X03 holds per platform but not per volume. Fix: route folderKey through the learned rule when it is known, or document the choice in folderSafety.

**M4. A claim added under an old id after its rename is orphaned or misattributed.** A renderer still showing the pre-rename doc (before the new doc lands) can call `worldAnnotate(key, 'b-root', ...)` after the move. If the compile has not saved yet, the next compile moves it again. Once the new doc is saved, the claim sits under `b-root`, and if a later grouping makes a different building `b-root` (a root-folder building named after the folder), the claim attaches to that building. Fix: refuse or remap an annotate whose id the current doc lacks, using the rename map from I5.

**M5. The 24-bit shortHash and the residual `-2`.** Two anchors with equal hashes under one base fall back to path-order `-2`. The chance is about 1 in 16.7M per pair, and the case is tested. Acceptable; note it in the group.ts header.

**M6. A new collision still changes the existing sibling's id.** If `src/a.ts` (id `b-src-a`) is joined by a new `src/a!.ts`, the base becomes shared, so `b-src-a` becomes `b-src-a--a--<hash>`. Its annotations follow only through idRenames (the same file set), which works, but positions or bookmarks keyed by the old id rely on the same migration (see I5). This is the documented rule ("ids only change shape where two parts collide"). Acceptable once I5 is fixed.

## 4. Migration safety

| Case | Result |
|---|---|
| Run twice | Idempotent. After the first compile saves, the previous doc has no old-shaped ids, so `idRenames` is empty. `rename` with no held ids writes nothing (tested). |
| Crash mid-migration | If annotations are renamed and the doc is not saved, the next compile recomputes the same map from the unchanged previous doc, and the annotation rename is a no-op. If the doc is saved and the annotations are not, the annotations are stranded under old ids (the rename `.catch(() => undefined)` swallows the failure, compile.ts:671). The next compile has no old ids left to pair, so the claims stay orphaned. Fix: rename the annotations before saving the doc, which the code does, but retry or keep a pending rename map in the doc when the rename fails. Folded into I2's fix. |
| Old and new key both present | `adoptWorldAliases` never overwrites the new key's world. `adoptAnnotationAliases` copies only when the target is missing, otherwise merges. `renameClaims` merges old items after the new ones, dedupes, and caps (tested). Correct. |
| Two old keys collide onto one new key | `pairUp` is one to one: a key shared by two vanished or two appeared ids pairs nothing (tested). Old unpaired ids are disjoint from appeared ids, so two old ids never map onto one new id. Correct. |
| Alias order | Canonical, lowercase, legacy, Git Bash and Cygwin (win32), then spelledAs. Adoption takes the first world found, so the lowercase (pre-WP5) key wins over legacy. Correct, apart from I1. |
| Collision hash determinism | FNV-1a over UTF-16 code units is platform independent. The previous doc's orb key is recomputed with the current `domainToASCII`, so an ICU change cannot split it. Correct. |
| Probe races | Concurrent asks share one promise (`caseLearned`). An evicted entry (past 256) is re-probed, and the result is the same. `caseKeptRoots` only grows, so a key can change only from folded to kept, once per run. That one-way change is the I3 problem, not a race in the probe. |

## 5. The implementer's concerns

| Concern | Judgment |
|---|---|
| K5 leftover (an orphan, never a misattribution, when a collision group's files change) | **Acceptable.** idMigration pairs only by an identical file set, so an unmatched id loses its notes rather than handing them over. M4 is the one misattribution path, and it is narrow. |
| Re-keying on Linux | **Acceptable in principle, defective as built:** the alias bleed (I1) and the bookmark loss (I5). |
| Mac before the probe | **Defect** (I3). |
| Other folderKey copies (directoryPicker.ts:266, agentIntegrationManager.ts:814) | **Acceptable.** Both are outside Lumopolis keys. The picker comment explains why it keeps `Foo` and `foo` apart. |
| Bookmark ids not renamed | **Defect**, and wider than reported: the whole bookmark list is lost on a re-key (I5). |

## 6. Test quality

Good:
- worldIdMigration covers pairing, the one-to-one refusal, orb and edge moves, renameDoc for every id-bearing field (including plan reconcile and runtimeHandSet), and input immutability.
- The worldCompile old-to-new test checks the rename call, notes, labels and positions following, idempotence on the second compile, and a failing store.
- The annotations rename tests cover the merge order, dedupe, cap, no-write and two concurrent stores.
- The rootIgnore tests use a real folder.

Gaps:
- **X02's non-strict case is untested.** swarmMemoryScope's Linux test uses `strictProject: true`, which hides I1. No test checks that `~/App` and `~/app` stay apart in search, primer or adoption.
- **There is no bookmark test across a re-key or an id rename** (I5).
- **The Mac probe** is covered only by a fake fs, plus a `runIf(darwin)` real case. Nothing checks cross-process or cross-run agreement (I3). There is no volume-root case (M1).
- **The K6 test** asserts wall-clock time under 10 s. That is generous but timing-based; a counter of the work done (exported for tests) would prove the bound. There is no barrel-file case (M2).
- **The I6 Windows 8.3 test** returns early, and so passes silently, when 8.3 names are off. Use `it.skipIf` so a skip shows as a skip.
- The worldHost rename test calls `deps.renameAnnotations` directly, not through a compile. The wiring is covered by worldCompile, so this is acceptable.
- No e2e test was run for the upgrade path (an old world plus annotations opened by the new build).

## 7. Verdict

**Changes required.**

Counts: **Critical 0, Important 5, Minor 6.**

- I1: on Linux and case-kept Macs, the lowercase alias rejoins `~/App` and `~/app` (memory, primer, world and annotation adoption), which breaks X02.
- I2: the id migration moves annotations and rewrites the world doc in place, against "migrations copy, never move". Older builds are stranded, and a failed rename after the doc is saved orphans the claims.
- I3: the macOS case probe is per process and per run, and many sync key sites run before it, so one folder has two keys within a run and across restarts.
- I4: punycode hosts are now shown in Unicode, which opens homograph spoofing of where code sends data (an unrequested display change).
- I5: saved views (localStorage bookmarks keyed by projectKey) are orphaned by the Linux and Mac re-key, and a bookmark loses its selection when ids are renamed.
