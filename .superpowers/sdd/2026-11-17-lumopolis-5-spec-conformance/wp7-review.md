# WP7 review: lines for more languages

Reviewed 9dc50530..9c8eb565 (branch t9/wp7, worktree C:\Users\DavidEngelhart\repos\termpolis-wp7). Read-only; I ran the new unit tests with coverage and drove `langImports.ts` and `codeGraphExtract.ts` with concrete inputs (esbuild bundles, scripts under the scratchpad `wp7rev` folder).

## Verdict: Changes required

0 Critical, 2 Important, 9 Minor. The design is sound and most of the parsers are right on the inputs I tried. Two defects make lines that should not exist; both are small fixes.

## 1. Spec compliance

| Item | Result | Evidence |
|---|---|---|
| WP7 change: Python relative imports (`from .x import`) | ✅ | `from . import x`, `from ..pkg import y`, `from .sub.c import X` resolved correctly (probe). |
| Go module path from go.mod | ✅ | Longest module-path match, nested module ownership, `_test.go` excluded as target, `ex.com/p/sub` (nested module) correctly dropped. |
| Rust `mod` / `use crate::` (+ `super::`, `self::`) | ✅ | Probe over lib.rs, a.rs, a/b.rs, c/mod.rs, c/d.rs gave the right file for each form, including `super::super::c` and `use super::*`. |
| Java / Kotlin package imports | ✅ with defect I1 | Declared-package resolution, nested class, static member, wildcard, test source root all link. |
| P14 (only Python, Go, Rust or Java gets districts, buildings and lines) | ✅ | Unit tests per language, compile tests, e2e `python-only` and `go-only`. |
| "unit tests per language, plus e2e on python-only showing lines" | ✅ | `worldLangImports.test.ts` (34), `worldLangLines.test.ts` (12), e2e rows with line assertions between different buildings. 100% statements/branches/functions/lines on `langImports.ts` confirmed by my coverage run (395/395, 281/281, 48/48, 316/316). |
| Python-only and Go-only scenario rows (8 files, relative imports) | ✅ | Rows exist (3 parts each, 2 lines each). The matrix said 8 files; the fixture uses 3 buildings' worth. Minor, not a conformance break. |
| Std-lib, third-party and unresolved imports draw nothing and never make a part | ❌ in one case | I1: a Java or Kotlin import whose class is not found draws lines to the whole package. Std-lib and third-party are fine. |
| Main-process work async, no *Sync, no unbounded reads | ✅ | `goModules` uses `safeRead(deps.readFile)`, 256 KiB cap; scan is pure over text the compile already holds (capped at `MAX_DETECT_FILE_CHARS`). |
| No new MCP tools or description changes | ✅ | Diff touches none. |
| No wording changes | ✅ | None. |
| Compile time bounded | ✅ with a Minor (M1) | Linear scans, per-reference caches, 1000-folder go.mod bound. One quadratic regex (M1). |
| 100% coverage on Lumopolis files | ✅ | Reported for `compile.ts` and `stageCache.ts`, confirmed for `langImports.ts`. |
| Edge-matrix `group.ts:76` EXTS change | ✅ (different route) | EXTS untouched; resolved imports are fed as exact relative specifiers, which `resolveImport` tries first as the literal path (`group.ts:146`). JS/TS unchanged. |

## 2. Findings

### Critical
None.

### Important

**I1. A Java or Kotlin import whose class is not in the project links to every file of its package** (`src/main/world/langImports.ts:464-466`)
- Trigger: `import com.a.Missing;` where package `com.a` exists in the project but has no `Missing.java/.kt`. Generated code (protobuf, MapStruct, Dagger, build/ output) and classes from another module sharing a package prefix are common. Probe: Foo.java importing `com.a.Missing` got lines to `Bar.java` and to the test source `FooTest.java`.
- Kotlin variant: `import k.helper` (a top-level function in Utils.kt) also links the unrelated `Other.kt` in package `k`, and `import k.Nope` links both.
- Consequence: false lines (also from main code into test sources), against the rule "unresolved imports draw nothing". The `PACKAGE_LINKS` rule meant for wildcards is applied to single-name imports.
- Fix: keep the package fallback only for Kotlin files, only when the last segment starts lower-case (a top-level function or property), and prefer the files that declare that name (a one-line `fun|val|var <name>` check on text the scan already has, stored as a `kt:` ref or in `pkg` metadata). For Java, drop the fallback; a missing class draws nothing. Add a test: `import com.a.Missing` yields no line.

**I2. `#[path = "..."]` on its own line is not recognised, which is how rustfmt writes it** (`langImports.ts:193`, `:253`)
- Trigger: `#[path = "other/x.rs"]\nmod p;`. The attribute group in `RS_MOD` only captures attributes on the same line as `mod`. Probe: refs contained `rs:m:p`; the compile links `p.rs` if a file of that name exists.
- Consequence: a wrong line (to a coincidentally named file), contrary to the stated ruling ("a path attribute is skipped"). The test only covers the same-line form.
- Fix: scan the preceding lines: allow `(?:#!?\[[^\]\n]*\][ \t]*\n[ \t]*)*` before the optional `pub`, or look back from the `mod` match for contiguous attribute lines. Add a test with the attribute on a separate line.

### Minor

- **M1. Quadratic backtracking in `PY_FROM`** (`langImports.ts:139`, `\([^)]{0,4000}\)`). A 512 KB file of 32 000 lines `from a import (` with no `)` costs about 1.1 s (4000-char window per start). Bounded, one-shot per changed file and cached, but it is a main-thread stall that a hostile repo can cause. Fix: match the opening `(` only, then take the list with a manual scan or `indexOf(')')` bounded once per match; or cap the windows per file.
- **M2. BOM on line 1 defeats Python and Rust.** `\uFEFFimport os` and `\uFEFFuse crate::a;` match nothing because `^[ \t]*` does not skip U+FEFF; `goModulePath('\uFEFFmodule a/b')` returns null, which drops every Go line of the project. Java and Go source are fine (`trim()` and `\s` cover it). Windows PowerShell 5.1 writes BOMs by default. Fix: `text.replace(/^\uFEFF/, '')` in `scanLangImports` and `goModulePath`. Add a test.
- **M3. Python backslash continuation** (`from a import b, \` newline `c`): names after the backslash are lost (`[^\n;]*` stops at the newline), so a later submodule `c` is not linked directly (the package `__init__` or module is linked instead). Acceptable; note only.
- **M4. A project file named like a standard-library module** (`json.py`, `types.py`) at the root or beside the importer draws a line for `import json` from any non-package folder (probe: `a/x.py` -> `../json.py`). Python itself would do the same for a script folder on `sys.path`, so this is defensible; consider excluding the root lookup when the importer is inside a package tree.
- **M5. Rust workspaces:** `use other_crate::x` between workspace members draws nothing (only `crate::`, `self::`, `super::`, `mod` are followed). Within the spec; confirm it is the intended limit and say so in the release notes.
- **M6. Java multi-module builds:** two modules with the same package and class name resolve to the first file found (`byPackage` order) rather than the nearest source root. Rare; prefer the candidate sharing the longest path prefix with the importer.
- **M7. go.mod bound:** 1000 shallowest folders probed; a monorepo with Go modules deeper than that loses them silently. Acceptable. `Promise.all` over up to 1000 failed opens is unthrottled but ENOENT-fast.
- **M8. Kotlin in `codeGraphExtract.ts` inherits the existing O(symbols x file size) cost** (`lineOfIndex` per symbol, `:290`), and the `(...|\s)*` modifier group is quadratic on long whitespace runs. A realistic 200 KB Kotlin file took 12 s (Java 4.7 s for fewer symbols); 52 KB took about 1 s; 8000 blank lines before a class 0.36 s. This already affects Java and every other language, so it is not a WP7 regression, but Kotlin now reaches the same path for every `.kt` file in the code index and the world. Recommend a follow-up (running line index, anchoring the modifier loop with `[ \t]` instead of `\s`) and, if cheap, a size guard before `extractFile` for the world path.
- **M9. Test gaps.** No tests for BOM, CRLF, `TYPE_CHECKING` blocks, src layouts end to end, `#[path]` on its own line, an unresolved Java/Kotlin import, a hostile or huge input (ReDoS regression), or multi-source-root Java in a compile. The e2e covers Python and Go only (Rust/Java/Kotlin are compile-level). The matrix fixture says 8 files; rows use 3.

## 3. Parser correctness by language (probed)

- **Python:** `from . import x`, `from ..pkg import y`, `import a.b as c`, multi-line parenthesised lists with trailing comments, `if TYPE_CHECKING:` imports, `import os; import sys`, CRLF: correct. `__init__.py` packages, src layout (`pkg.b`, `pkg.sub`), namespace packages (no `__init__`), relative import above the top (dropped) correct. Imports in docstrings, strings and `#` comments: ignored. Misses: one-line `if x: import y` (accepted gap), backslash continuation (M3), BOM (M2).
- **Go:** grouped, single, aliased, dot, blank, raw-string imports read; comments and license blocks before `package`; `go:build` lines ignored; `vendor/` and third-party paths draw nothing; `internal/` links; `_test.go` files link out but are never targets; nested module ownership correct. go.mod BOM (M2).
- **Rust:** `mod x;` to `x.rs` or `x/mod.rs`, `use crate::`, `super::` chains, `self::`, `a::{b, c::d, self}`, globs, `use super::*`, nested block comments, raw strings, lifetimes vs char literals, `src/bin`, `tests/common/mod.rs`: correct. `#[path]` same-line skipped, own-line not (I2). Inline `mod a { mod b; }` treated as file-level (rare). `use` after a `{` on the same line is missed (rare).
- **Java and Kotlin:** package taken from the declaration, not the folder; multiple source roots, static imports, nested classes, wildcards, Kotlin aliases and `@file:` annotations correct. Multi-line annotation before the imports stops the header scan (accepted gap). Fallback defect I1.
- **Comments, CRLF, BOM:** comments and block comments hide imports in all five; CRLF fine in all five; BOM defeats Python, Rust, go.mod only.

## 4. Robustness and performance (measured on 500 KB inputs)

- Huge single line, binary with `.py` extension, `"""` x 160k, `;from a import b` x 30k, `from` + 500k dots, 80k nested `a::{`, 120k `use `, raw-string and `/*` floods, 125k `pub `, 250k blank lines in Go, 100k-path import blocks: all 12-160 ms. Nested use trees are capped at 64 paths. No ReDoS found other than M1.
- go.mod lookup: bounded (1000 folders, 256 KiB each, only when a Go file imports something, no glob). Correct and covered.
- Whole-package cap of 8: bounded edge growth; for Java and Go it makes a plausible but not exact choice for bigger packages (acceptable, see 5).
- Resolution is per reference and cached per folder (Python) or globally (Go, JVM): linear. The implementer's 5k-file benchmark (about 100 ms resolve) is consistent with the code.

## 5. Side effects

- **Kotlin in the main code index:** a necessary change (without a language `.kt` is never a part). Its regexes work on my probes (`fun` with generics and receivers, `companion object`, `fun interface`, `enum class`, `object :` expressions are not misread). Risk is only the pre-existing quadratic cost in M8. No change to other languages' behaviour. Acceptable for release with M8 recorded.
- **`STAGE_CACHE_VERSION` 7 -> 8:** correct and needed (a v7 cache has no `refs` and would draw no lines until each file changed). Cost is one full rescan per existing world. `isStageFile` validates the new optional fields and the round-trip test covers it. Watch for a concurrent bump in WP4a/WP5 at merge.
- `scanned` merge: resolved specifiers are appended after the JS/TS ones; duplicates are harmless to `withImports`.

## 6. The implementer's known gaps

| Gap | Verdict |
|---|---|
| go.mod outside the opened folder is not found | Acceptable (confined reads are a feature); note in release docs. |
| More than 1000 Go folders: only the shallowest probed | Acceptable (M7). |
| Package of more than 8 files links one representative file | Acceptable for Go and wildcards; see I1 for the Java single-name misuse of the same rule. |
| JVM header with a multi-line annotation stops the scan | Acceptable (Minor). |
| Python one-line `if x: import y` missed | Acceptable (no line, never a wrong line). |
| Kotlin now indexed by the main code index | Acceptable, with M8 follow-up. |
| STAGE_CACHE_VERSION merge conflict risk | Acceptable. |
| `#[path]` modules draw no line | Acceptable, but the detection itself is incomplete (I2). |
| Failures outside WP7 (accountsChooserE2eMock, worldGitHttps, worldKeyStability, renderer/world-export per-folder coverage thresholds, Node 20.16 Electron without `fs.promises.glob`) | Not WP7 defects. The per-folder 100% threshold failures and the missing glob in the local Electron must be cleared on the integration branch before release; WP7 cannot sign them off. |

## 7. Test quality

Strong on structure: 46 focused tests, 100% coverage, real compile-level scenarios, a stage-cache round trip, go.mod probing without a glob, and e2e line assertions between distinct buildings. Weak on adversarial and platform inputs (M9) and on negative cases for Java/Kotlin and Rust attributes, which is exactly where I1 and I2 live. Add the tests listed above with the fixes.
