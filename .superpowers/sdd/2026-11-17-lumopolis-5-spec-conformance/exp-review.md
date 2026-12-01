# EXP review: the exported page (E4, E6, E7), the export save (S9) and the tours follow-up (T3, T12 export part)

Reviewer: task reviewer, 2026-11-23. Range 9dc50530..aeb748b2 on t11/exp, worktree `C:\Users\DavidEngelhart\repos\termpolis-exp`, read-only.
S9 is not in `edge-matrix.md` (no row names it), so it is judged against the report's own statement of it.

## What I ran

All runs used `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER` with `/c/Program Files/Git/cmd` on PATH.

| Run | Result |
|---|---|
| `vitest run tests/electron/worldExportIpc.test.ts --coverage` (include `exportIpc.ts`) | passed; 100/100/100/100 |
| `vitest run tests/shared/world/exportSanitize.test.ts tests/shared/world/askIndex.test.ts tests/renderer/worldExport/ --coverage` (include exportSanitize, askIndex, askBox, boot, controls) | 9 files, 340 passed; 100/100/100/100 |
| `vitest run tests/electron/worldAskQuality.test.ts` (the English quality gate) | 3 passed |
| Probe: 200k random ASCII strings, old tokenizer against new | 0 differences |
| Probe: tokenize 4.5 MB of mixed Latin, Hebrew and emoji; 5 MB `aB` camelCase | 3.5 s and 1.7 s, linear, no blow-up |
| Probe: the same backslash paths through `relativePath`/`sanitizeText` at 9dc50530 and at aeb748b2 (esbuild bundle in the scratchpad) | regression, see C1 |

## Spec compliance

| Item | Requirement | Verdict | Notes |
|---|---|---|---|
| E4 | No DecompressionStream: a clear "browser too old" message, not "damaged data"; floor Chrome/Edge 80, Firefox 113, Safari 16.4; no dependency | Met | Check runs right after DOM ready, before any block read (`boot.ts:83`); the unit test and two e2e tests (smart and keyword pages) pin it; no dependency; wording pending sign-off. |
| E6 | Ask finds names in non-Latin scripts and emoji-only names; English ranking does not regress | Met | NFC and NFD agree; Hebrew, Arabic, Cyrillic, CJK and Devanagari tokenize; emoji names fit by their whole name; ASCII output is the same as before (fuzzed); the quality gate passes; linear on huge input. One Minor (M3). |
| E7 | A POSIX world keeps a literal backslash in a file name; nothing outside the project shows more than its last name | **Not met** | The in-project case is fixed, but a POSIX path or text that starts with a backslash or climbs with `..\` is now shown whole. That includes this machine's own home folder, which 9dc50530 rewrote (C1). |
| S9 | An export or documentation save that gets `.html` added never replaces a file the dialog did not approve; races checked | Partly met | Numbered names work for both saves. The free-name check runs before the whole export, not just before the rename, so a concurrent save of the same name still replaces silently (I1). A stat error counts as free (M1). |
| T3 (EXP) | `setFlat(true)` cancels the running tour so no caption is written over the 2D map | Met | `viewer?.cancelActions()` bumps `tourToken` (`createWorldViewer.ts:660-663`), so a step that wakes from its dwell, or a `frame` that resolves after 3D comes back, returns before `renderCard`. |
| T12 (EXP) | `buildPage` returns `dispose()`; boot calls it on a failure after the page was built | Met | Removes the document keydown and window resize listeners and disconnects the ResizeObserver; called in `boot`'s catch. One leftover outside the listeners (M2). |
| Constraints | ES2020, single file, no fetch, no `*Sync` in main, 100% on changed lines | Met | No `.at`, `findLast`, `replaceAll` or `Intl.Segmenter`; `\p{}` with `u` only. Bundle target es2020 and the bundle check pass (report). Main uses `deps.fs.stat` (promises). Coverage 100% on every changed file. |

## Findings

### Critical

**C1. In a POSIX world, a path or free text that starts with a backslash or climbs with `..\` now passes the privacy boundary whole, including this machine's home folder.**
- Where: `src/shared/world/exportSanitize.ts:118-119` (`backslashKept`) and `:166-168` (the kept branch of `relativePath`). The test that pins it is `tests/shared/world/exportSanitize.test.ts:686`.
- Trigger: a Linux or macOS world. Any path field (members, floors, growth, `file`/`symbol`/`test` evidence, proposal buildings) or any free text (names, claims, captions, labels) holding a Windows-written path with no drive. Examples, base 9dc50530 against aeb748b2, Linux context `/home/dev`:
  - `relativePath('\home\dev\secret.txt')`: before `<outside the project>/secret.txt`, now `\home\dev\secret.txt`.
  - `relativePath('src\..\..\..\home\dev\.ssh\id_rsa')`: before `<outside the project>/id_rsa`, now unchanged.
  - `relativePath('/home/dev/repo/a\..\..\..\ann\x')`: before `<outside the project>/x`, now `a\..\..\..\ann\x`.
  - `sanitizeText('see \home\dev\secret.txt now')`: before `see <outside the project>/secret.txt now`, now unchanged.
  - On macOS (`/Users/ann`): `sanitizeText('see \Users\ann\Documents\plan.md now')` now leaks the account name `ann`.
- Why the text pass fails too: `knownPattern` still matches the home folder with either slash, as the header promises. But its `rewrite` hands the match back to `relativePath`, whose kept branch returns any path that does not start with `/` as it is. So the one pass meant to catch this machine's own folders "wherever they appear" now gives them back unchanged.
- Effect: a shared export can name the exporting account and folders outside the project. That breaks the binding rule ("paths outside the project never show more than their last name") and the module's own contract (header lines 21-24), and 9dc50530 got these cases right. Agent-written text (claims, evidence refs, proposals) is where Windows-style relative paths turn up on a Linux machine.
- Fix: keep a backslash only where it cannot be a separator that hides a climb or a root.
  - In `backslashKept`, return false when `p` starts with a backslash, or when any backslash-delimited part is `.` or `..`. For example: `/^\\/.test(p) || /(^|[\\/])\.\.?\\|\\\.\.?([\\/]|$)/.test(p)`.
  - Then `\home\dev\x`, `..\..\x` and `a\..\..\x` take the normalized path again, as before.
  - Change the test at `:686` to expect `<outside the project>/passwd`.
  - Add the five probes above as tests, both `relativePath` and `sanitizeText`, Linux and macOS contexts.
  - Cost: a real POSIX file whose name starts with `\` or holds `\..\` shows as outside the project. That is the safe side, the same trade the report already makes for outside names.

### Important

**I1. S9's free-name check runs before the whole export, not just before the rename, so concurrent saves to one extensionless name still replace each other without approval.**
- Where: `src/main/world/exportIpc.ts:190-197` (`asHtml`), called from `pickTarget` at `:276` and `:318`. The write is `fs.rename(part, target)` in `src/main/world/export.ts:302`.
- Trigger: the check happens when the dialog returns. The rename comes after the whole export: loading, sanitising and, for a smart export, embedding every entry, which takes seconds to minutes. Two runs can be in flight at once: `running` and `documents` are keyed per id, so an export and a documentation save, or two exports, can run together. Two saves both named `notes` in a Linux dialog both see `notes.html` free, both pick it, and the later rename replaces the earlier file. Any other program creating `notes.html` during the export has the same effect.
- Effect: a file the dialog never approved is replaced. The report's ruling rests on a window of "milliseconds between the check and the write", which is not the real window.
- Fix:
  - Reserve each picked name in a set inside `registerWorldExportIpc` until its run ends, and skip reserved names in `asHtml`. This closes the Termpolis-against-Termpolis case.
  - For the outside-program case, have `writeAtomically` take a `noReplace` flag for names `asHtml` made. With the flag it does `fs.link(part, target)`, which fails with EEXIST, then removes the part. On EEXIST, try the next numbered name. Keep `rename` where links are not supported (EPERM/ENOTSUP on FAT or exFAT).
  - At minimum, repeat the stat right before the rename.
  - Add a test with two concurrent `world:export` calls answering the same extensionless name.

### Minor

**M1. Any stat error counts as "free", so the guard fails open.**
- Where: `src/main/world/exportIpc.ts:194`, `.then(() => true, () => false)`.
- Trigger: stat fails with something other than ENOENT/ENOTDIR on an existing name. Examples: ELOOP on a link loop, EACCES/EPERM from a filter driver or a network share that refuses metadata but allows rename.
- Effect: that name is taken as free and the rename may replace what is there.
- Fix: count only ENOENT and ENOTDIR as free; treat any other error as taken and move to the next number. Add a test with an EACCES stat.

**M2. After a failed boot on a smart page, smart Ask keeps starting in the background.**
- Where: `src/world-export/boot.ts:96-99`. `smart` is created before `mountAskBox`; the catch at `:104-108` disposes the viewer and the page, but not this.
- Trigger: `mountAskBox` or `page.setAsk` throws on a page that carries the model.
- Effect: after `afterPaint`, `startSmartAsk` still decodes the model and creates an ORT session, tens of MB, on a page that shows only the damaged-data message. If it rejects, nothing handles it, so the page logs an unhandled rejection. It is not a listener, but it is work left running after a failed boot.
- Fix: in the catch, `smart?.catch(() => undefined)`. Better, build `smart` lazily behind a `failed` flag checked before `startSmartAsk`.

**M3. An emoji-only name with a variation selector doesn't fit the same emoji typed without one.**
- Where: `src/shared/world/askIndex.ts:93` (`plainName`).
- Trigger: a part named `❤️` (U+2764 U+FE0F) and the question `❤` (U+2764), or the other way round. Probe: `nameFit` gives 0.
- Effect: "No matching parts" for what the reader sees as the same name. Keyboards and pickers differ on adding VS16.
- Fix: strip `\uFE0E\uFE0F` in `plainName`. NFKC there would also fold full-width Latin (`ＡＢＣ`), which currently doesn't match `abc` either. That is optional.

**M4. Follow-ups outside EXP, noted for routing, not EXP defects.**
- In-app Ask (`filterWorld`, WP4a) does not get E6. The report flags this as Concern 1.
- The website docs may state a browser floor too (Concern 5).
- Route both to their owners so E6 and E4 aren't marked closed across the product.

## New user-facing strings (need David's sign-off)

1. `src/world-export/boot.ts:31`, `OLD_BROWSER`, on the exported page:
   "This browser is too old to open this Lumopolis page. Open it in Chrome or Edge 80 or later, Firefox 113 or later, or Safari 16.4 or later."
2. `docs/DOCUMENTATION.md:1945`, §31 Limits:
   "An exported world needs Chrome or Edge 80 or later, Firefox 113 or later, or Safari 16.4 or later. An older browser shows a message saying so. The documentation page opens in any browser."
   ("opens in any browser" is a broad claim. "any current browser" may be safer.)
3. Not a string, but a visible naming rule worth his nod: a save the dialog named without an extension, where the name is taken, is saved as `<name> (2).html` … `<name> (100).html`, then `<name> (<12 hex>).html`. The existing "Exported <file name>" toast shows that name.

## Verdict

**Spec compliance: FAIL** (E7 does not meet the privacy constraint; S9 partly met). **Task quality: NEEDS FIXES.**
Fix C1 and I1, then re-review. M1-M3 are cheap and best folded into the same round.
Counts: Critical 1, Important 1, Minor 4.
