# PRC2 round 4a, fix 2 brief (lead ruling, 2026-11-30)

Review: Opus delta R4a (1068988d..e0048b17), in prc2-review.md. LAND AFTER FIXES: 1 BLOCKING, 1 IMPORTANT, 3 NIT. Codex follows when david-linux is back. 4b still waits until 4a lands.

I confirmed B-1 at e0048b17. `DECLARABLE` takes all of `LOCAL_FUNCTIONS` (winjobStatic.test.ts:139-162), so a local function's name may be declared in any scope. A parameter declared `void number_of(void)` is a function pointer in C, and calling it reaches whatever address the caller passes. GetProcAddress is already in the import table, so this hole reaches any API.

## Must fix
- **B-1: a local function's name is declared only as that function, at file scope.**
  - Each name in LOCAL_FUNCTIONS has exactly one definition, at brace depth 0, with its fixed signature: pin the token sequence.
  - It is never declared anywhere else: not as a parameter, a local, a K&R parameter declaration, a struct member, or inside a block.
  - Add mutants for the parameter form, the K&R form, the block-local form and the struct-member form. Each must be caught by the audit.
- **I-1: a label in front of a declaration.**
  - commaDeclares skips a leading `name :` label at statement start, but never treats `?:` inside an initializer as a statement start.
  - Simpler and stricter, so preferred: the audit refuses any label at all, since winjob.c has none and needs none. Pick this unless it is unsound. Give the reason either way.
  - Add a mutant for the label form, and one for `?:` in an initializer that must still be read correctly.

## NITs
- N-1: the fsutil call in winJob.test.ts:450 runs only under GITHUB_ACTIONS. This laptop is monitored; nothing in the suite may enumerate system state locally.
- N-2: say in the process test's header that `0` and `-0` cover the range check alone, and `2^32 + pid` only the round trip and range check together.
- N-3: wrap winjob.c:30.

## Then
Red first, then:
- mutants (the 27 still killed, plus the new ones, 0 invalid);
- static;
- winJob and worldAcceptance on 3 OSes;
- the full Windows coverage run;
- CI-1 as a draft PR, closed after its run.

Send a cause report before the head's runs, and a report under 300 words. The Windows log line "the case-variant link test ran on win32" must be quoted from the final run.
