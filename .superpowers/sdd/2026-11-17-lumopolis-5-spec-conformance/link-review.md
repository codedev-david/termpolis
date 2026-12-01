### Spec Compliance

- ✅ Spec compliant.
- Unique stem links verified at any depth: compile.ts:343-346 and 357-360 (the `else` branch takes the sole entry of `sourcesByStem`). It only runs when no resolved import has the test's stem (compile.ts:342 guard). Where an import has the stem, nothing is added, so the one-candidate-and-it-is-the-import case stays the import link, as required.
- Two or more candidates: the new branch cannot fire (`only.length === 1` is false), so main's folder/package rule is unchanged. The ambiguous-package tests were not edited in the diff.
- Linear: one `sourcesByStem` pass (compile.ts:344-346) and an O(1) lookup per test. No new quadratic work.
- Async main: no `*Sync` added.
- The changed test "refreshes cached status when a new package boundary removes a test link" (worldCompile.test.ts:1391) still tests what its name says. Before the boundary, `src/search/parser.ts` is the only candidate in the root package (billing sits in its own package), so it links verified. After `tests/package.json` is added the candidate set is empty and the stem is ambiguous (2 files), so it goes to gap. Only the package boundary decides. The old fixture would now stay verified through the unique-stem rule, so the second `parser.ts` is a necessary and faithful change.
- WP4a ports (worldCompile.test.ts:92-133) cover all five cases with outcomes matching the report. The one expectation change is `packages/b/test/index.test.ts`, now gap (the stem is ambiguous), which is correct under the ruling.
- STAGE_CACHE_VERSION not bumped, and the reasoning holds as far as the report states it. The brief says to bump "if the stage cache keys on linkTests output". The cache stores a hash of the linkTests output and re-judges on mismatch (report cites compile.ts:946-949, 960). I did not re-open those lines.
- ⚠️ Cannot verify from the diff: the 100% coverage claim and the cache-hash behaviour. The report's figures are 728/728 statements and 376/376 branches. Controller can re-run if wanted.

### Strengths
- A minimal, well-placed change: a 3-line map beside `byStem`, and a 4-line `else`. The doc comment on `linkTests` is updated.
- The test uses one fixture to cover unique-stem, ambiguous-stem, same-folder and import-only cases. The negative `not.toContain('tests/index.test.ts')` assertion across all three index.ts files is a good guard.

### Issues

#### Critical (Must Fix)
None.

#### Important (Should Fix)
None.

#### Minor (Nice to Have)
1. compile.ts:344-346: `fileSet` holds all building members, not only code. A `config.test.ts` with a unique `config.json` (or `.md`) now links verified. Main's `byStem` rule already had this property within a folder, but at any depth the reach is wider. Consider restricting to code extensions if the world holds non-code members.
2. compile.ts:359: with an empty stem (a file named `.test.ts`), a lone extension-less or dotfile source could match. Rare, and probably harmless.
3. worldCompile.test.ts:92-133: the report's "tools/index.test.ts" line is import-only, but the test only asserts the reverse ref list for `deep/index.ts`. It does not assert that `tools/index.test.ts` is absent from the other index.ts files. The `tests/index.test.ts` check does not cover it.

### Assessment

**Task quality:** Approved

**Reasoning:** The rule is applied only where there is a single candidate in the world, and main's ambiguous behaviour is untouched. The changed cache test still isolates the package-boundary effect. Tests are meaningful and cover the ported WP4a cases.
