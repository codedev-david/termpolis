Verdict: APPROVED (0 Critical, 0 Important, 2 Minor, 2 Info)

# WP7 re-review 5: fix round 5 (cf833ce9..02bf6db0, worktree termpolis-wp7, branch t9/wp7)

Scope: the fix diff (5 test files, +143/-80; no production source changed, `git diff src/` empty per the report and the
package stat). I read the code at 02bf6db0 and the implementer's stress logs (`scratchpad\wp7r5\l10\`, `l10b\`, 20 runs,
4300 checks, each line now carrying `trace`) and red log, and ran my own replay scripts over them (`scratchpad\rr5\a.js`,
`b.js`, `c.js`, `d.js`). I ran no tests: the logs answered every doubt.

## Round-4 findings

| ID | Verdict | Evidence |
|---|---|---|
| NEW-I2 detector timing checks vacuous (8n over the 512 KB cap) | ADDRESSED | `worldDetectors.test.ts` (new block after the destructured-require test): N = 32K, so 8n is about 256K; `atEnd` asserts `src.length < MAX_DETECT_FILE_CHARS` and that the only boundary found is `child_process.exec('end')` on the file's last line, so a cap, an early return or a skipped scan fails the check instead of passing it. `MAX_DETECT_FILE_CHARS`, `Boundary` and `b(kind, key, side, line)` are imported/defined at the top of the file. Logs: detector t8 is now tens of milliseconds (report: min 26, median 44 ms; the rows I read: 56-78 ms), against 0.00-0.01 ms in f20. Red: the old two-`\s*` regex fails at ratio 63.0; the round-4 form of the check passes against that same regex (vacuous, as found); lowering the cap to 200K fails all 6 via `atEnd`. |
| NEW-I3 slowest timing tests near the 30 s timeout | ADDRESSED (split, the second option offered) | Every multi-input timing test is now `it.each` with one `linear` per test (TS methods, C#, Java, Swift, JS imports, const arrows, method heads, Go imports and receivers, Kotlin, every-language x 10, k8s x 18, Rust use, Python from); examples moved into tests of their own with the same assertions. The single-input TS unclosed-blocks check runs at N/2 and still reads 61.7 against the pre-fix parser. l10b max per test 12.9 s (block ends), against 25.1 s and 21.4 s before. Residual headroom note under M-R5-1. |
| NEW-M3 early pass on 2 rounds; header overclaimed | ADDRESSED | `_linearTime.ts` loop: `clear = rounds >= CLEAR_AFTER && ratio < LIMIT / 2 ? clear + 1 : 0; if (clear === 2) break`, so the earliest pass is round 3. Because t1 and t8 are running minima, the second clear round adds one more small block, which can only lower t1 and raise the ratio: the rule is strictly harder for a quadratic to slip through, as intended. The counter resets on a non-clear round and also works inside a re-measure attempt. The header now says the early pass is the one way a superlinear rule can still pass and gives odds. |

## New breakage in the fix diff

None at Critical or Important.

### M-R5-1 (Minor, non-blocking): the near-miss at 23.8 is a real but small flake risk; harden the re-measure path cheaply

This answers the implementer's Concern 2. The near-miss (`l10\run1`, Go `unclosed "func (a\n"`) has this trace (t1 ms per
read, t8 ms):

`[6,145] [16.9,176] [21.3,142] [21.2,154] [21,145]` -> min t1 6.0, min t8 141.8, ratio 23.8 at round 5.

Across its 20 runs that check's clean t8 is 47-60 ms and its median ratio 5.4. So the t1 side was normal; the 8n read was
inflated about 2.5-3x in all five rounds (a load episode of a second or so). The check would fail only if its ratio were
still at 24 or more after rounds 6-15, i.e. if the same episode outlasted two more attempts. The data have never
exercised that path: in 8600 loaded checks (f20 plus l10/l10b) no linear check went past round 5, so the rescue rate of
the re-measure is unmeasured. Tail of the round-5 ratio (402 checks that reached round 5): 12-14: 108, 14-16: 49, 16-18: 13,
18-20: 8, 20-22: 2, 22-24: 1, 24+: 0.

My estimate: under f20-like stress, about 1e-4 checks per check reach 24 at round 5, and a fraction of those would not be
rescued, so on the order of 1% of 3-OS pipelines; on real runners (no spinners, 3-4 vCPUs, coverage on Windows only) an
order of magnitude less. That is not zero, but it is not shown either, and it does not need a redesign. I checked the
two alternatives an estimator change would offer, over all 4300 traces:
- the median of the per-round paired ratios is no steadier (max 22.9, p99.9 21.0);
- the minimum of the paired ratios is very steady on linear rules (max 12.0), but lets a 38-ratio quadratic through in
  207 of 4300 replays at a fail line of 12, so it costs detection.

Cheap hardening (test-only, recommended before the release gate, not a blocker for this task):
1. Make the re-measure time-budgeted instead of a fixed 3 attempts: while the ratio is in [24, 48), keep running 5-round
   attempts until either it drops under 24 or the check has spent about 10-15 s re-measuring. This targets exactly the
   observed mechanism (a persistent 8n inflation). It costs nothing on the pass path, which never reached it. It cannot
   pass a quadratic either: more rounds only move t8 toward its true value (38-66 times t1) and t1 lower.
2. Give the timing `describe`s `{ timeout: 120_000 }` so the longer re-measure can never become a timeout failure. The
   config calls the timeout a budget, so this weakens no assertion. It also covers Concern 3: block ends at 12.9 s max
   could approach 30 s if one of its rare re-measures coincided with that load.

If the controller prefers to ship as is, the gate is watchable: a failure prints `n=..., 8n=..., 15 rounds`, and that
message identifies this mechanism unambiguously.

### M-R5-2 (Minor): the header's early-pass odds are not reproducible from the logs without the replay script

`_linearTime.ts` header: "1 in 58 ... 1 in 250 ... 1 in 390 and 1 in 4300 ... none of 800". The replay script is not in
`wp7r5\` (`m3.js` is the source patch). My own replay (cumulative minima per round, each check scaled by q / its
median ratio over 20 runs) gives, at q = 38: one round 17/4300, two in a row 2/4300; on rows with t1 >= 10 ms, 2 of 952
pass two in a row (the header says 0 of 800); at q = 64, 0 either way. The order of magnitude agrees (rare, and much rarer
with the two-round rule), but the exact figures depend on how the scaling is done. Either name the method in one line
("ratios scaled by q / the check's median") or round the claim to "about 1 in 2000 at 38, none seen at 64". Comment only.

## Implementer's concerns

1. **codeGraphExtract.ts 4 uncovered branches (lines 597, 637, 669, 677): out of scope, does not block.** The 100% rule is
   enforced by path in `vitest.config.ts` thresholds: `src/shared/world/**`, `src/main/world/**`, `src/main/launchIntro.ts`,
   the launch-intro renderer files, `src/renderer/src/world/engine/**`, `src/renderer/src/components/World/**` and
   `src/world-export/**`. `src/main/codeGraphExtract.ts` matches none of them. It is the code-graph extractor that predates
   Lumopolis and falls under the global floors (97/96/95/96), which 4 branches of one
   file cannot move. The 4 branches predate WP7, every WP7 line is covered, and the new Python deep-nest test covers the
   indent budget stop at `:603` (`scan.left < 0`, BLOCK_SCAN_FACTOR 16 + 64K minimum: 800 triangular defs read about
   85M characters against a budget of about 5M, so the stop fires and the last defs end on their own line, as the test
   asserts). The WP7 files under `src/main/world/` are reported at 100% on all four measures.
2. **23.8 against 24: see M-R5-1.** A small residual risk with a cheap, detection-safe hardening; not a must-fix for this
   task given 0 failures in 8600 checks under a harsher load than CI.
3. **Block ends at 12.9 s max (median 3.2 s):** acceptable at 2.3x headroom; the timeout budget in M-R5-1 step 2 closes it.
4. **Carried items** (Go receivers past four lines, k8s column-0 comments, the N1 release note, `STAGE_CACHE_VERSION` = 10
   at merge): unchanged by this diff; they stay on the controller's ledger for the final review.

## Info

- The split tests keep every example assertion: I matched each removed `expect` to its new standalone test (Kotlin
  Split.kt, Java blank-run class B and the 5000-method interface, the method heads sharing a `{`, Go receivers and bare
  `func`, Rust `use crate::a::b`, the Python `from` forms, the k8s found case).
- One header line in `_linearTime.ts` runs about 150 characters ("... (one round: 3). Past the early pass ..."); lint
  passed, so it is style only.

## Out-of-scope observations

None.

## Checks I ran

- `a.js` over l10/l10b: 4300 rows, 214 checks; the round-5 ratio tail (above); worst checks by max ratio with medians
  (Go `func (a` 23.8 / median 5.4, tf `\n` 21.0 / 6.6, py `@a` 20.2 / 7.9); the traces of the 4 worst rows; 1561 rows
  with t1 under the 4 ms floor, whose t8 tops out at 84 ms against the effective 96 ms bound.
- Per-run dump of the Go `func (a` check (20 runs): t8 47-60 ms when clean; only run 1 had t8 >= 140 in every round.
- `b.js`, `c.js`: the paired-ratio estimators (above) and their detection cost against scaled quadratics.
- `d.js`: an independent replay of the early-pass odds (M-R5-2).
- Detector rows in l10/l10b: t8 of 56-78 ms in the rows I read, per-round reads up to 154 ms; the red log has the quadratic regex at 66 s for 8n.
- Read `codeGraphExtract.ts:581-610` (scan budget), `detectors/index.ts:17, 31-37` and `vitest.config.ts:61, 168-178`.
