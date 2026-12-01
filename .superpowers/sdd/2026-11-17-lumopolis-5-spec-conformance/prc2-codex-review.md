# PRC2 Codex review

## Round 1 (Codex on david-linux, e50bf766): LAND AFTER FIXES
- HIGH winJob.ts:82: createRequire() on an absolute path falls back to extension and directory resolution (x.node.js, x.node.json, x.node/index.js) when the binary is missing, so a planted file next to it runs as JS on first load. The export check runs after evaluation. Fix: require the exact file (existence + canonical path check, then process.dlopen).
- MED winjob.c:148: assign(job, NaN) passes both range checks and reaches the DWORD cast (UB). Reject NaN; raw-addon test.
- MED winjobStatic.test.ts:49: the forbidden-name scan reads only immediate children of native/winjob; a source in a subdirectory evades it. Scan every build source input recursively.
- MED winJob.process.test.ts:35: both native suites skip on Windows CI if CI=1 rather than CI=true, so a missing binary goes unreported. Make the fail-on-missing gate robust.
- MED winJob.process.test.ts:184: the pipe-close assertion starts a fresh 5 s timer after polling; use one deadline from terminate() for all observations.
- LOW winJob.test.ts:168: the cache test passes if every call returns null; assert a non-null first result and a single load attempt.

## Codex R2 review (e50bf766..b8e398de): LAND AFTER FIXES
- HIGH winJob.ts:102 P1: dlopen reopens the path after validation (TOCTOU: file or parent swapped between realpath and dlopen). Case-folded compare accepts a junction whose target differs only by case in a case-sensitive Windows dir. A canonical UNC resources root can pass.
- HIGH winjobStatic.test.ts:256 P2: info-class checked by spelling, not binding; a block-local declaration can shadow the allowed enum name with another value.
- MED winjobStatic.test.ts:129 P2: header names pinned, not what MSVC resolves (shadowed node_api.h could redefine constants); line rules miss adjacent string literals and pointer syntax split across lines/multiline comments.
- MED winjobStatic.test.ts:480 P2: a second import descriptor with the same DLL name overwrites the first, hiding an extra import; delay-import parser same (:488).
- MED winJob.process.test.ts:266 P4: membership poll can read zero after the deadline and pass; probes timestamped before they finish can straddle it.
- MED winjob.c:165 P5: 1.5 converted to DWORD before rejection (defined, but not pre-cast as ruled).
- LOW winJob.ts:164 P6: export validation outside tryLoad's catch; a throwing getter skips the cache and retries load.
- LOW winJob.process.test.ts:258: activeCount() -1 satisfies "count decreased"; an unrelated helper exiting can supply the decrease.
- P3 satisfied; distinct assign code, cancel exit code, pid-reuse comment present.

## Codex R3 delta review (b8e398de..1068988d): LAND AFTER FIXES
Codex on david-linux, read-only, job d07a14d72cfc13ab-3bd9539f7dac. The gemini fetch moved origin/batch/prc2 to 1068988d first. Context given: the R3 brief, the P3-5 ruling (no math.h; round trip) and the Codex R2 findings. No tests were run.
- HIGH winjobStatic.test.ts:319 (commaDeclares): the info-class check still verifies spelling, not the binding. The backward scan stops at a `}`, so in `T a = {0}, <allowed name> = <value>;` the second declarator is never seen as a declaration. A local value can then shadow the info-class constant while the source audit and the import pin stay green.
- HIGH winJob.ts:133: the exact compare still accepts a canonical UNC resources root. On an SMB-share install where both realpath.native calls succeed, the paths match and dlopen gets the network path. A mapped drive that resolves to that share does the same.
- MED winjobStatic.test.ts:369: the callback check counts occurrences but doesn't check where they are. The sole `js_assign` value use can move out of the property list and still pass. binding.gyp also leaves header resolution to the build environment: an earlier directory in MSVC's INCLUDE changes which header compiles while the audit passes.
- MED winJob.process.test.ts:262: probes are now timestamped after they return, but the deadline uses Date.now(). A backward clock step can let a death, pipe close or zero count first seen after 5 s pass. Membership before terminate is inferred from liveness, the total count and the later death, so an unrelated exit during terminate can satisfy it.
- MED winJob.test.ts:350: the short-name fixture fails (it doesn't skip) on Windows when TEMP is already the canonical long path. The case test covers an uppercase directory and a junction to the whole root, but not a case-variant junction below the root.
- LOW winJob.ts:143 (failureOf): if `assign` throws an Error whose `code` getter also throws, the throw escapes tryLoad's catch. The failure isn't cached and no warning is logged, so every call retries the load.
- Notes: captureConsole wraps warn, and winJob.ts reads console.warn when it reports, so the route works. There is no production loadWinJob caller or packaged addon entry yet (round 4), so the production warning path is not yet exercised. The header states the accepted TOCTOU limit accurately.
- R2 findings confirmed closed: the case-folded compare; adjacent literals and multi-line pointer syntax; duplicate DLL descriptors in both tables; activeCount() -1 accepted as a decrease. The pid conversion is defined for every double that reaches it, and fractions are rejected on the round trip. The R2 import pin text is byte-identical.

## Codex R4a delta review (1068988d..abdfa6e0): LAND AFTER FIXES
Codex on david-linux, read-only, job d07a14d72cfc13ab-4a56ae0746f5. The gemini fetch moved origin/batch/prc2 to abdfa6e0 first. No tests were run.
- MED winjobStatic.test.ts:426: the shadow check catches the brace-initializer case but misses a parenthesized declarator after the comma (it sees `(` right before the name). Recognize parenthesized declarators or reject them in the restricted grammar; add a regression case.
- MED winjobStatic.test.ts:416: callback value slots are pinned, but extra direct `js_*` calls still pass as CALLABLE. Require each `js_*` occurrence to be its function definition or its exact descriptor slot.
- MED winJob.process.test.ts:396: the live overflow case doesn't independently detect removal of the range guard alone (a DWORD converted back can never equal 2**32+pid; the out-of-range cast is UB, so "both guards removed wraps" is build-specific). The mutant-8 equivalence claim is false: assigning pid 0 to a closed job returns 87 with the guard and 6 without, because the handle check precedes OpenProcess. Add that behavioural check, keep the overflow case and the source pin, correct both comments.
- LOW winJob.test.ts:355: the 8.3 skip predicate treats any realpath change as an 8.3 alias; a case difference or a junction in a long TEMP runs the test without a short name. Verify a component actually expands from its short spelling; skip with a log otherwise.
- P4-1 not satisfied (parenthesized declarators, extra js_* calls). P4-2 not satisfied (range guard alone). P4-3 satisfied. P4-4 satisfied. P4-5 not satisfied (8.3 predicate). P4-6 satisfied. NITs satisfied.
