# WP7 re-review, fix round 1

Reviewed 9c8eb565..3b9df414 (t9/wp7). Read-only. Ran worldLangImports, worldLangLines, codeGraphExtract, 88 tests, all pass. Probed the built `langImports.ts` with hostile inputs (esbuild bundle, scratchpad).

## Verdict: Approved

0 Critical, 0 Important, 6 Minor (new or carried). All six claimed findings are addressed.

## Findings claimed fixed

| Finding | Status | Evidence |
|---|---|---|
| I1 Java/Kotlin unknown import fans out to the package | ADDRESSED | `jvm()` now returns `[]` unless a file named after a segment exists or (Kotlin) a file of that package lists the segment in `decls`. Wildcard keeps `pick` and the 8-file cap. Java has no fallback. `decls` flows through `scanFile` and `isStageFile`. Tests: Missing, static-through-missing, `helper` vs `Nope`, file name beats top-level name. |
| I2 `#[path]` on its own line | ADDRESSED | `attrsAbove` walks back over whitespace and whole `#[..]`/`#![..]` (max 16, each <=1000 chars), the skip test covers same-line plus above. Probed: path above, path above a cfg, path then blank line then mod: skipped; the second `mod q;` is still drawn. One gap, see N2. |
| M1 unclosed `from a import (` | ADDRESSED | Regex ends at `(\(?)`; the list is read by hand with a cached `indexOf(')')` and a sticky line-rest regex. 32,000 unclosed lines: 62 ms. Same cursor for Rust `use` (cached `indexOf(';')`, same 2000-char semantics). |
| M2 BOM | ADDRESSED | `noBom` in `scanLangImports` (all five languages) and `goModulePath`. Test covers each language and go.mod, plus a compiled-world case. |
| M8 Kotlin/line-index cost | ADDRESSED for Kotlin and for `extractReferences` | `lineStarts` + binary search (checked: index 0 -> line 1, CRLF unchanged, `\n` is the only separator). Kotlin modifier loop is `[ \t]+` per modifier (deterministic: each alternative has a distinct first word, `fun` in both lists only backtracks one iteration per start); annotations `{0,8}`, receiver `{0,200}`. `extractReferences` run reading is equivalent to the old regex (digit-prefixed runs, `$`, whitespace before `(`, one name per run) and linear because the whitespace skip after a run is disjoint from the next run. Java is knowingly left quadratic (`JAVA_MOD` `\s`). |
| M9 test gaps | ADDRESSED for what was listed | Tests added for BOM, CRLF, unresolved Java/Kotlin, `#[path]` own line and bounds, hostile input, Kotlin top-level names (compile + cache). Still not covered: multi-source-root Java in a compile, `TYPE_CHECKING`, src layouts end to end (low value). |

## Kotlin behaviour change (modifier alone on the line above)

Not a regression in what is found: the `class`/`interface`/`fun` rule still matches on the declaration's own line, so the symbol is still indexed. Only its `startLine` is the declaration line instead of the lone modifier line above it, which is arguably more correct. Annotations on the line above still join the function rule. The test pins both. Cross-line backtracking: none left in the Kotlin rules. The function rule's `(?:@..\s+){0,8}` crosses newlines but is bounded at 8; measured 64k `@a` lines 20 ms.

## Regex and loop linearity (read and probed)

- `PY_FROM`, `RS_USE`, `RS_MOD`, `KT_TOP`, `attrsAbove`, the `close`/`semi` cursors: linear or bounded by 200/1000/4000/2000 per start. Probed: 32k unclosed `(` 62 ms; 8,000 mods each with 16 attributes 74 ms; 30 mods each with 16 x 1000-char attributes 17 ms; Kotlin 500 KB single line of `<a>` 26 ms.
- One pattern still backtracks, within a line, not across lines (N1).

## New or carried findings (all Minor)

- **N1. `PY_FROM` prefix is quadratic on `from` followed by a long run of spaces** (`from[ \t]+(\.*)(name)?[ \t]+import`): two adjacent `[ \t]+` around two optional empty groups. `"from" + 50,000 spaces` = 2.3 s, growth is n squared, so a 500 KB whitespace line would hold the main thread for minutes. Hostile input only, not touched by this round (the prefix is unchanged from 9c8eb565) and not what M1 described. Fix: make the second separator `(?<=[ \t])` or merge the groups, or collapse runs of 64+ blanks before scanning. `from .` + spaces, `from a` + spaces and Rust `use`/`mod` + spaces are fast.
- **N2. `attrsAbove` stops at an inner `[`**: `#[path = "x.rs"]` then `#[cfg(any(a, b[0]))]` then `mod p;` is not skipped (draws `rs:m:p`; a wrong line only if p.rs exists). The test claims nested brackets but not an attribute that ends in `])]` with an inner bracket. Rare.
- **N3. `KT_TOP` misses some declarations**: `class Box<T : Any>` (the `:` inside the bound ends the head, token `Box<T` fails IDENT) and same-line annotations (`@Ser data class Z`). Only matters for a Kotlin class or typealias imported from a file not named after it; the stem rule still catches the common case.
- **N4. Java `JAVA_MOD` remains quadratic** (30k `public` lines about 19 s), recorded by the implementer; Kotlin parity done. Keep it on the follow-up list.
- **N5. `{0,8}` annotation cap** on the Kotlin function rule drops a function with 9+ stacked annotations from the code index (rare).
- **N6. Merge watch**: `decls` was added to the version-8 cache shape without a bump, which is fine only while v8 has not shipped; if WP4a/WP5 bump the version at merge, keep the `decls` validation.

## Constraints

- No `*Sync`, no ES2021+ syntax (`replaceAll`, `.at`, `??=`) in the diff; `matchAll`, sticky `y`, `??` are ES2020.
- Coverage: `langImports.ts` 100/100/100/100 (lines/branches/functions/statements) from the two WP7 test files alone. The changed lines of `codeGraphExtract.ts` (`lineStarts`, `lineOfIndex`, `extractReferences`) are covered; the lines it shows uncovered (280, 306, 335-352) are pre-existing and covered by other files. `stageCache.ts` `decls` branch is covered (`decls: [3]` rejected); its uncovered line 56 is pre-existing and covered elsewhere.
- No new user-facing strings.
