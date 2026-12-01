# LINK report (branch t25/link in termpolis-e2efix, from origin/main 63f55ba7)

## Change
src/main/world/compile.ts, linkTests: a second map, sourcesByStem (non-test members by stem), built once next to byStem. When no resolved import has the test's stem and main's folder/package rule finds no single candidate, a stem with exactly ONE non-test source file in the world links to it. Where an import has the stem, nothing is added (unchanged), so the "one candidate, and it is the imported file" case stays the import link. Two or more candidates: main's rule unchanged. Linear: one extra pass over files, O(1) lookup per test.

## Stage cache
STAGE_CACHE_VERSION NOT bumped (stays 8). The cache stores a hash of linkTests output (`tests`), so an old cache whose links differ is re-judged by that hash; no format change.

## Tests (tests/electron/worldCompile.test.ts)
Existing ambiguous cases ("ambiguous package", "a resolved helper, ambiguous package", "no shared package") still give gap, unchanged.
Ported WP4a case (ae524f6f), outcomes under the new rule:
- packages/a/src/index.test.ts -> packages/a/src/index.ts: verified (three index.ts, same folder, main rule). Same as WP4a.
- packages/b/test/index.test.ts -> packages/b/src/index.ts: WP4a verified/built link; now GAP (ambiguous stem, no package.json, different folder). Expectation changed.
- tests/foo.test.ts -> src/foo.ts: verified (unique stem across folders). Same as WP4a.
- tests/index.test.ts: no link to any index.ts (ambiguous). Same as WP4a.
- tools/index.test.ts -> packages/b/src/deep/index.ts: linked by import only. Same as WP4a.
Also changed: "refreshes cached status when a new package boundary removes a test link" relied on a unique stem losing its link; it now adds src/billing/parser.ts (second candidate) so only the package boundary decides.

## Results
worldCompile.test.ts: 129 passed. Full tests/electron/world* run and tsc: see below.
worldCompile 129 passed; tests/electron/world* 57 files, 1765 passed, 7 skipped; compile.ts new lines covered.

## Controller checks (foreground)
- Typecheck: `tsc --noEmit -p tsconfig.node.json` as written exits 1 with 3 TS6307 errors (project-reference "file not listed" noise, none in src/main/world; the repo's own script adds `--composite false`). With the repo scripts: tsconfig.node.json --composite false exit 0, tsconfig.web.json --composite false exit 0, tsconfig.test.json exit 0. No type errors.
- Coverage of src/main/world/compile.ts (worldAcceptance, worldCompile, worldFirstMap, worldHost, worldReadCap, worldIpc; 376 tests passed): statements 100% (728/728), branches 100% (376/376), functions 100% (195/195), lines 100% (551/551).
- STAGE_CACHE_VERSION stays 8: compile.ts line 960 (`statusScoped = ... (prior as StageCache).tests === tests`) re-judges every building when the stored linkTests hash differs; the hash is built at lines 946-949 from testsByMember.

## Fix round 1
- M1: the any-depth map (sourcesByStem) now counts only files with `languageForFile(m) !== null`, the code-extension notion compile.ts already imports (used for unreadable-file counts). Main's same-folder/package rule is untouched. Tests: `tests/config.test.ts` + lone `docs/config.json` gives gap; a unique `src/config.ts` beside that json gives verified.
- M2: an empty stem never uses the any-depth rule (`stem === ''` guard). Test: `tests/.test.ts` with `src/.ts` gives gap.
- M3: the WP4a-port test asserts `tools/index.test.ts` is absent from the refs of packages/a and packages/b `index.ts`.
- All three new tests fail with the guards removed (mutation-checked).
- Results: 6 compile suites 379 passed; compile.ts 100% (stmts 728/728, branches 380/380, funcs 195/195, lines 551/551); tests/electron/world* 57 files, 1768 passed, 7 skipped; typecheck:node, :web (--composite false) and :test exit 0.
