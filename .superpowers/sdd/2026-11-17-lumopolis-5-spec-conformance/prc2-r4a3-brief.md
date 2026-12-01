# PRC2 round 4a, fix 3: lead's rulings on the Opus review of fix 2 (e0048b17..7599f93f)

The review is in `prc2-review.md`, section "Opus delta review R4a fix 2". Its verdict was LAND AFTER FIXES, with 1 BLOCKING, 1 IMPORTANT and 2 NIT.

## Why this round fixes the cause

This is the third round in a row that closes C declaration forms one at a time: R4a, then fix 1, then fix 2. Each round, the reviewer found another form the audit misses. David's rule is "fix things right the first time", so this round removes the cause instead of adding forms.

The cause: the audit tries to recognise every way C can declare a name, and C has too many. A list of forbidden forms can't be shown to be complete. A list of allowed uses can.

## Ruling R1, BLOCKING + IMPORTANT: replace the forbidden-form check with an allow-list of uses

### Part A: the audit pins every use of each protected name

For every name the audit protects (the job information-class constants, `napi_ok`, the local function names and the rest), it pins every place the name occurs in `winjob.c`. A pinned entry is the name's exact token context: say the 3 significant tokens before and after it, with comments and whitespace normalised away. You choose the exact shape, but it must be decided by tokens, not by line text.

**What fails:**
- Any occurrence that isn't pinned.
- Any pinned occurrence that's missing.

Those two cases cover:
- the struct-tag shadow, `struct data *JobObjectBasicAccountingInformation = (void*)3;`;
- the anonymous-struct, comma and `struct data *napi_ok` variants;
- struct-prefixed and implicit-int declarations of `number_of`;
- every form in the reviewer's table, without the audit parsing a single declaration.

**What changes for future edits:** a legitimate edit to `winjob.c` now has to update the pin in the same commit. That's intended: the change gets reviewed.

**Names built by macros:** keep or extend the existing refusal of token pasting (`##`) and of macros that could form a protected name, so a name can't appear without its literal token.

**The old checks:** keep the existing declaration checks and their tests. Every existing test must still pass. Where the allow-list now catches a case first, the test still has to refuse it; only the message may change, and then you update the expected message, never the expected outcome.

### Part B: make the compiler refuse the same input

Turn MSVC warning C4047 (a pointer and an integer of different indirection levels) into an error for `winjob.c` in `binding.gyp`, for example `/we4047`, and C4024 as well if it's relevant.

That way the BLOCKING input fails to build even if the audit someday misses it.

- **First**, run a build on the Windows CI and confirm the current `winjob.c` builds clean with the flag.
- **If it doesn't build clean**, report the warnings to me before you change any code to silence them.
- **Then** prove it: a sabotage branch with the reviewer's struct-tag line has to fail the Windows addon build. Give me the run id.

### Reds

One red per reviewer input:
1. the struct tag (both the named and the anonymous form);
2. the comma variant;
3. `struct data *napi_ok`;
4. the struct-prefixed `number_of`;
5. the implicit-int `number_of`;
6. three forms from the reviewer's table of your choice.

Each red must fail at 7599f93f for the right reason: the audit accepts the sabotaged file.

### Mutants

Mutants for the new check:
- the allow-list accepts any occurrence;
- the missing-occurrence check is dropped;
- the token normalisation keeps comments.

The usual gates apply: 0 survived, 0 invalid.

## Ruling R2, NIT 1

The `[[nodiscard]]` and nested-function reds were refused at base too, so rename them `pin:`. Assert that they are refused, not the exact message. The real red for the fix-2 rule is the empty attribute `[[]]`, so keep it, or add it if it's missing.

## Ruling R3, NIT 2

Noted. The divider drag (265 ms) and the layout overlap at 5120x2880 belong to package DRAG, not PRC2. A CI-1 attempt that fails only on those may be re-run.

## Gates (as in every round)

Report the run ids for each:
- red, then green on 3 OSes;
- coverage, plus `node .github/scripts/changedcov.cjs <coverage-final.json> 7599f93f <final>`: 0 missed, and a nonzero checked count;
- mutants;
- static;
- CI-1 as a draft PR into main, closed after its run.

Push to batch/prc2. Keep the wip refs until the delta review closes.

A Codex review follows once david-linux is online. Round 4b waits until 4a lands.
