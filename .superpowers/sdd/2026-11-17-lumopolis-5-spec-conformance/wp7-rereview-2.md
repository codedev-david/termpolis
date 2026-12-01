# WP7 re-review 2 (fix round 2, 3b9df414..e171dcd5)

**Verdict: NEEDS FIXES.** Important 1, Minor 4, Info 1. Out of scope: 2.

Scope: the one commit in `wp7-fix2-pkg.txt`, checked against `wp7-rereview-1.md`, `global-constraints.md` and the "Fix round 2" section of the implementer's report. Worktree `C:\Users\DavidEngelhart\repos\termpolis-wp7` (t9/wp7), read only.

## Findings

| # | Sev | Finding |
|---|---|---|
| I1 | Important | `MethodMatcher.read()` is quadratic when the first brace after a head is `}`: `text.indexOf('{', b)` runs again for every head. Old code was linear on the same input. |
| M1 | Minor | Unlisted change: a C#/Java/Swift declaration on line 1 after a UTF-8 BOM is lost (`\s` used to eat U+FEFF). |
| M2 | Minor | Unlisted change: a k8s `metadata:` line ending in `\r\r\n` (doubled CR) no longer finds its `name:`. |
| M3 | Minor | The timing tests won't flake, but they are weak regression guards. Two old rules ran only about 2x over the 1 s bound. |
| M4 | Minor | The stage-cache merge note is conditional, but main has already bumped to 8 with a different layout. The merge must use 10. |
| N1 | Info | "LF files unchanged" holds for TS/JS only. About 17% of LF C# files move start lines down past blank lines (a correctness gain). The report says 10 files. |

### I1. MethodMatcher regression (Important)

Code: `src/main/codeGraphExtract.ts`, `MethodMatcher.read()`, around line 179:

```ts
this.c = text[b] === '{' ? b : text.indexOf('{', b)
```

The facts are reused only while `e <= b`. When `b` is a `}`, each new line's head has `e > b`. `read` then runs again and scans from that `}` to the next `{`, or to the end of the file when there is none. So the comment "each stretch is read once a pass" doesn't hold for the scan to `c`.

Times at the 512 KB cap, synchronous in the main process (`fileSnapshot.ts:243`, `codeGraph.ts:279`):

| input (file) | old | new | 64k to 512k growth (new) |
|---|---|---|---|
| `'  a(x)}\n'` (ts) | 21 ms | 587 to 831 ms | 11, 31, 151, 587 ms (4x per doubling) |
| `'  a b(x)}\n'` (cs) | 37 ms | 519 to 701 ms | 15, 38, 126, 519 ms |
| `'  a(x): T}\n'` (ts) | 70 ms | 531 to 674 ms | 8, 37, 129, 531 ms |
| `'  a b(x) where }\n'` (cs) | about 40 ms | 419 to 551 ms | quadratic |

The first run reached 1056 ms (ts) and 880 ms (cs).

The round's goal was linear time, and these inputs were linear before the round. The clause has to look past a `}` (TS `[^={;]{1,120}` and C# `where\s[^{]+` both cross it), so `c` is needed. It just needs remembering.

**Fix.** Verified on a patched copy at `scratchpad\r2\fix\codeGraphExtract.ts`:
- Give `MethodMatcher` a `private readonly open = new NextOf('{')`.
- Reset it where `this.b = -1` is reset.
- Use `this.c = text[b] === '{' ? b : this.open.find(text, b)`.

Results of the patched copy:
- The four inputs above take 40 to 55 ms at 512 KB.
- A differential fuzz of new against patched gave 0 differences over 54,000 inputs in 9 languages, LF and CRLF.

**Test.** Add one to `describe('linear-time rules')`:
- `'  a(x)}\n'` (ts) and `'  a b(x)}\n'` (cs) at 512 KB, not 50k. At 50k the quadratic version still takes only about 11 ms and would pass.
- Or count `indexOf` calls instead (see M3).

### M1. BOM-led declaration lost (Minor)

Old modifier loops were `(?:public|…|\s)*`, and JS `\s` matches U+FEFF. The new `[ \t]+` / `^[ \t]*` does not, and `readFile(f, 'utf8')` keeps the BOM.

| input | old | new |
|---|---|---|
| `'\uFEFFpublic class A {}'` (cs, java, swift) | `class:A` | nothing |
| `'\uFEFFclass A {}'` (cs) | `class:A` | nothing |
| `'\uFEFFpublic interface IA {}'` (cs) | `interface:IA` | nothing |
| `'\uFEFFpublic enum E {}'` (cs) | `enum:E` | nothing |
| `'\uFEFFpublic sealed record R(int A);'` (cs) | `class:R` | nothing |

Real hit: `MSI-PAS-CORE\MSI.Core\MSI.Core.BusinessModel\DTO\MissingCommissionSearchRequestDTO.cs`, the only one in 12,668 real files. Visual Studio writes BOMs, and DTO files with no `using` lines start with the declaration.

**Fix:**
- In `extractFile`, drop a leading U+FEFF: `if (content.charCodeAt(0) === 0xfeff) content = content.slice(1)`. Line numbers don't change, and TS/JS gain too: their class rule never handled a BOM.
- Pin `'\uFEFFpublic class A {}'` for cs and java.

### M2. k8s `metadata:\r\r\n` (Minor)

`^metadata:[ \t]*\r?\n` can't consume `\r\r\n`. The old `\s*` could.

| input | old | new |
|---|---|---|
| `'metadata:\r\r\n  name: a\r\n'` | `a` | `null` |
| `'metadata:\r\n\r\r\n  name: a\r\n'` | `a` | `null` |

Doubled-CR line endings do exist in the corpus, for example `MSI-GATOR\...\GeoSpatialLookupSingleDto.cs` has `}\r\r\n`. A YAML file like that would lose every service name.

**Fix:** make only the head `^metadata:[ \t\r]*\n`. It runs once per `metadata:`, so it stays linear, and the block alternatives are untouched. Inside the block, a `\r\r\n` line already stopped the old rule, so parity holds.

Fuzz result (200k inputs): every other difference is the listed blank-line case. The new rule finds a name after a blank line where the old one found none.

### M3. Timing assertions (Minor)

Every new timing test uses an absolute `< 1000 ms` bound (`within()` in `codeGraphExtract`, `worldCompile` and `worldDetectors`; `within(1000, …)` in `worldLangImports`). Inputs are about 50k.

- **Flake risk: low.** New code runs these in a few ms (all 243 covering tests took 2.7 s). That is a 50x to 300x margin, enough for a loaded runner.
- **Regression detection: weak.** On this laptop:

  | old rule | time at its test size | margin over the 1 s bound |
  |---|---|---|
  | PY_FROM | 2054 ms | about 2x |
  | CP_NAMED | 2231 ms | about 2x |
  | MethodMatcher in I1 | about 11 ms | passes |

  A runner twice as fast lets the old regexes pass. The I1 regression passes at 50k.

- **Deterministic forms**, best first:
  1. **Step count.** Count work instead of time. Examples: wrap `text.indexOf` and `WS.test` in the matchers with a counter in a test build, or expose the `BlockScan.left` consumption. Then assert steps ≤ k·n. This is exact and never flakes.
  2. **Ratio.** Time n and 4n in the same test and assert `t(4n) / t(n) < 8`. A quadratic rule gives about 16, a linear one about 4. Add a floor such as `t(n) + 5 ms` for tiny times.
  3. **Bigger n with the same bound.** At 256 to 512 KB, old rules take 30 s or more and new ones 10 to 60 ms, so the 1 s bound has more than 15x margin on both sides. This is the cheapest change and is enough for this round.

### M4. STAGE_CACHE_VERSION (Minor, merge process)

The bump from 8 to 9 is right. `decls?` added in round 1 changed the stored layout, and a cache written before it would pass `isStageCache` and silently drop Kotlin top-level lines. The N6 test proves the rejection.

Versions so far:

| branch | commit | version |
|---|---|---|
| merge base | 9dc50530 | 7 |
| WP7 | 9c8eb565 (layout A) | 8 |
| WP7 | 3b9df414 (adds `decls`, still 8) | 8 |
| WP7 | e171dcd5 | 9 |
| main | 3b974058 (its own layout B) | 8, already |

Version 8 therefore names two different layouts. The report says "take max(main, 9) + 1 if main has bumped meanwhile", but main has bumped. The merge must set `STAGE_CACHE_VERSION = 10` and keep:
- both sides' fields and validation, including the `decls` checks;
- the N6 test, which uses `STAGE_CACHE_VERSION - 1` and so follows automatically.

If main bumps again before the merge, use main + 1.

### N1. LF and CRLF impact (Info, a correctness gain)

I ran a strict old-against-new classifier over 12,668 real files: termpolis src, termpolis-web, MSI-GATOR, CS2-Backend, MSI-CIM-Platform, Maestro, MSI-PAS-CORE, MSI-Flood and CorrespondenceApi.

| outcome | count |
|---|---|
| files identical | 3,806 |
| imports differing | 0 |
| symbols moved down past whitespace-only lines or a CRLF break (endLine unchanged) | 13,780 |
| end lines corrected | 4,239 |
| phantom methods dropped by the same-line dedup | 101 |
| unexplained | 2 |

The end lines were corrected because the old CRLF start sat on the namespace's `{`, so the namespace's end was reported. For example, `DeleteResponse` was 4-9 and is now 5-8.

The phantom methods are the record and primary-constructor "method" twins of a class.

The two unexplained cases:
- M1 above;
- `isFunction.js` `functionToCheck`, which is the listed `functionX` change.

TS/JS and LF: the 1,950 termpolis `src` and `tests` files are byte-identical old to new. LF C#/Java/Swift files do change: 1,780 of 10,773 LF files in the first pass, mostly from a blank line or a modifier-only line before a class, interface, enum or record. The old rule started the symbol on that blank line. This is the same improvement as the CRLF fix, but the report's "10 LF files" understates it. Mention it in the release note, since every C# world and code index will re-key some line ranges.

## The seven points

1. **Linearity.**
   - Every rewritten regex and hand matcher stays linear on adversarial input: whitespace runs, unclosed `(`/`{`/`<`, 512 KB single lines, `pub(\n`, `from \n`, CRLF runs, and so on. That covers all 11 extensions at 64k, 256k and 512k, and new code stays at or under about 225 ms at 512 KB.
   - Exception: I1.
   - `blockEnd`'s memo plus budget holds: 24 to 31 ms on unclosed `a() {` runs.
2. **Equivalence.**
   - The fuzz covered 9 languages, 54k random line soups, LF and CRLF.
   - With the listed edge lines removed, TS, Rust, Go, Kotlin, Python and Ruby show 0 differences.
   - Java, C# and Swift show only:
     - the blank-line and CRLF start shift;
     - the end-line fixes that follow from it;
     - same-line dedup changes, where a phantom method is dropped or a same-name declaration that the shift used to hide shows up.
   - Regex fuzz (200k inputs): PY_FROM differs only on `from <ws> import`, CP_NAMED never differs, and K8S differs on the blank-line case plus M2.
   - New differences found: M1 and M2.
3. **CRLF.** Confirmed as a correctness gain (start and end lines land on the real declaration). LF is unchanged for TS/JS but not for C#/Java/Swift (N1).
4. **Timing tests.** See M3.
5. **Stage cache.** See M4.
6. **Coverage.**
   - World files (`compile.ts`, `processes.ts`, `langImports.ts`, `stageCache.ts`) are 100/100/100/100 on the implementer's 68-file run. My 5-file subset shows only lines not reachable from that subset, and none of them are in the diff.
   - `codeGraphExtract.ts` sits in `src/main`, not a world folder, so the repo gate applies. It is met: lines and functions 100%, branches 188/192.
   - The 4 uncovered branches are unchanged old code: the range guard, a `)` at depth 0, the empty-name skip and the sort tie. Every new matcher branch is covered. The 100% rule is met for world code. The 4 old branches are optional cleanup.
7. **ES2020 and async.**
   - No `.at`, `replaceAll`, logical assignment, `Object.hasOwn`, static blocks or `#private` fields in the diff.
   - Nothing in `src/renderer` or `src/shared` imports the changed files.
   - No new sync I/O. `extractFile` stays synchronous CPU work, now bounded except for I1.

## Out of scope (unchanged code)

- **O1 (pre-existing, high impact).** The Go function rule `/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/gm` is quadratic, and it is the worst case seen. Old and new are the same, since this round didn't touch it:

  | input | 64k | 128k | 256k | 512 KB |
  |---|---|---|---|---|
  | `'func (\n'` | 389 ms | 1.7 s | 6.8 s | about 30 s |
  | `'func (a\n'` | | | | about 24 s |

  It runs synchronously in the main process. Fix with `\([^)\n]*\)`, or with the same NextOf cache for `)`. Worth a ticket before 2.0.
- **O2.** K8S takes a nested `    name:` under `labels:` as the service name. Old did the same when there was no blank line.

## Evidence

- Tests: the 5 covering files, with `PROMPT_COMMAND` and `TERMPOLIS_LIMIT_CHOOSER` unset and Git on PATH. 243 passed. The scoped-coverage threshold errors come only from the subset.
- Probes are in `C:\Users\DAVIDE~1\AppData\Local\Temp\claude\6c3e0b63df8cb4f2\6355b06f-46c4-49bb-9195-9ad9d43ad305\scratchpad\r2\probe\`:
  - `adv.mjs`, `cmp.mjs`: timing;
  - `realdiff.mjs`, `realdiff2.mjs`: real-repo differential;
  - `fuzz.mjs`, `fuzz2.mjs`, `fuzznf.mjs`: synthetic differential;
  - `rx.mjs`: regex differential.
- The patched I1 copy is in `...\scratchpad\r2\fix\`.
