Verdict: NEEDS FIXES (0 Critical, 2 Important, 1 Minor, 2 Info)

# WP7 re-review 4: fix round 4 (27cc1798..cf833ce9, worktree termpolis-wp7, branch t9/wp7)

Scope: the fix diff (7 files, +163/-86): `tests/electron/_linearTime.ts` (rebuilt), its 4 callers, `src/main/world/compile.ts`
(`k8sName`) and one Go regex in `src/main/codeGraphExtract.ts`. I read the code and the implementer's logs
(`scratchpad\wp7r4\f20\run1..20.jsonl` / `.json`, `i2`, `a3`, `red.cmd`, `red.log`, `stress.js`) and ran my own analysis
scripts over those logs (`scratchpad\rr4\per.js`, `hist.js`, `low.js`). I ran no tests; the logs answered every doubt.

## Round-3 findings

| ID | Verdict | Evidence |
|---|---|---|
| NEW-I1 timing helper flakes under load | ADDRESSED for linear rules, with the 2.5-margin bar waived (reasoning below) | `_linearTime.ts:52-79`. All five steps are in: an untimed warm-up with `check` run there (`:54-58`); interleaved S/L rounds keeping each side's minimum (`:66-67`); n against 8n with a limit of 24 (`:32-33`); re-measuring while the ratio sits in [24, 48), up to 15 rounds (`:72-73`); no `expect` in a timed region (`time()` `:44-48` only calls `read`). The equal-window small block (`:70`, 8-64 reps) is an extra step and a good one. In f20 (20 loaded runs, 4300 checks), 0 failed, against 1 failure in 572 checks in round 3. **But the 8n change made the 6 detector checks vacuous: see NEW-I2.** |
| NEW-M1 k8s `name:` value on the next line | ADDRESSED | `compile.ts:140-142, 172-175`. The value is read again when it is a plain scalar indented deeper than the key. Pinned at `worldCompile.test.ts:+293-302`: plain, quoted with CRLF and trailing spaces, at the block's indent, a key, a blank line, end of file, and an empty name followed by a real one. Each branch is hit (the `i + 2 < length` false arm by the end-of-file case, `deeper > indent` false by `namespace`, the scalar miss by `app: x`). Still linear: a line is read at most twice, and the new `empty names` timing case pins that. |
| NEW-M2 Python deep-nest case guards nothing | ADDRESSED (dropped) | The case is removed from `codeGraphExtract.test.ts` (old `:246-248`). The indent path of `blockEnd` (`codeGraphExtract.ts:598-609`) is still bounded by the shared `scan.left` budget, which is why the case never separated the two versions. |
| Info: a bare `func` line takes the next line's `func` as its name | ADDRESSED | `codeGraphExtract.ts:386` adds `(?!func\b)` before the name group. Pinned: `func\nfunc Named() {}\nfunc\nfunc\n` gives only `Named`, and `func (s *S)\nfunc M()` plus `funcy` (`\b` lets `funcy` through). The lookahead is a fixed 5 characters and adds no backtracking. A bare `func` still takes any other identifier on the next line as its name. That was there before and is not valid Go, so it stays Info. |

## The central question: will these timing tests stay green on loaded CI and still catch quadratic code?

**The ratio check is sound as built, and I would not move to step counting or to 16n/48.** My reading of the f20 logs,
checked per check (215 checks × 20 runs):

- **The noise is random per check, not systematic.** The worst single ratio, 21.8 (block ends), comes from a check whose
  median over 20 runs is 7.4. The check with the highest median scores 10.1. The median of the per-check medians is 7.1,
  against 8 in theory. So the tail comes from load episodes, not from a rule or an input that is truly at 20. That is the
  case where the re-measure blocks work: they keep the minima, so a later clean round brings the ratio down.
- **The reported "lowest margin 1.10" is not the fail condition.** It is the ratio after the first 5 rounds. A linear check
  fails only if the minimum over all 15 rounds stays at 24 or more. That never came close (no check ever passed round 5).
  Above 3x its median: 1 in 1640 checks with t1 at the floor or above.
- **CI is very likely gentler than f20.** The stress put 4 vitest workers, 2 constant spinners, 2 bursty spinners and v8
  coverage on 2 cores. GitHub's Windows and Linux runners have 4 vCPUs and macOS has 3, running about `cores-1` workers.
  Coverage runs on Windows only (`.github/workflows/test.yml:190-195`).
- **The 2.5 bar is unreachable by construction, and I waive it.** The early exit stops at a ratio under 12, so a passing
  check logs a margin of about 2 at best. Idle linear rules measure about 8-10 (i2: worst 10.45). The implementer's
  argument in Concern 1 is correct.
- **16n/48 would not help the linear side.** The noise is multiplicative: f20 ratios run from 1/4 to 3x their median, so
  48/16 leaves the same 3x headroom as 24/8. It would double the inputs, past the 512 KB file cap (see NEW-I2), and double
  the run time. It would only widen the quadratic side, which is already safe.
- **Step counting would not reach the tight checks.** Step counting fits only the hand-written matchers. Most of the
  tightest checks are regex rules: blank runs in rs, java and go, Java `public`, Swift modifiers, the Go receiver. Only
  block ends and const arrows (`MethodMatcher` / `blockEnd`) could move. That is optional and not worth a round.
- **Quadratic detection holds up.** Load pushes ratios up (the large read pays more), so it works against a false pass.
  Red evidence (`red.log`: 7 failed, 1 passed; red.cmd ran on cores 6-9, with no spinners and `--testTimeout=0`) shows
  every known regression at 37.8-66 against 24. The one way through is the early pass (see NEW-M3).
- **The floor makes most idle checks absolute.** 157 of 216 idle checks have t1 under 4 ms, so they effectively check
  t8 < 96 ms at 512 KB. That is acceptable: 512 KB is `MAX_GRAPH_FILE_CHARS` / `MAX_DETECT_FILE_CHARS`, the largest input
  these parsers ever get, and 96 ms there is harmless.
- **Run time is an acceptable cost.** The 4 files take about 37 s idle, against about 6 s before (the tests sum to 34.2 s
  in i2). Spread over 2-3 CI workers, that adds about 10-20 s to each OS's unit job. The tightest wall-clock risk is the
  test timeout, not the suite total (NEW-I3).

## New breakage in the fix diff

### NEW-I2 (Important): the 6 detector timing checks are vacuous; the large input is over the detector's size cap

`worldDetectors.test.ts:164-165` keeps n = 64K. Under GROWTH 8 (`_linearTime.ts:32`), the large input is
`child_process.x = 1\nconst {}=require(` plus 8 × 65,536 pad characters, which is 524,325 or more. `detectBoundaries`
returns `[]` at once above `MAX_DETECT_FILE_CHARS = 512 * 1024` (`src/main/world/detectors/index.ts:17, 37`).

In every f20 run, all 6 checks (`require`/`import` × `" "`, `"\n"`, `"\r\n"`) log **t8 = 0.00-0.01 ms** against t1 = 7-43
ms, for a ratio of about 0. In round 3, 4n was 256 KB, under the cap, so this round removed a guard: the "two `\s*` in a
row" rule (3 s on main at 50k) can come back exponential and these checks still pass. The `none` check cannot tell,
because `[]` is also the expected answer. The red table has no detector row, which is why this went unnoticed.

Fix (test only):
- Time `detectBoundaries(F, src, DEFAULT_DETECTORS, Infinity)`, or use n = 32K.
- Better still, make the large result prove the scan ran: put a boundary after the pad (for example `...require(<pad>'child_process')` then a call) and check that it is found, so a cap or an early return fails the check.
- A raw `t8 > t1` sanity check in the helper is not safe: f20 holds a real check at t8/t1 = 0.84 (Go imports, t1 6.1 ms, t8 5.2 ms).

### NEW-I3 (Important): the slowest timing tests use most of the 30 s test timeout under the stress, and re-measuring would push them past it

`vitest.config.ts:61` sets `testTimeout: 30_000`. In f20 (`run*.json`), the worst times per test were:

| Test | Max of 20 runs | Median |
|---|---|---|
| `TS methods: calls with no body, ...` | **25.1 s** | 13.7 s |
| `C#: modifier lines, blank runs and a long where run` | **21.4 s** | 5.3 s |
| `ts reads long blank runs ...`, `Java: 30k public ...` | 14.2 s | |

The a1 design already lost a test to this timeout. The re-measure path (`_linearTime.ts:72-73`) can triple a check's
rounds. It fires exactly under the load that makes these tests slow, so a check that needs it inside `TS methods` turns a
ratio rescue into a timeout failure. With 20 samples, 25.1 s is about the 95th percentile, and the bar is zero flakes.

The implementer split the every-language test for this reason but left these two whole.

Fix (cheap): give the linear-time tests a budget that covers the worst case. For example, `{ timeout: 120_000 }` on
`describe('linear-time rules')`, `describe('hostile input stays linear')` and the other timing `it`s. This matches the
config's own rule that a timeout "is a BUDGET, not a tolerance". Alternatively, split `TS methods` and the C# test with
`it.each`.

### NEW-M3 (Minor): the early pass can let a weak quadratic rule through under load, and the header comment says it cannot

`_linearTime.ts:71` passes any check whose ratio is under 12 from round 2 onward, on only 2 rounds of minima. Noise on
the small side is large in f20:
- 0.24% of checks with t1 at the floor or above read under 1/3.2 of their median;
- one real check read t8/t1 = 0.84 against about 8.

The weakest known regression, I1 `  a b(x) where }`, has a true ratio of about 38. 38/3.2 is under 12, so it would pass
early in roughly 1 run in 400 under f20-like load. A typical quadratic rule (about 64) needs a reading 5.3x low, which
never appeared.

This is not a flake; it is a rare miss on one OS of three. But the header (`_linearTime.ts:21-23`) says "A superlinear
rule fails every attempt", which is not true for the early pass. Either soften the comment, or let the early pass fire
only after the ratio is under 12 in two rounds in a row (or from round 3). That costs one large read on the checks that
pass early.

## Info

- **The k8s choice reads stricter than YAML.** `name:` followed by a blank line or a comment line, then a deeper scalar,
  gives `[]`. YAML would read that value as the name. This is deliberate, documented in the report and pinned by a test.
  No generator writes manifests that way.
- **The logged `margin` (24 / ratio) tracks the ratio at exit, not the room left before a failure.** A future reader of
  `TERMPOLIS_LINEAR_LOG` should read `first` and `rounds` together with it.

## Out-of-scope observations

None.

## Checks I ran

- `per.js` over f20: the ratio's min, median and max for each check across 20 runs, and the 30 highest (results above).
- `hist.js` over f20 and i2: ratio percentiles. In f20: p50 6.6, p99 14.4, p99.9 19.0, max 21.8. 3815 of 4300 checks
  exited at round 2, and 1020 had t1 under the floor (157 of 216 in i2).
- `low.js`: the distribution of each ratio over its check's median (low and high tails, above), and t8/t1 per label. Only
  the 6 detector labels have a median t8/t1 under 3; all 6 have t8 of about 0.
- I read `detectors/index.ts:17, 31-40` and `codeGraph.ts:303` (both caps 512 KB). No cap exists in `extractFile`,
  `scanLangImports` or `manifestServiceNames`, so the other timing checks do read their large inputs.
- ES2020 and async: the changed source lines are a lookahead and plain string or regex calls in synchronous parsers. The
  only sync I/O is the env-gated `appendFileSync` in a test helper. No renderer code and no MCP tools are involved.

## To approve

1. NEW-I2: make the detector checks read their 8n input: no cap, or n = 32K, plus a check that proves the scan ran.
2. NEW-I3: give the timing tests a budget beyond 30 s, or split `TS methods` and C#.

NEW-M3 is optional. No new stress round is needed for either fix. A focused run of `worldDetectors.test.ts` should then
log a detector t8 well above 0.
