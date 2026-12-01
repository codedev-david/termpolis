# LINK: test links that are unambiguous at any folder depth

## Background
The world compiler links each test file to the source it tests in `linkTests`, under src/main/world/. Find it with a grep for `linkTests` in src/main/world.
- **Main's rule** (c29dba5a, 287041db) links a same-stem test as verified only when no resolved import has that stem, and only in the same folder or the same nearest package.json. Otherwise the link is a gap, shown as unconfirmed.
- **WP4a's fix round 3** (ae524f6f, on branch t5/wp4a, NOT on main) replaced that with "the nearest member of that stem by folder depth, always". The controller rejected it: it calls ambiguous links verified.

The ruling is to keep main's rule and widen it only where it is unambiguous. WP4a's case shows the gap: `tests/foo.test.ts` <-> `src/foo.ts` in a repo with no package.json, the common mirrored tests/ and src/ layout this very repo uses, is a gap today.

## Wanted
- A test whose stem matches exactly ONE non-test source file in the whole world (one candidate, at any depth, across package boundaries) links verified. This holds when no resolved import of that test has the stem, and when one does and it is that same file.
- Two or more candidates follow main's existing rule unchanged. Every existing main test for the ambiguous cases ("ambiguous package", "a resolved helper, ambiguous package") must still give gap.
- Port WP4a's test cases from ae524f6f's worldCompile test. Use `git show ae524f6f` from any worktree. Keep each case where the new rule gives one answer: the unique stem across folders gives verified. Where WP4a expected verified for an ambiguous case, the expectation becomes gap. List each case and its outcome in the report.
- Keep it linear in the number of files: one stem-count map, built once.
- If the stage cache keys on linkTests output, bump STAGE_CACHE_VERSION by 1 from main's value, and say so.

## Where
- Worktree `C:\Users\DavidEngelhart\repos\termpolis-e2efix`. Run `git fetch origin`, then `git switch -c t25/link origin/main` (63f55ba7).
- Commit there. Do not push.

## Rules
Same as visflake-brief.md in this folder: commit format and staging, no npm install or npx, vitest environment (run main* suites alone), 100% Lumopolis coverage, async main, no subagents, and the EDR rules.

## Report
Write `link-report.md` next to this brief. Return only: status, commits, and a one-line test summary.
