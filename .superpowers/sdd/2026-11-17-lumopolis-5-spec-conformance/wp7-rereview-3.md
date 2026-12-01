Verdict: NEEDS FIXES (0 Critical, 1 Important, 2 Minor, 2 Info)

# WP7 re-review 3: fix round 3 (e171dcd5..27cc1798, worktree termpolis-wp7, branch t9/wp7)

Scope: only the fix diff (7 files, +214/-92): `src/main/codeGraphExtract.ts`, `src/main/world/compile.ts`,
the new `tests/electron/_linearTime.ts` and four test files. The parsers' code fixes are correct and linear.
The one blocker is the new timing helper, which can flake on a loaded runner (measured, see NEW-I1).

## Round-2 findings

| ID | Verdict | Evidence |
|---|---|---|
| I1 MethodMatcher quadratic on `}` | ADDRESSED | `codeGraphExtract.ts:146` adds `open = new NextOf('{')`. `:156` resets it at the start of a pass. `:183` reads `text[b] === '{' ? b : this.open.find(text, b)`. `NextOf` (`:237-254`) recomputes only when `from` passes the cached hit, and `b` only moves forward within a pass, so the total work is linear. At 512 KB: 815 ms on round 2, 43 ms now (table below). |
| M1 BOM-led declaration lost | ADDRESSED | `codeGraphExtract.ts:655-656` strips U+FEFF after the empty check, so a file holding only a BOM still reads as empty. Line numbers are unchanged because the BOM is not a line. The test pins C#, Java, Swift, a BOM-only file, a TS class and Python imports. |
| M2 k8s `metadata:\r\r\n` | ADDRESSED | `compile.ts:138` `K8S_META = /^metadata:\s*$/` and `:139` `K8S_KEY_NAME` both end in `\s*$` per line. A line holding only `\r` trims to blank and is skipped. Two tests pin the doubled and tripled CR. |
| M3 weak timing guards | ADDRESSED as asked, but see NEW-I1 | Every `within` bound is now `linear()`/`grows` (`_linearTime.ts:28-33`). The tests separate the old code from the new well (red evidence below). They have also made the suite timing-sensitive. |
| M4 STAGE_CACHE_VERSION on merge | ADDRESSED (a note, no code) | `wp7-report.md`, "Fix round 3" notes: the merge must use 10. This is checked at merge time, not in this diff. |
| O1 Go receiver quadratic | ADDRESSED | `codeGraphExtract.ts:386` `/^func\s+(?:\([^)\n]*(?:\n[^)\n]*){0,3}\)\s*)?([A-Za-z_]\w*)/gm`. `[^)\n]` and `\n` are disjoint, so nothing backtracks inside another loop, and each head reads at most 4 lines. Each line is read by at most 4 heads. At 512 KB: 45,967 ms on round 2, 26 ms now. |
| O2 k8s label `name:` taken as service | ADDRESSED | `compile.ts:146-163` `k8sName` takes a match only at `lead === indent` (`:158`), the first-level indent under `metadata:`. A test pins a `labels: name:` placed before the real `name:`. It works with CRLF too: round 2 returned `["l"]` for a CRLF label-first manifest, and the new code returns `["crlf"]`. |
| N1 LF/CRLF impact | Info, documented | The report notes the C# start-line shift as a correctness gain. Nothing changed here. |

## New findings

### NEW-I1 (Important): `_linearTime.ts` can flake on a loaded runner, and the release bar is zero flakes

`_linearTime.ts:31-33` times the small input (n) three times, then the large one (4n) three times, and requires
`t4 < 8 * max(t1, 8 ms)`. A linear rule scores about 4 here, so the 8 ms floor gives no slack once t(n) is above
8 ms. These conditions take most of the margin away:

- The small and large runs happen in two separate time windows. A burst of contention during the large window
  (another vitest worker, the onnx threads, v8 coverage on Windows CI) shows up only in t4.
- Nothing runs untimed first, so the first small run pays for JIT tiering and flattening the cons string.
- `read` callbacks include `expect(...)` calls inside the timed region, for example `noSymbols(file)`.
- CI `--retry=2` (`.github/workflows/test.yml:192/195`) would hide a failure but still records a flaky test.

Measured with an instrumented copy of the 4 timing files that logs every `linear()` call (t1, t4, and margin
= 8·t1/t4, where a margin of 1 or less fails):

| condition | checks | failures | lowest margins |
|---|---|---|---|
| idle machine, 22 cores | 215 | 0 | 1.90 (I1 ts `a(x)}`), 1.97 / 1.99 (Go `func  (a b`, `func (a`), 2.07 (TS methods) |
| 44 threads of bursty CPU load, 3 runs | 645 | 0 | 1.66 (I1), 1.76 (Kotlin Ann.kt), 1.79 / 1.81 (I1) |
| 2 cores (`start /affinity 3`) with v8 coverage and 3 threads of bursty load, 3 runs | 572 | **1** | **0.84** (`every language reads 50k characters of blank runs` / rs: t1 8.2 ms, t4 runs 78/120/220 ms), then 1.08 (detector require `\r\n`), 1.17 (ts blank runs) |

The third row is close to a Windows CI runner: 4 vCPUs, the full suite in parallel, and v8 coverage. A test failed
there in 1 of 3 runs, and 13 more checks had margins under 1.4. Even idle, the worst margin is under 2x.
`codeGraphExtract.test.ts > linear-time rules > every language reads 50k characters ...` failed for real. It is a
parser that is not superlinear: on its own it gives a ratio of 4 to 4.5.

Fix, all in `_linearTime.ts`, with no change to the parsers:

1. Warm up: call `read(small)` and `read(large)` once each without timing them.
2. Interleave: time the pairs in turn, small then large, 5 rounds (S L S L ...), and keep the minimum of each.
   A burst then raises both sides, or the minimum discards it.
3. Use a wider gap: n against 8n, failing at a ratio of 24 or more. A linear rule scores about 8, giving 3x headroom.
   A quadratic rule scores about 64, giving 2.7x headroom. Round 2 measured 64K→512K ratios of 45 (I1 ts) and 108
   (O1 `func (`), so both would still fail. Halve n where the test budget needs it (most cases are 64K, so 8n = 512K
   at roughly 30-60 ms).
4. Re-measure before failing: if a ratio fails, repeat steps 1-2 up to two more times, and fail only if every attempt
   fails. Superlinear code fails every attempt, so this does not weaken the guard. Noise rarely survives three
   attempts.
5. Move the `expect`s out of the timed `read` callbacks: time the call, then assert on its result once.
6. Optionally, calibrate: time a known linear scan of the same strings (for example `s.split('\n').length` or a
   `/\n/g` count) in the same interleaved loop, and compare `(t8/t1) / (c8/c1)`. That cancels out machine-wide
   slowdowns.

Step counters would make the check fully deterministic only for the hand-written matchers (MethodMatcher, NextOf,
JsImportMatcher). Backtracking inside the regex rules can't be counted. So 1-5 (6 optional) is the practical
route. Rerun the 2-core, coverage, load row after the change to show the margins are back above about 2.5.

### NEW-M1 (Minor): a k8s `name:` value on the next line is no longer read

`compile.ts:139` requires the value on the same line. `metadata:\n  name:\n    nl-web\n` returned `["nl-web"]` on
round 2 and returns `[]` now. That is legal YAML (a plain scalar continued on the next line), but no
generator or human writes manifests that way. Either accept it (add a test pinning `[]` as intended) or note it
in the report as an unlisted change. No code change needed.

### NEW-M2 (Minor): the Python deep-nest timing case does not separate old from new

The report says this case doesn't fail on round-2 code either. It adds runtime and flake exposure without guarding
a fix. Drop it, or keep it with a comment saying it is a general guard rather than a regression test for a fix.

### Info: the `func \n` lines match the name `func`

A line holding only `func` followed by `func x` yields the symbol name `func`, because `\s+` crosses the newline.
That was there before round 3 and isn't made worse here. It is linear (60 ms at 512 KB). Noted, not blocking.

### Info: a failure that came from my setup

`worldDetectors.test.ts > scans a fixture file end to end` failed only in my scratch copy, because the copy has no
`fixtures/` folder. In the worktree it passes, as do all 232 tests in the 4 files.

## (b) The k8s indent reader on real manifests

I compared round 2 and round 3 on the 8 real manifests on disk
(`MSI-GATOR-K8/apps/*/base/{deployment,service,grafana,prometheus}.yaml`). All 8 give the same answer.
Synthetic cases:

| case | round 2 | round 3 | assessment |
|---|---|---|---|
| plain, quoted, single-quoted, tab-indented, 4-space indent, `metadata` after `spec` | name | same | unchanged |
| `labels:` with a nested `name:` placed before the real one | `lbl` (wrong) | `real` | fixed (O2) |
| CRLF, `labels` placed first | `l` (wrong) | `crlf` | fixed |
| column-0 `# comment` inside `metadata` | `[]` | `c0` | correct: YAML allows a comment at any column |
| `name:` value on the next line | `nl-web` | `[]` | NEW-M1 |
| multi-document `---` | per document | same | unchanged (`compile.ts:197` splits first) |
| `kind: List` with `items:` | `[]` | `[]` | never supported. The items are indented, so `^kind:` never matches. That is not a regression. |
| Helm `{{ include ... }}` / `{{ .Release.Name }}-svc` | `[]` | `[]` | unchanged. A `{{` value fails `[\w.-]+`, and a column-0 `{{- if }}` ends the block as before. |
| `...` document end, empty `name: ""`, `name: web # comment` | `[]` | `[]` | unchanged |

The line walk is linear: it shares the `i` counter with the outer loop, and a line at lead 0 breaks out so the outer
loop tests that same line again. Every adversarial k8s input took 11.3 ms or less at 512 KB.

## (c) Dropping Go receivers longer than 4 lines

This is acceptable and bounded. The Go spec allows one receiver parameter, and gofmt keeps it on one line. Even a
split `func (\n\ts *S,\n) M()` takes 3 lines. Only a receiver with comments or blank lines inside the parentheses
goes past 4, and that is pinned: `Four` is found and `Five` is not. The cost is at most 4 lines per head (26-41 ms at
512 KB on unclosed-receiver floods, compared with 46 s before).

## The 5 consecutive runs (the 4 timing files in the worktree)

All 5 passed with 232/232 tests. Durations were 6.8, 6.8, 6.2, 7.6 and 12.3 s. That was on an idle 22-core machine,
which is why the test didn't fail there. The loaded measurements above are what matter for the zero-flake bar.

## The probes at 512 KB (best of 3 at head, one run on round 2, ms at 64K / 128K / 256K / 512K)

| input | round 2 (e171dcd5) | head (27cc1798) |
|---|---|---|
| I1 ts `  a(x)}` | 18 / 44 / 209 / **815** | 6.7 / 13.4 / 22.0 / **42.7** |
| I1 cs `  a b(x)}` | 12 / 57 / 149 / **602** | 6.6 / 10.2 / 20.5 / **42.9** |
| I1 ts `  a(x): T}` | 13 / 30 / 136 / **491** | 5.3 / 12.0 / 18.9 / **40.7** |
| I1 cs `  a b(x) where }` | 7 / 22 / 81 / **341** | 5.3 / 7.7 / 16.5 / **23.4** |
| O1 go `func (\n` | 425 / 2,613 / 13,744 / **45,967** | 4.7 / 8.0 / 16.3 / **26.0** |
| O1 go `func (a\n` | 505 / 2,019 / 7,228 / **25,396** | 4.3 / 11.7 / 16.2 / **41.3** |

Other inputs at head, 512 KB: `func  (a b` 39.9, `func (` plus 3 filler lines 30.3, a long `func (` line 5.9,
a run of `func \n` 59.9, func plus whitespace lines 33.5, `func (\n\n\n\n)` 19.7. Every input grows linearly.

## Red evidence

- I1: at 128K→512K, round 2's ratio is about 18.6 against the limit of 8, so the new test fails on the old code.
  This matches the report (39.1 against 469.1 ms).
- O1: round 2's ratio is about 17.6. At 128K, the three unclosed inputs alone take more than 30 s, so the test
  would also hit the 30 s timeout.
- M1/M2: the BOM and `\r\r\n` pins fail on round 2. The k8s DIFF table above shows round 2's outputs.

## Coverage and ES2020

- `vitest --coverage` on `codeGraphExtract.test.ts` + `worldCompile.test.ts`:
  - `codeGraphExtract.ts`: 100% of lines. The uncovered branches at 596, 636, 668 and 676 are outside the diff.
  - `compile.ts`: every line in the diff is covered (137-163, 197-198). The uncovered lines 235-252 (`goModules`)
    are outside the diff and covered by other files.
- ES2020: the added lines use `trimStart` (ES2019), `startsWith`, `slice`, `charCodeAt` and `RegExp.exec`. There is no
  `.at`, `replaceAll`, logical assignment, private `#` or `hasOwn`. All of it runs in the main process or the world
  host, none in the renderer.

## To approve

Fix NEW-I1 in `_linearTime.ts` with steps 1-5. Then rerun the timing files under the 2-core, coverage, bursty-load
setup and show the worst margin is at least about 2.5 with zero failures. NEW-M1 and NEW-M2 need only a test pin
or a report line each.
