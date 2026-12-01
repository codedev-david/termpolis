# WP3 re-review 1: fix round 1 (821d563e..e8dd9207, t6/wp3)

Reviewer: scoped re-review, read-only. Inputs: wp3-review.md (I1, I2, X1, M1–M10), wp3-fix1-pkg.txt, "## Fix round 1" in `termpolis-wp3\.superpowers\sdd\wp3\wp3-report.md`. Round 2's topics (report concerns 2–4: a corrupt world that cannot be moved aside, legacy annotation adoption, raw fs write errors) are not reviewed here and not counted.

## How I checked

- **The worktree is not e8dd9207.** Round 2 is editing `src/main/world/worldStore.ts` in `termpolis-wp3` right now (`git status`: ` M src/main/world/worldStore.ts`, 49+/63-). So every read and every run below used a snapshot of the commit: `git archive e8dd9207` into my scratchpad, with `node_modules` linked to main's (the same link the worktree uses). Line numbers are at e8dd9207.
- The environment was `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER`, with Git's cmd folder first on PATH. I ran no main* suites, no full suite and no e2e.
- **Coverage:** I ran the 17 suites that cover the 8 changed source files (worldStore, worldStoreFiles, worldSources, worldValidate, worldNotes, cards, worldAnnotations, worldHost, worldClient, worldDesigner, worldKeyStability, worldGatewayTransport, worldHostTransport, worldFirstMap, worldAcceptance, worldHostImports, gitSafetyGuard). Coverage was scoped to storeFiles, worldStore, sources, annotations, worldNotes, validate, worldHost and worldClient.
  - **Result: 519 of 520 tests pass. Statements 2057/2057, branches 1345/1345, functions 416/416, lines 1640/1640, all 100%.**
  - The one failure is a timing assertion in an unchanged test. See "Test run note" below.
- **Probe:** I wrote a throwaway test in the snapshot (deleted afterwards) for N1. Both cases reproduced.
- **Constraint greps** on the 6 changed main files:
  - no `*Sync` call;
  - no `electron` import in storeFiles, worldStore or annotations.
  - The tests use `writeFileSync`, which is fine because tests are not main code.
- **WP4a hunks:** 15 changed lines across worldHost.ts and worldClient.ts:
  - the `code?` field;
  - the `serializeError` filter;
  - the import;
  - the 2-line M6 refusal in `annotate`;
  - 2 lines in `toError`.
  - That is minimal.

## Findings, one by one

| # | Status | Evidence |
|---|---|---|
| **I1** dropped item erased by next save | **Fixed** | See the I1 section below. |
| **I2** `code` lost across the host boundary | **Fixed** | `worldHost.ts:152` `ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/`. `:154-158` adds `code` only when it is a string that matches. `worldClient.ts:103-108` sets it back. The pattern has no `:`, `\`, `/`, `.`, space or lower case, so it cannot carry a path or a message. The message field is unchanged: it is WORLD_READ_FAILED for a WorldReadError. Tests: `worldHost.test.ts` "keeps a short constant code…" rejects a Windows path, lower case, empty, 65 characters and a number; "a WorldReadError thrown in the host reaches the caller…" goes end to end through the harness; `worldClient.test.ts` "a host error keeps its code". |
| **X1** locked/corrupt annotations wiped by next add | **Fixed for the cases it named** (a held file, a file that does not parse). The residual case is **N1** below. | See the X1 section below. |
| **M1** `isNewerOnDisk` fails open | **Fixed** | `worldStore.ts:179-185`: a read error other than ENOENT logs and throws `WorldReadError`, and nothing is cached. `save` (`:248`) awaits it before `mkdir` and the write. Tests: the EISDIR case (rewritten from the old fail-open pin) and "a newer world held by another program through every retry is never saved over" (the bytes stay identical). |
| **M2** moveAside rename not retried | **Fixed** | `storeFiles.ts:105`: `retryLocked(() => rename(file, target), deps.sleep ?? sleepMs)`. The world store and the registry pass `sleep` (`worldStore.ts:241`, `sources.ts:147`). Test: "a rename a held file refuses for a moment is tried again (M2)" asserts the waits `[100, 200]`. |
| **M3** legacy `.bad` pruned | **Fixed** | `backupsOf` (`storeFiles.ts:49-59`) lists only names matching `NUMBERED`, which requires `-<n>`, so `<file>.bad` never reaches `pruneBackups`. Tests: storeFiles "…never prunes the old fixed-name .bad (M3)" (7 rotations; legacy kept), and worldStore "keeps only the five newest numbered backups…" (legacy and foreign files byte-checked). |
| **M4** prune can delete the backup just made | **Fixed** | Order is by `n` (`:58`), not by stamp. `pruneBackups` (`:85-90`) filters out `made`, then keeps `BAD_KEEP - 1` others, which with `made` makes 5. Test: "orders by number, not by clock…" uses a clock that goes back a day per backup and keeps `['1'..'5']`. That test fails on the old stamp order. |
| **M5** free-name probe races | **Fixed** | `claimBackup` (`:68-82`) creates the name with `open(target,'wx')`, so a name another process already holds gives EEXIST and the next `n` is tried (up to `CLAIM_TRIES` = 20). Only the claimer writes or renames onto the claimed name (`:105`, `:129`). Windows `rename` replacing the empty claimed file is intended. A failed rename or write removes the empty claim (`:107`, `:131`). Tests: the race is simulated inside `now()`, which runs after the folder listing, so it is the real window; there is also the gave-up-after-20 case. Note: two processes with different stamps can both claim the same `n` (`<a>-6.bad`, `<b>-6.bad`). The names still differ, so nothing is overwritten. Only the prune order between the two is a tie, and that is harmless. |
| **M6** annotate over a newer world | **Fixed (refuse)** | `worldHost.ts:958-959`: after `load` and `hasPart`, `if (doc.savedByNewer) throw new WorldSavedByNewerError()` runs before `annotations.add`, so neither `add`, `save` nor `bump` runs. Every annotate goes through the host: main's annotation store is used only for `list`, through `withAnnotations` (`index.ts:2726`), and `ipc.ts:275-286` calls `client.annotate`. So design worlds are covered too. Test: "refuses to annotate a world a newer Termpolis saved, adding and saving nothing (M6)" asserts `ann.added` `[]` and `store.saves` `[]`. See N3 for what the pane is told. |
| **M7** `savedByNewer` not on the designer's doc | **Fixed** | `annotations.ts:342-347` copies the mark back. Test in `withAnnotations` covers both the newer case and our own case. |
| **M8** placeholder note wrong | **Fixed, pending David's sign-off** | `worldNotes.ts:16` and `worldStore.ts:71` both use the proposed line, marked PENDING SIGN-OFF. The test also checks that export's READ_FAILED is no longer a files note. The two copies must change together (report concern 5). |
| **M9** registry read throws raw | **Fixed** | `sources.ts:130-134`: the raw error goes to the log, the caller gets `WorldReadError('SOURCES_READ_FAILED')`. `:146-149`: a list that does not parse and cannot be moved aside is refused rather than read as empty, so no `save` writes over it. Tests check the code and message, that `dir` is absent from the error, and that the next look recovers. |
| **M10** validate comment wrong | **Fixed** | `validate.ts:438-441` now matches the code (`:443-468`): the doc is changed in place, and a shallow copy is returned only for top-level fixes. |

### I1 in detail (`worldStore.ts:228-239`, `storeFiles.ts:117-135`)

- **Byte-exact: yes.**
  - `copyAside` reads the file as a Buffer (`fsp.readFile(file)`, no encoding) and writes that Buffer.
  - Test "copies the file byte for byte" uses a BOM, CRLF and `0xff`, and compares Buffers.
- **A failed copy blocks the save: yes.** `copyAside` returns false in each of these cases:
  - the read fails after the retries;
  - no name can be claimed;
  - the write fails (and the empty claim is removed).
  - On false, load logs and throws `WorldReadError` and never returns the lenient doc.
  - I checked every load caller at e8dd9207. None turns that throw into a save:
    - host `compile`, the watcher scheduler, `labelOnce`, `labelLater`, `annotate`, `get` and `read` let it reject;
    - `drawFirst` catches it, but only logs, and never compiles or saves;
    - `designer.open` turns it into `DESIGN_OPEN_FAILED` before `mutate` saves;
    - `world:design-get` maps it to DESIGN_NOT_FOUND;
    - `planFor` rejects.
  - Test: "…cannot back the file up fails closed with the fixed error, and nothing is written".
- **"Once per distinct content" cannot skip a needed backup.**
  - `copyAside` returns true without copying only when the legacy `.bad` or a numbered backup holds exactly the same bytes (`held.equals(bytes)`).
  - The legacy `.bad` is never pruned. A numbered match can only be pruned by a later move or copy of the *same* file, which happens on a later load.
  - While nothing has saved, the file itself still holds the dropped item.
  - Every writer in this version loads first, so the save that removes the item comes right after a load whose `copyAside` returned true at that moment.
  - To age the matching backup out between that check and that save would take 5 more backups of this file in that window. I found no such path.
  - Test: "…backs the file up once per content…" does 3 loads across two store instances, then a save, and finds exactly one backup that holds the item.
- **Race between two loads.** The host's `get` and `read` are not under `serial`, so two loads of one file can overlap, and main and the host can both load a design.
  - The worst case is two identical backups. Each claims its own name, and an equality check never matches a half-written backup.
  - The cost is one extra slot in the rotation, not a lost item.
  - See N2 for the re-read.
- **Newer worlds get no copy** (`:224-226`). That is correct, because this version never writes them:
  - `save` checks `isNewerOnDisk`;
  - a store that has not loaded the file reads it;
  - M1 now makes a failed read refuse the save.

### X1 in detail (`annotations.ts:256-276`, `:280-291`)

- **Held file:**
  - `retryLocked` makes 5 tries over about 1 s.
  - Still held: the raw error goes to the log, and `WorldReadError('ANNOTATIONS_READ_FAILED')` is thrown inside the file lock, before `writeAtomic`.
  - Only ENOENT starts empty.
  - Tests: held briefly (lands beside the first note); held throughout (refused, bytes unchanged, no path in the message); a folder in place of the file (refused at once, with no wait).
- **Does not parse:**
  - `moveAside` runs first. Only `true` lets the add start fresh; `false` refuses.
  - Tests: a truncated note gets moved aside and its bytes are checked in the `.bad`; when every name is taken, the add is refused and the file is unchanged.
- **Failure on the move-aside:**
  - claim fails: `null`, so false;
  - rename fails after the retries: the empty claim is removed, then false;
  - both paths refuse.
  - A move-aside that succeeds but is followed by a failed `writeAtomic` leaves no live file. The notes are in the `.bad`, not destroyed.
- **Lock during the re-read** (`annotate`, `worldHost.ts:963`: the display `list` after the add):
  - `list` is lenient. A file held through the retries reads `{}`, so the merged doc and the saved world lack person claims.
  - That is a display gap until the next merge. The annotations file, the source of truth, is not touched: no write path builds the file from a doc's claims.
  - `withAnnotations.save` for designs behaves the same.
  - No data loss.
- **Two adds at the same time:**
  - in one process: the host's `serial(key)`, the store's keyed lock and the file lock;
  - across processes: only main's adoption writes this file, and it is round 2's topic.
  - The lock-deadline fallback (going on without the lock after 2 s) is pre-existing WPA design.
  - Nothing new here.
- **Residual, the case not covered:** a file that parses but that this version can only partly read. That is N1.

## New issues in code this round touched

### Critical

None.

### Important

**N1. An annotations file that parses but holds notes this version cannot read is overwritten by the next add, and no backup is made: the I1 pattern, in the person-made notes.**

- Where: `annotations.ts:275`, where `readForWrite` returns `cleanFile(parsed)`, and `:287-289`, where `add` writes it whole.
  - `cleanFile` (`:62-71`) silently drops:
    - a top level that is not an object;
    - an entry that is not an array;
    - any claim that `cleanClaim` rejects (an unknown `state`, no evidence of a known `kind`).
- Repro: I ran a probe test against e8dd9207.
  1. `{"b1":[{"text":"a person note from a newer build","state":"verified","evidence":[{"kind":"screenshot","ref":"x"}]}]}`, then `add('k','b2',…)`. The file becomes `{"b2":[…]}`: b1's note is gone, and there is no `.bad`.
  2. `{"version":2,"items":{"b1":[…]}}`, then add. The file becomes `{"b2":[…]}`, with no `.bad`.
- Why it matters:
  - These are notes a person typed. They are not regenerated by a compile.
  - The M6 refusal only covers a world file that carries a newer `version`. A newer build that adds an evidence kind or a claim state without bumping the world version is the same scenario I1 was raised for.
  - The new doc comment (`:4-6`) and the X1 goal ("a writer never writes after a failed read") do not hold for this case.
- Fix (cheap, same shape as I1):
  - In `readForWrite`, when `JSON.stringify(cleanFile(parsed)) !== text`, call `copyAside(file, { now, sleep })` before returning, and throw `WorldReadError('ANNOTATIONS_READ_FAILED')` when it returns false.
  - The comparison is exact for files this version writes: same key order, and `writeAtomic` writes `JSON.stringify(all)`. So it fires only on content that is not in this version's form.
  - Alternatively, carry unknown entries and claims through verbatim, as `sources.ts` does with `unread`.
  - Add a test that loses nothing: the probe's two cases, each followed by finding the original bytes in a `.bad`.

### Minor

**N2. `copyAside` reads the file again instead of backing up the bytes that load parsed.** (`worldStore.ts:208` vs `storeFiles.ts:119`)
- If another writer replaces the file between the two reads, the backup holds the new bytes, while the returned doc came from the old ones.
- Not a loss today: every writer in this version loads first, and that load backed up the old bytes.
- Fix: pass the bytes that load already read (read them once as a Buffer, decode for the parse) so the backup is the loaded content by construction.
- The fail-closed test relies on the store's `readFile` seam not reaching `copyAside`. That test would need adjusting.

**N3. The M6 refusal reaches the pane as the generic ANNOTATE_FAILED.** (`ipc.ts:283-285`)
- Its catch passes through only NO_PART and 'No world with that key.', so `WorldSavedByNewerError`'s line never shows.
- Data-wise the refusal is correct.
- Route to the UI work: either let `code === 'WORLD_SAVED_BY_NEWER'` through, or hide the annotate control when `savedByNewer` is set.

**N4. The I1 backup fires only on `dropped`. The top-level fixes in lenient validation are not backed up** (`validate.ts:443-466`, `worldStore.ts:199`).
- These fixes are:
  - a non-hex cargo or process colour made grey;
  - junk `labelTokens`, `files*` counters or `runtimeHandSet` removed.
- So the next save persists the grey and the removals.
- Low stakes: the designer writes palette hex (`designPatch.ts:247`), so only an old or hand-edited file has these.
- If wanted, have `validateWorld` report "fixed" alongside "dropped" and back up on either.

## Tests

- Every new or rewritten test fails on the pre-fix code:
  - I1 (no backup existed);
  - fail-closed (load returned the doc);
  - M1 (raw EISDIR error / a write over the newer world);
  - M2 (no retry);
  - M3 (legacy file pruned);
  - M4 (newest pruned by stamp order);
  - M5 (stat-probe naming);
  - X1 ×4 (the old `read` returned `{}` and wrote over the file);
  - M6 (add and save ran);
  - M7;
  - M9;
  - I2 ×3.
- The two tests that pinned old behaviour (fail-open M1, the moveAside-rename sources case) were rewritten to pin the new behaviour, not deleted.
- The tests use the real fs. Races are simulated at the real window (inside `now()`, after the listing), and the assertions are on bytes and directory listings.
- Gap: no test covers N1's case. "drops what is malformed inside a readable file" checks `list` only, not the write that follows.

### Test run note (not counted against this round)

`worldKeyStability.test.ts` "any other rename error is not tried again" (unchanged by this round) asserts that an `add` takes under 90 ms. It failed once in the 17-suite coverage run (103 ms) and once in 3 runs of the file alone (130 ms). It passed 6 of 6 times run by itself with `-t`, at e8dd9207 and with 821d563e's `annotations.ts`, so this round did not cause it. It is a 90 ms wall-clock bound that misses under load on this laptop. Worth widening the bound or switching to counting `sleep` calls, but that is not a finding against this round.

## Out of scope (code this round did not touch)

- Design worlds are written by two processes, each with its own store and `newerOnDisk` cache: main through the designer, the host through annotate. This is pre-existing. M1 now makes the cold check fail closed, so the newer-world protection holds across both.

## Verdict

**APPROVE WITH FIXES.**

- **Original findings:** all 13 fixed (I1, I2, X1, M1–M10), with M8 waiting on David's sign-off of the wording. None partly fixed, none not fixed.
- **New:** 0 Critical, 1 Important (N1), 3 Minor (N2, N3, N4).
- **Constraints met:**
  - main stays async with no `*Sync`;
  - 100% coverage on all 8 changed source files;
  - the WP4a hunks are minimal.
- **Before merge:** fix N1. It is in this round's new `readForWrite`, a few lines with one test, and closes the last path from an annotations file to a write that drops person-made notes. N2 to N4 can go to round 2 or be routed.
