# SHELLFLAKE: shellAlone e2e flaky on Windows

## The failure (found by A2.1's retry audit, 2026-12-01)
`e2e/compaction-reprime.spec.ts:420` "answers false while a program runs on the shell's console" was flaky (failed first try, passed on retry) in 2 of 24 Windows copies of e2e-soak run 46682512054 (copies (1,6) and (1,3); head f266cfb on A2.1's diag branch, which does not touch shellAlone). Each copy logged "1 flaky; 2 skipped; 197 passed". Until main ea9d4e41 / db9c54fa, soaks retried once, so this was hidden.

shellAlone decides whether a terminal's shell is alone on its console (no program running). A wrong `true` lets agent features type into a running program; a wrong `false` blocks them. Either is a product bug until proven to be test-only.

## Required outcome
- Root cause from the logs of both copies (download them: `gh run view --job <id> --log`), plus the code path (search src/main for shellAlone).
- Decide: product race, or test race. Show it with evidence, not reasoning alone.
- Fix the root cause. Never loosen a wait or an assertion to make it pass.
- Design first: send the lead the cause and the fix before any code.

## Red
- A deterministic red at base where possible (a unit test with a fake process list or a held timer), on 3 OSes.
- An e2e soak of this one test on Windows, x24 at base (expect failures) and at head (0 failures, retry-free). Specs input: `e2e/compaction-reprime.spec.ts -g "answers false while a program runs" --`. The trailing `--` drops the workflow's --shard so every copy runs it.

## Gates (standard)
Same as opendiff-brief.md's Gates section, except: the branch is `wip/shellflake` from origin/main, and the matrix rows run on 3 OSes. If src/main changes, include tests/**/mainThreadScan* in the green unit run. Report under 300 words.
