# PRC2 review

## Round 1 (Opus, e50bf766)

Read-only review of `git diff 69c2b456...origin/batch/prc2` (8 files, +1089). Nothing was run locally. Evidence came from
CI: Tests run 46345119124 at e50bf766 is green, and the Windows unit job log (job 141608411303) shows all
6 real-process tests passing. Terminate meant dead at about 1 ms for root and (a)-(d), the pipes closed at 24 ms and
activeCount reached 0 at 24 ms. In the control, (c) and (d) were still alive 2083 ms after `taskkill /T`. The log also
prints the import table: KERNEL32.dll is the only static import and node.exe the only delay-loaded one.

**Verdict: LAND AFTER FIXES.** The addon and the loader are correct and nothing calls them yet. The two fixes below
are small test changes that make the EDR test and the mutant claims hold. Everything else is for round 2 to know.

### BLOCKING
None.

### IMPORTANT
1. **The EDR static test can be evaded, and the import-table check cannot see dynamic resolution.**
   tests/electron/winjobStatic.test.ts:18-40, :60-67, :162-175; native/winjob/winjob.c:183.
   - The source scan is a deny list of names. Three ways past it:
     - `QueryInformationJobObject(h, (JOBOBJECTINFOCLASS)3, ...)` is JobObjectBasicProcessIdList by number. It
       passes every check here, and so does the import table (QueryInformationJobObject is imported legitimately).
     - String or token building, such as `GetProcAddress(GetModuleHandleW(L"ntdll"), "NtQuery" "SystemInformation")`
       or `Proc##ess32First`, passes the name scan.
     - An alias such as `op = OpenProcess; op(0x10, ...)` (PROCESS_VM_READ as a hex literal) escapes the
       `OpenProcess\s*\(` argument check.
   - The import-table check (:165-171) only requires certain names to be present plus the deny list. It pins nothing.
     The static CRT already imports GetProcAddress, LoadLibraryExW/ExA, GetModuleHandleW, TerminateProcess and
     VirtualProtect (CI log), so dynamic resolution is invisible there.
   - Fix now (cheap):
     - Switch the source check to an **allow list** of the Win32 calls winjob.c may make: CreateJobObjectW,
       SetInformationJobObject, QueryInformationJobObject, AssignProcessToJobObject, TerminateJobObject, OpenProcess,
       CloseHandle, GetLastError, HeapAlloc, HeapFree, GetProcessHeap, ZeroMemory.
     - Assert that every QueryInformationJobObject call passes `JobObjectBasicAccountingInformation`.
     - Ban `GetProcAddress`, `GetModuleHandle*`, `LoadLibrary*`, `##` and any `#define` other than the two that
       exist.
   - Round 2 (guard test 5): the design's "dumpbin pins kernel32 to the expected list" is not met. Either pin the
     exact CRT and toolset list, or build the addon without the CRT so the list is only the addon's own calls.
2. **One surviving mutant is not equivalent: a failed default load must be cached.** src/main/winJob.ts:126-134 and
   :154; tests/electron/winJob.test.ts:168-178.
   - The no-deps path cannot inject a load. On the Windows runner the real addon loads, so no OS ever exercises "the
     default load fails".
   - If a survivor is the inner `try/catch` in tryLoad removed, the outer catch (:156) still answers null. But
     `cached` is never set, so every `loadWinJob()` call repeats a synchronous require of a missing file on the main
     thread. That is not equivalent.
   - Fix: test the default path's single attempt (for example `vi.mock('module')` around createRequire and count the
     calls), or correct the equivalence argument.
   - The "null without the addon" survivor (cache removed) is killed only on Windows, by `toBe(first)` at :171. Name
     the Windows mutant run that kills it rather than calling it equivalent.

### NIT
1. winJob.ts:11-12. The comment says the addon is never loaded from a user-writable folder, but the per-user NSIS
   install (`%LOCALAPPDATA%\Programs\termpolis\resources`) is writable by the user. This is no worse than
   Termpolis.exe and app.asar, but reword the comment.
2. winJob.ts:96-98. A throw from the addon is reported as 87, which is the same code OpenProcess returns for "no such
   pid". It is harmless while every non-zero means fall back, but a distinct code would help diagnostics.
3. winjob.c:170. `TerminateJobObject(job, 1)`: a distinctive exit code (for example 0xC000013A, or a Termpolis value)
   would let round 2 tell a Cancel apart from a crash in run reports.
4. winJob.process.test.ts:94-101, :154-160. `process.kill(pid, 0)` and the afterEach kill trust that pids are not
   reused. A reused pid could make the control's `alive.c` pass without proving anything, or the cleanup could kill
   an unrelated CI process. The odds are low; one way to close it is to have the stand-ins hold a lock file and
   check that instead.
5. winJob.process.test.ts:44. `TREE_MEMBERS = 6` counts (a)'s console host, which depends on how this Windows build
   behaves. A runner image change (Server 2025) could break it. A comment or a `>= 5` with the exact-set test kept
   separately would be safer.
6. Untested in this round: a breakaway request getting refused (Node cannot set CREATE_BREAKAWAY_FROM_JOB), and the
   GC-finalizer close. Both are acceptable, and round 2's claude/codex/agy smoke test covers the first.

### Round 2 must know (missed or understated by the author)
- **A GC'd job kills the run.** The External's finalizer closes the handle (winjob.c:49-56), and KILL_ON_JOB_CLOSE
  then ends every member. RunContainer must hold the WinJob strongly from spawn to dispose(), not only through a
  listener that might be removed.
- **Assign only in the spawn turn.** assign() opens any pid with TERMINATE. If it is called after the child's handle
  is released (after exit or close), a reused pid puts an unrelated user process in the job, and terminate() then
  kills it. There is no guard in winJob.ts:44; round 2 should enforce this structurally, so adopt(child) is only
  callable synchronously after spawn.
- **The race is real, and the gate is the only thing that closes it.** libuv calls CreateProcessW without
  CREATE_SUSPENDED, so the root runs while JS reaches assign. The author's finding in a206c7fe confirms it: a piped,
  windowsHide root starts a console host that joins the job only if the assign wins. The consequences:
  - Anything the root starts before assign is outside the job for good.
  - The TP_SO_FILE gate is mandatory, and the wrapper must start nothing before it, including the profile
    (`-NoProfile`).
  - worldClaudeExec (round 4) has no gate. It needs one, or the gap has to be accepted in writing.
  - The author's ConPTY claim is right: CreatePseudoConsole starts conhost/OpenConsole from Termpolis, so it is
    always outside the job. It exits on its own once its clients are gone, so it is not a leak.
- **The test's topology is not production's.** The test root is detached (no console) so the member count is exact.
  The production wrapper is piped with windowsHide, and its console host may or may not be in the job (see above).
  Do not copy the detached root into production: every console child of a console-less parent gets a new console
  of its own.
- **The utility process and chunks.** `app?.isPackaged` (winJob.ts:71) is undefined in a utilityProcess (procHost),
  so a packaged procHost would look on the dev path and silently answer null. Also `__dirname` (:74) becomes
  out/main/chunks once winJob is shared between bundles (out/main/chunks exists today). Pass `isPackaged` and
  `devRoot` (app.getAppPath()) explicitly.
- Electron loading is not proven: the addon was built against the CI Node headers and loaded in Node. Round 2's
  packaged or Defender step must load it in Termpolis.exe. NAPI 8 type tags on Externals need a recent Node; Electron
  43 is fine.
- Signing, extraResources, verifyPackagedResources and the main-thread allowlist entry (a synchronous require of the
  .node file) are all still round 2.

### Checked and fine
- N-API usage:
  - The type-tagged External with a finalizer is used correctly.
  - On a create_external failure, the code finalizes by hand.
  - On a type-tag failure, it closes the handle and leaves the free to the finalizer.
  - There is no double free.
  - close() is idempotent (the handle is set to NULL).
  - After close, the calls answer 6 or -1 rather than using a stale handle.
  - The finalizer runs only when the External is unreachable, so there is no use-after-free.
  - NAPI_MODULE_INIT is context-aware and safe in workers.
  - Externals cannot cross isolates, so there is no thread-safety issue.
- Error handling: GetLastError is captured before CloseHandle on the limits failure, and after OpenProcess and
  Assign. The process handle is closed on every path.
- Limits: only KILL_ON_JOB_CLOSE | DIE_ON_UNHANDLED_EXCEPTION, with no breakaway flags. The job is unnamed and its
  handle is not inheritable.
- OpenProcess asks for exactly PROCESS_SET_QUOTA | PROCESS_TERMINATE.
- The pid validation rejects NaN, Infinity, fractions, 0 and values of 2^32 or more.
- activeCount uses BasicAccountingInformation, never the pid list.
- None of the forbidden APIs appear. Imports are kernel32 only plus delay-loaded napi_* from node.exe (CI log).
- winJob.ts:
  - It loads only from an absolute path, and a relative result answers null.
  - Packaged: resourcesPath/native. Dev: native/winjob/build/Release. Never userData or temp.
  - It answers null off Windows, under the kill switch (read on every call) and when the addon is missing or the
    wrong shape.
  - Every entry point is wrapped in try/catch.
  - Nothing in src/, scripts/, e2e/ or package.json references it.
- The tests are not vacuous on Windows CI:
  - `CI === 'true'` together with win32 runs them.
  - A missing addon fails the first test, and need() fails the rest.
  - Both Windows vitest paths build the addon first: test.yml unit, and unit-run.yml through `hashFiles`.
  - They skip on the laptop.
  - Each of (a)-(d) is asserted alive before terminate and dead within 5 s after it.
  - The pipes closing proves that nothing still holds the run's stdio.
  - The control shows (c) and (d) surviving `taskkill /T`.
- CI:
  - The test.yml step only runs on `matrix.os == 'windows-latest'`, before vitest, using the node-gyp already in the
    lockfile.
  - release.yml and package.json are unchanged, and there is no signing change.
  - release.yml reuses test.yml, so tags get the build step for tests only and nothing is packaged.
- .gitignore covers native/winjob/build/. The electron-builder `files` (`out/**`, `assets/**`) do not pick up
  native/.

## Opus R2 review (b8e398de)

Read-only: `git diff e50bf766 b8e398de` and the full files. Nothing was run. I did not check the mutant or CI run ids (no network).

**Verdict: LAND AFTER FIXES** (one IMPORTANT, all in the test).

### Done as ruled, each with a red test
- **P1:** the `.node.js` file, the `index.js` folder, the symlink and the junction each turn red on the old createRequire (require of a `.node` file goes through `process.dlopen`, which the test spies on). The comment is fixed.
- **P5:** the raw test expects 87 where the old code threw a TypeError.
- **P6:** dlopen is called once across 3 failed calls, and a working first load is non-null and loaded once.
- **P3:** the gate's unit test fails against the old `CI === 'true'` gate. A workflow can't override `GITHUB_*`.
- **P4 and the NITs:** done as ruled.

### IMPORTANT
1. **The allow-list can be dodged by shadowing a callable name with a block-scope typedef.** winjobStatic.test.ts:118-127, :226-254.
   ```c
   typedef void* number_of(HANDLE, const char*);   /* block scope: shadows the function */
   number_of* close_job = *(number_of**)data;      /* data = (char*)napi_typeof + <the IAT slot of the CRT's GetProcAddress> */
   close_job(...);                                 /* name built from a hex char array */
   ```
   - Every name here is on the list.
   - None of the banned patterns appear: no `(*`, `)(`, `](` or `#`.
   - Only Win32 names have to be called directly, so `napi_*` and local function names can still be used as values.
   - The import pin can't see this either, because the CRT already imports GetProcAddress.
   - Fix:
     - Allow exactly one `typedef` (RunJob).
     - Allow local and N-API function names only as `name(`, except the 6 known value uses (the 5 `js_*` in props, plus `finalize_job`).
     - Add this mutant.
     - Correct the claim in winjob.c:27-30 and test:9.

### NIT
1. readImports (:480, :488) keys by DLL name, so a second `KERNEL32.dll` descriptor overwrites the first and hides its imports. The pinned gyp can't produce one, but the check should throw on a duplicate name.
2. **winJob.ts:105, the false arm, can't be reached on Windows.**
   - In production it can't be reached on any OS: :180 returns first, and loadAddonFile has no other caller.
   - Only Linux tests cover it.
   - Fix: pass the platform in as a parameter and test the `'linux'` arm on Windows, or accept the gap per OS.
3. **The check fails closed, but silently.** An 8.3 short name (`DAVIDE~1`), a subst or mapped drive, or a `\?\` prefix makes the real path differ, so the result is null and containment is off. Round 2 should log the reason for the refusal.

### Dodging P1
No new hole beyond the swap the comment already names:
- the TOCTOU between the checks and dlopen;
- a junction from `native` to `NATIVE` in a case-sensitive NTFS folder (it passes the lowercased compare);
- a hard link.

Each of these needs write access to that folder. A UNC path canonicalises to `\server\share` and matches.

### The two case-compare survivors
The agent's per-OS claims are right.
- **p1-case-sensitive-on-windows:** it is the Linux arm, so it is equivalent on Linux. The win32 case test kills it.
- **p1-case-blind-everywhere:** it is the Windows arm, so it is equivalent on Windows. The linux link test kills it.
- macOS runs neither test, and the code can't be reached there in production.

## Opus R3 delta review (b8e398de..1068988d)

Read-only: `git diff b8e398de 1068988d` plus the full files at 1068988d. Nothing was run, and no CI run ids were checked.

**Verdict: LAND AFTER FIXES** (0 BLOCKING, 2 IMPORTANT, 5 NIT). The loader (P3-1, P3-6) is sound. Both IMPORTANT findings are in the static gate and in the tests.

### BLOCKING
None.

### IMPORTANT
1. **The allow-list still lets N-API call a pointer the file computed.** winjobStatic.test.ts:12 and :337-408, with VALUE_USES at :140.
   - **Defect:** VALUE_USES counts how often each function name is used as a value. Nothing checks what goes into N-API's two function-pointer slots: the `method` field of a property descriptor and the finalizer argument of `napi_create_external`. A plain `void*` local can go in either slot.
   - **Scenario:** inside NAPI_MODULE_INIT an edit adds this:
     ```c
     char* code = (char*)props; code = code + <k>; void** value = (void**)code; void* data = *value;
     { "x", NULL, data, NULL, NULL, NULL, napi_enumerable, NULL },
     ```
     It can also pass `napi_create_external(env, job, data, hint, &external)`.
     - Every name is on the list, and each declared name is DECLARABLE.
     - None of the flagged patterns appear (no `)(`, `](`, `(*` or second typedef), and the value-use counts don't change.
     - MSVC C only warns about the data-to-function pointer conversion (C4152), and the pinned binding.gyp has no flags to make that an error.
     - N-API then calls `data`. With the finalizer route, it calls `data(env, data, hint)` with two arguments the file chose.
     - `data` can be read out of the module's own IAT, which the pin shows already holds TerminateProcess, VirtualProtect and GetProcAddress (from the CRT).
     - So the header's claim "nothing is called through a pointer" (:12) is false. This is the same class as the R2 typedef dodge.
   - **Fix:**
     - Pin the slots. `callsOf(tokens,'napi_create_external')` must equal exactly `[['env','job','finalize_job','NULL','& external']]`. The `props` initializer must match token for token: five entries, each with its own `js_*` in the third field.
     - Add both mutants.
2. **P3-5 has no behaviour test that can fail. The new P3-5 test is a text pin that is not labelled as one.** The pin is at winjobStatic.test.ts:647-659, the raw test at winJob.process.test.ts:353, and the guard at winjob.c:168-170.
   - **Defect 1:** every value in `[NaN, -1, 0, 1.5, 2**32, ±Infinity]` gets 87 even with both guards deleted.
     - Without the guards, 1.5 becomes pid 1 and 0 stays pid 0.
     - On x64, NaN, ±Inf and 2^32 convert to 0, and -1 to 0xFFFFFFFF.
     - `OpenProcess` returns ERROR_INVALID_PARAMETER (87) for a pid that doesn't exist, and for pid 0.
     - So the "1.5 stays" test proves nothing about the fraction check.
   - **Defect 2:** the pin's title says the fraction is rejected "before any conversion to DWORD", but the code it pins converts first and then compares.
   - **Scenario:** a mutant that drops `if ((double)pid != pid_value)` is killed only by the text pin. A refactor that rewrites the guard correctly but differently breaks the pin, while a wrong guard written in the pinned shape passes.
   - **Fix:**
     - Add live-pid cases on Windows CI. Start a sleeper outside the job, then:
       - `assign(job, sleeper.pid + 0.5)` must be 87 and `activeCount()` must stay 0;
       - `assign(job, 2**32 + sleeper.pid)` must be 87. Without the range guard, x64 truncation hands OpenProcess the live pid.
     - Retitle the static test as a pin of the shape ("the source keeps the range check, one conversion, then the round trip").

### NIT
1. winjobStatic.test.ts:16 and :339 say "the fixed seven" preprocessor lines, but DIRECTIVES (:158-161) holds six.
2. winJob.test.ts:352: on a Windows box whose TEMP is not an 8.3 path (8.3 names off, or a short user name), the precondition `realpathSync.native(shortTemp) !== shortTemp` turns the test red instead of skipping it. It holds on GitHub runners (`RUNNER~1`), so this is a false red on dev machines only. Skip with a message when TEMP has no short form.
3. winJob.ts:136 now loads `real`, not `file`. On Windows, libuv's realpath removes the `\\?\` prefix whatever follows it. If GetFinalPathNameByHandle ever answers `\\?\Volume{GUID}\…`, for example for a volume mounted only at a folder (I could not verify that offline), both sides still compare equal but `real` is relative, and LoadLibraryExW resolves a relative path through the search order. A one-line `if (!path.isAbsolute(real)) throw new WinJobRefusal(...)` closes this.
4. The comments at winJob.ts:193-194 and winJob.test.ts:23 say the mirror is installed "before anything loads this module" and "at its first line". It is installed at index.ts:397, after every import has run. That is enough today: the module logs nothing when it loads, and nothing in src imports winJob yet. Reword to "before the first loadWinJob call", and in round 4 keep that first call out of module-load time.
5. P3-5 does not follow the ruling's wording (`v == trunc(v)` before the cast). It is equivalent: in [1, 2^32-1] the cast is defined (C 6.3.1.4, the fraction is dropped), and calling `trunc` could add a CRT math import to the pinned table. The lead should record that this deviation is accepted.

### Confirmed
- **P3-1:** `real === path.join(realpathSync.native(root), ...inside)`, compared exactly, on every OS.
  - Both sides go through the same libuv call: CreateFileW with backup semantics, GetFinalPathNameByHandleW(VOLUME_NAME_DOS), then the prefix is removed.
  - So these canonicalise the same way on both sides and load: an 8.3 root, a subst or mapped drive (which comes back as `\\server\share`), a `\\?\` root, a junction to the whole root, a root in other case, and the drive letter's case.
  - A link anywhere below the root, or a folder whose case differs, changes the file's canonical path and is refused. A canonical path is unique, apart from a file hard link, which needs write access to the install folder.
  - Trailing dots and spaces can't occur, because `inside` is fixed and the root comes from the exe's location.
  - The case-fold arm and the platform branch are gone. The NATIVE test (winJob.test.ts:369) is red on the old lowercased compare.
  - The R2 case-sensitive-directory `native`→`NATIVE` junction is now refused.
- **Log mirror:** `captureConsole(console,'main')` sits at index.ts:397, at top level, so it runs when the main bundle loads. CAPTURED includes `warn`. Lines are buffered until initAppLog runs.
- **P3-6:**
  - Validation, the place check and the load all sit inside one try in tryLoad. Every exit is `off()` returning null, and `cached = tryLoad({})` keeps that result.
  - A throwing getter is read once, dlopen runs once, and one line is logged (winJob.test.ts:429).
  - "Half-loaded" means only that the DLL stays mapped: Node never unloads addons. Nothing calls into it, and the cache prevents a second dlopen.
  - The log holds the error code only, never the message.
- **winjob.c P3-5:** the code is correct. NaN fails the range test, and inside the range the conversion is defined. The only problem is the test (IMPORTANT 2).
- **P3-2:** checked against R2's typedef-plus-slot dodge, a block-local shadow, a parameter shadow, a shadow after a comma, split strings across a newline or a comment, `)(` across a comment, `$`, non-ASCII, digraphs, trigraphs, L-prefixed strings, `#`/`##` and casts. All are caught. A cast followed by `(` is caught by the `)(` rule. Apart from IMPORTANT 1, I found no other dodge.
- **The gyp audit** fails closed when the file isn't plain JSON, and rejects include_dirs, msvs_settings, cflags and a fifth define.
- **P3-3:** duplicate import and delay-import descriptors throw, including duplicates that differ only in case. A hand-built PE covers this on every OS.
- **P3-4:**
  - The helpers read the clock after each probe.
  - The fake-clock self-checks are red on the old clock-before-probe order.
  - A count of -1 fails as itself.
  - Membership is shown by each started pid dying, while a control process outside the job survives.
- **The new tests assert behaviour,** apart from the P3-5 pin (IMPORTANT 2).
- **Round 4:** extraResources must write `native/termpolis_winjob.node` in exactly that case, because the exact compare refuses any other case.

## Round 4a (Opus, 1068988d..abdfa6e0)

Read-only at abdfa6e0; nothing run. Two Codex R4a MEDs confirmed independently.

**Verdict: LAND AFTER FIXES** (0 BLOCKING, 2 IMPORTANT, 2 NIT).

### IMPORTANT
1. **A parenthesized declarator still shadows the info class.** winjobStatic.test.ts:424-428 (the `p` walk skips only `*`).
   - `DWORD pid, (JobObjectExtendedLimitInformation) = 9;` (Codex's case): the name's previous token is `(`, so it is never declared.
   - A second form needs no comma: `DWORD *(JobObjectExtendedLimitInformation) = (DWORD*)9;`. `(` follows `*`, not `)`, and is not followed by `*`, so every rule passes. MSVC C only warns (C4047) when the pointer reaches the enum parameter.
   - SetInformationJobObject then gets a class the file chose while the spelling pin stays green; the header claim at :15 is false.
   - **Fix:** skip `(` as well as `*` in that walk. `*(X)` then reaches DWORD, and `, (X)` reaches the comma and commaDeclares. Calls, `if (`, `sizeof(` and casts stay undeclared (their name isn't in DECLARES; casts start with a TYPE). The real file has no `*(` or declarator `,(`. Add both mutants.
2. **Mutant 8 is not equivalent, so P4-2's range guard still has no behaviour test.** winJob.process.test.ts:394-397, winjobStatic.test.ts:764-767, winjob.c:168-171.
   - Without line 168 the cast (169) runs before the round trip (170). For NaN, ±Inf, values ≤ -1 and values ≥ 2^32 it is undefined behaviour (C17 6.3.1.4p1, unsigned targets included; footnote 61 owes no modular reduction). "Equivalent" is a fact about MSVC x64 /fpcvt:BC codegen, not about C.
   - Even on that build, ±0 converts to 0 and passes the round trip (`0.0 == -0.0`). The handle check (171) then runs before OpenProcess, so on a closed job `assign(job, 0)` and `assign(job, -0)` answer **6**, not 87.
   - **Fix:** at :389, after `close`, expect 87 for `0` and `-0`; that kills mutant 8 on any build. Correct both comments. (My R3 claim that x64 truncation hands OpenProcess the live pid without the range guard was wrong: the round trip catches it, and `2**32+pid` kills only mutant 9.)

### NIT
1. winJob.test.ts:355 and :414-421: both skips can hide the test on Windows CI. Runners always have `RUNNER~1`, so under GITHUB_ACTIONS on win32 the 8.3 test should fail, not skip; locally, check that a component really expands from its short spelling (Codex LOW). Whether `fsutil setCaseSensitiveInfo` works on the runner is unverified: quote the "ran on win32" log line, or record that Linux carries the proof.
2. Extra direct `js_*` calls still pass (Codex MED). They are by-name calls to reviewed code, not pointer calls; tighten only if cheap.

### Confirmed
- Slots: props pinned token for token (one `napi_property_descriptor`, `props` named 4 times); the define and external calls are exact; with VALUE_USES at 1, each method's only value use is its slot. All 11 slot mutants hit the new messages, and the brace-initializer cases were red on the old commaDeclares. The `{`-after-`)` rule admits only function and `if` bodies.
- P4-3: red without the try; the Proxy hits the `instanceof` trap; the getter is read once.
- P4-4: with Date.now frozen at 0 the self-check returns a negative ms, not null (red). The header states the inference.
- P4-6: the real index.ts and a real appLog; nothing else in src or tests/setup.ts calls captureConsole, so it is red if index.ts:397 goes.
- Absolute path: the relative realpath mock reaches the new check after the compare passes.

- P4-1: **not satisfied** (IMPORTANT 1).
- P4-2: **not satisfied** (IMPORTANT 2; the pid+0.5 and 2^32+pid cases are sound).
- P4-3, P4-4, P4-6: satisfied.
- P4-5: satisfied in code; CI proof wanted (NIT 1).
- NITs ("six", absolute path): satisfied.

## Opus delta review R4a (1068988d..e0048b17)

Base 1068988d is an ancestor of e0048b17 (6 commits). Read-only; nothing run. Line numbers are at e0048b17.

**Verdict: LAND AFTER FIXES** (1 BLOCKING, 1 IMPORTANT, 3 NIT).

### BLOCKING
1. **A parameter of function type gets past the gate, so a computed pointer can still be called.** winjobStatic.test.ts:139, :162, :426-430.
   - In C, a parameter declared `void number_of(void)` has the type `void (*)(void)` (C17 6.7.6.3p8). Because LOCAL_FUNCTIONS is in DECLARABLE, a local function's name may be declared anywhere: in a parameter list, in K&R parameter declarations, or in a block.
   - Mutant: `static void close_job(RunJob* job, void number_of(void)) { number_of(); ... }`, called as `close_job(job, *(void**)data)`, with `data = (char*)&kRunJobTag + N`.
   - Every token is on the list. `number_of (` is CALLABLE, the declarator holds no `(*`, there is no `)(`, and only the `js_*` names are counted. The rule that `{` after `)` opens only a function body is also met.
   - MSVC accepts the data-to-function pointer conversion with a warning at level 4 (C4152). binding.gyp sets no /WX, and the gate forbids adding flags.
   - The module's own import table already holds GetProcAddress and LoadLibrary (from the CRT and the delay-load helper, see :83-86). Calling through it lets the addon reach any API, and the import-table pin cannot see that. This makes the header claim false (winjob.c:29-30, static :12).
   - **Fix:** a LOCAL_FUNCTIONS name may be declared only at file scope (braces 0, paren depth 0). Add mutants for the parameter, the K&R form and the block-scope form.

### IMPORTANT
1. **A label can hide a comma declarator. Not verified on MSVC.** commaDeclares (:356-374) does not stop at `:`, so `code: DWORD pid, JobObjectBasicAccountingInformation = 3;` starts at `code`, which is not a type. The second declarator is then not seen as a declaration. That is the P4-1 shadow again, if MSVC C accepts a label before a declaration (C23 allows it; GCC 11+ accepts it).
   - **Fix:** skip a leading `name :` after `;`, `{` or `}`. Do not break at every `:`, because a ternary in an initializer would then hide the declarator.

### NIT
1. winJob.test.ts:450: the case-variant test runs `fsutil` on any local win32 vitest run, which includes the monitored laptop. Call it only when winjobNativeTestsRequired() is true; otherwise skip and log why.
2. winJob.process.test.ts:411: `2^32 + pid` kills only the mutant with both guards removed. The header says so. With only the range guard removed, the round trip still answers 87, so 0 and -0 (:393) carry the range guard. This is fine as documented.
3. winjob.c:30 runs past the header's wrap width.

### Confirmed
- **Earlier findings:** R4a I1 is fixed. The `(` look-back (:427) catches both mutants, and the six "declares nothing" pins hold. I2 is fixed: on a closed job, `0` and `-0` answer 87 (process :393).
- **Pid guard** (winjob.c:168-170): NaN, ±Inf, ±0, negatives and values of 2^32 or more fail the range check before the conversion. In range, the conversion is defined and the round trip rejects fractions.
- **P4-1 slots:** props, define and external are pinned exactly. napi_create_function, napi_wrap, napi_add_finalizer, async work and threadsafe functions are not on the vocabulary. The `js_*` uses are located: each name appears twice, with exactly 1 definition.
- **P4-3:** red if reverted, because tryLoad throws, nothing is cached, and dlopen runs 3 times. A Proxy prototype trap is covered too.
- **P4-4:** red with Date.now frozen. The inference argument is in the header.
- **P4-5:** shortNameComponent rejects a case difference and a junction. lstat reports a junction as a symlink. A case-folding compare fails the exact log assertion. missingPrecondition throws only for win32 with GITHUB_ACTIONS=true, and all 5 combinations are pinned. CI proof is still wanted: the "case-variant link test ran on win32" log line.
- **P4-6:** the real index.ts:397 is the only captureConsole outside tests, so the mirror test is red without it.
- **Absolute-path check:** it runs after the compare and before dlopen, and its test is red if the check is removed.
- **Other NITs and rulings:** "six" is fixed, and the UNC and INCLUDE rulings are stated.

## Opus delta review R4a fix 2 (e0048b17..7599f93f)

Verdict: **LAND AFTER FIXES** (1 BLOCKING, 1 IMPORTANT, 2 NIT).

Method: I ran auditC from e0048b17 and from 7599f93f (the lines from `const FORBIDDEN` up to `const flat`, run with node) over winjob.c at 7599f93f, plus one text edit per case. For each case I list the problems it adds over the clean file. The clean file gives [] on both.

### Findings

**BLOCKING 1: a struct-tag pointer still shadows the information-class constant, at base and at head.**
- Where: tests/electron/winjobStatic.test.ts:465-469 (`declared`) and :374-392 (commaDeclares).
- Failing input: put this after winjob.c:197 (ACCOUNTING) in js_active_count:
  `struct data *JobObjectBasicAccountingInformation = (void*)3;`
  It adds no problem at base or at head. These variants add none either:
  - `struct { HANDLE handle; } *JobObjectBasicAccountingInformation = (void*)3;`
  - `struct data *tagged, *JobObjectBasicAccountingInformation = (void*)3;`
  - `struct data *napi_ok = NULL;`
- Why the audit misses it: going back past `*` lands on the tag `data` (or on a struct body's `}`), and neither is in DECLARES. commaDeclares stops at the `}`, or it finds a statement that starts with `struct`, whose next token is not in TYPES.
- Effect: QueryInformationJobObject at winjob.c:203 then gets class 3, JobObjectBasicProcessIdList (the job's member list). MSVC only warns about this (C4047/C4024), and binding.gyp has no /WX. I did not check this with a build. The INFO_CLASS check and the import-table pin both still pass. This makes the header claim at winjob.c:31-32 ("nothing shadows a Win32 or N-API name") false.
- Fix, either of:
  - refuse every `struct` token outside the one pinned typedef (winjob.c uses struct nowhere else); or
  - treat a declarator after `struct <tag>` or after a struct body's `}` as declared, in both `declared` and commaDeclares.
- Add Q1, Q2 and Q3 above as reds.

**IMPORTANT 1: B-1 "each of its functions only by its one definition" is not literally true.**
- These forms add nothing at head:
  - P1: `struct { HANDLE handle; } number_of(void);` at block scope;
  - P2: the same with a tag `data`;
  - P3: `static struct { HANDLE handle; } number_of(void);` at file scope;
  - P5: `struct {...} tagged, number_of(void);`;
  - Q4: `struct data number_of(void);`;
  - P4: implicit int at file scope, `number_of(napi_env env, double value);`;
  - P8: a second implicit-int body `close_job(RunJob* job, struct { HANDLE handle; } number_of(void)) { number_of(); }`;
  - P17/P18: `struct {...} JobObjectBasicAccountingInformation;` and `struct {...} CloseHandle(void);`.
- As far as I can tell, every one of these fails to compile (C2371 conflicting types, C2084 a second body, or C2440 a struct passed as the enum), or it declares a function rather than a pointer. So I found no way through to a call.
- Fix:
  - The fix for BLOCKING 1 closes every case except P4 and P8.
  - For P4 and P8: refuse a CALLABLE name followed by `(` at brace depth 0, unless it is the pinned definition.

**NIT 1: two of the new reds fail at base for an old reason.**
- "an attribute" (`[[nodiscard]]`) and "a nested function" were already refused at e0048b17, as "a name off the allow-list: nodiscard" and as the "{"-after-")" rule at token 37. Red 46537962490 fails them only on the new message regex.
- The form the "[[" rule actually newly closes is `[[]]`: it adds nothing at base, and at head it gives "a \"[[\", an attribute". Use that as the red, or label these two the way the pins are labelled.

**NIT 2: the CI-1 claim leaves something out.**
- e2e-full (5), attempt 1 (job 142334486765) had:
  - 1 failed: the divider-drag perf test. A 265 ms frame broke the 200 ms limit at world-responsive.spec.ts:1471.
  - 1 flaky: the locked-note answer at 5120x2880, with 21 overlap and under-panel layout problems (spec :254 via :1230). It passed on retry.
- Neither touches PRC2's files. The layout flake belongs to Lumopolis, not here.
- Note: `gh run view --job <id> --log` prints the latest attempt's log. Attempt 1 is only readable through `gh api .../actions/jobs/142334486765/logs`.

### B-1 forms tried (at head)

Caught:

| Form | Input | Deciding code |
|---|---|---|
| Typedef'd function type | `typedef void number(void);` | the typedef pin, and "number (" is not callable |
| Function returning a function pointer | `void (*number_of(void))(void);` | the callable gate (`void (`), the "(*" rule, and `declaredAt` |
| Comments and a line split inside a parameter | | P9, caught by the definition pin plus `declaredAt` |
| Block-scope extern | | extern is off the list |
| Parenthesised declarator | `void (number_of)(void)` | |
| Qualifier after the type | `void const number_of(void)` | |
| Comma after a pointer local | `RunJob* tagged, number_of(void)` | |
| Empty attribute | `[[]]` | |
| K&R with the function name in the identifier list | | the value-use count |
| K&R with a hidden function parameter | P7, P19 | the value-use count |
| Two pinned definitions | P20 | "2 found" |
| Nested function | | |
| Parameter function pointer | | |
| Block-scope prototype | | |
| Struct member | | |
| File-scope prototype | | |
| Another signature | | |

Missed: the struct-prefixed and implicit-int forms listed under BLOCKING 1 and IMPORTANT 1.

Macros: the pinned preprocessor lines plus the binding.gyp pin cover macros, so they are out of reach.

### Items

- **I-1 (the ":" rule): closed.**
  - Refused: a label, a bit-field, a "?" left open across `;`, `{` or `}`, and "::".
  - Accepted: ?: in an initializer and in an argument, and ":" inside a string.
  - I found no way for a label to borrow an open "?".
- **N-1: closed.** makeCaseSensitive runs fsutil only when winjobNativeTestsRequired is true, and its unit test covers win32+GHA, local win32, linux and the failure text.
- **N-2: closed.** The header is accurate:
  - 0 and -0 reach the handle check and answer 6;
  - 2^32+pid answers 87 under either guard.
- **N-3: closed.** No line is over 120 characters.
- **Reds and pins:** they match the commit text.
  - At base, these reds add nothing; at head each is caught with its own message:
    - the parameter function pointer;
    - the block-scope declaration;
    - the struct member;
    - the file-scope prototype;
    - the other signature;
    - the label;
    - the bit-field;
    - the open "?".
  - The K&R red fails at base only on its regex.
  - Every pin passes at base for the reason stated:
    - "::" is off-list;
    - the character literal is refused by the lexer;
    - the ?: initializer shadow is refused at token 689;
    - ":" in a string and ?: in an argument add nothing.

### Gate claims

- **red 46537962490: confirmed.**
  - Checkout 73e3b45.
  - Exactly 2 failed out of 112, on ubuntu, macos and windows: the attribute case and the nested-function case.
- **green 46554266626: confirmed.**
  - Checkout 7599f93.
  - Files: winjobStatic, winJob, winJob.process, mainIpcAppLog and worldAcceptance.
  - Results: windows 217/217 passed, ubuntu 204 passed with 13 skipped, macos 203 passed with 14 skipped.
  - The case-variant test ran on win32 and on linux.
- **coverage 46554274055: confirmed.**
  - Checkout 7599f93.
  - "[winjob] the case-variant link test ran on win32" is at log line 13382.
  - 1149 test files passed, 8 skipped.
- **mutants 46554277610: confirmed.**
  - Checkout 543e119b, which is 7599f93f plus mutants-prc2-r4a2.json and nothing else.
  - Summary: `{"total":37,"killed":37,"survived":0,"invalid":0}`.
- **CI-1 46554326979: confirmed, with NIT 2.**
  - Checkout 7599f93f.
  - Attempt 1 failed only e2e-full (5); attempt 2 passed.

## Opus delta review R4a fix 3 (7599f93f..d61e2454)

Verdict: **LAND AFTER FIXES** (1 BLOCKING, 1 IMPORTANT, 1 NIT). The BLOCKING finding gets past the allow-list itself, but the fix is small and stays inside the lexer.

Method:
- I ran auditC from 7599f93f and from d61e2454 under node (tsx), on winjob.c at d61e2454, with one text edit per case.
- To run the mutants, I put a small vitest shim around the self-check suites of d61e2454. 121 pass at head; the only other failure is an unrelated winJob.ts ENOENT.
- I compiled locally with MSVC 14.44 (VS2022, SDK 10.0.26100, node 22.15.0 headers, `/TC /W3`), using the defines from binding.gyp, with and without `/we4047 /we4024`.
- Nothing in the repo was changed except this section.

### Findings

**BLOCKING 1: a number token hides any name, so the use pin and the name allow-list never see it.**
- Where: tests/electron/winjobStatic.test.ts:527, `NUMBER = /(?:[0-9]|\.[0-9])(?:[eEpP][+-]|[\w.])*/y`.
- How it works: the regex follows the C pp-number grammar, so `0x0e+CloseHandle` lexes as one number token. MSVC does not follow that grammar. In both the default and `/Zc:preprocessor` modes it reads `0x0e + CloseHandle`.
- Failing input: add `    0x0e+CloseHandle(job->handle);` after winjob.c:60, in close_job. This closes the same handle twice.
  - auditC at head returns `[]`.
  - The same line without `0x0e+` gives "an unpinned use of CloseHandle".
  - MSVC with `/we4047 /we4024` builds it (exit 0, warning C4552 only).
  - `1e+CloseHandle(...)` also returns `[]`.
- Same result (`[]`, builds) for these lines in finalize_job:
  - `0x0e+TerminateJobObject(job->handle, 1);`
  - `0x0e+WinExec("cmd /c calc", 0);`, which also gets past "a name off the allow-list".
  - `0x0e+CreateToolhelp32Snapshot(2, 0);`
- Other checks catch only some of these:
  - The raw-text deny scan (:947) catches CreateToolhelp32Snapshot.
  - The import pin (Windows CI only) catches WinExec.
  - Nothing catches an extra use of a call that is already imported, such as CloseHandle, TerminateJobObject, HeapFree or any napi_* call.
- This was already true at 7599f93f.
- Fix:
  - Refuse every number token that is not a plain integer literal, for example `^(?:0[xX][0-9A-Fa-f]+|[0-9]+)(?:[uU]?(?:ll|LL|[lL])?|(?:ll|LL|[lL])[uU])$`. winjob.c uses only these, including `0x...ULL`.
  - Add the CloseHandle line above, and `1e+` and `.0e+` variants, as reds.

**IMPORTANT 1: no test checks the counts in the multiset compare, so a set-compare mutant survives.**
- Where: winjobStatic.test.ts:841-852.
- The mutant compares uses and pins as sets. With it, all 121 self-checks pass, but 30 single-line edits that head refuses get through. Two examples:
  - a duplicated winjob.c:71 `HeapFree(GetProcessHeap(), 0, job);`, which is a double free. Head says "an unpinned use of HeapFree ...".
  - a deleted winjob.c:128 `return throw_win32(env, "ERR_WINJOB_LIMITS", ...);`. Head says "a pinned use of throw_win32 is missing ...".
- Fix: add those two as reds, and add the set mutant to the mutant run.

**NIT 1: the comments say the flag is what refuses the shadowed information class. That is not accurate.**
- Where: binding.gyp:4, winjobStatic.test.ts:33-35 and :859-863.
- Detail: a `struct data *JobObjectBasicAccountingInformation` shadow fails with C2440 even without the flags. The flag newly refuses pointer-as-number shadows such as `struct data *napi_ok = NULL;`: C4047 at winjob.c:202, a warning without the flag and an error with it.
- The CI sabotage pair recorded in progress.md (a kRunCancelledExitCode shadow) is the right kind of input. Only the wording needs to change.

### Checked, no finding
- Fixed directives: no macro, `#include` or `#line`.
- The dead `#ifndef NAPI_VERSION` region: the first RunJob pin (`typedef struct @`) leaves no room for tokens before it.
- Splices, trigraphs, digraphs and UCNs: any `\` or `??` is refused.
- A lone CR: MSVC ends `//` comments only at LF, so it agrees with the audit.
- Strings: shown as `""`.
- Declarator contexts against pinned windows, including the duplicated pins.
- A pin fails for both an unpinned use and a missing use.
- gyp: msvs_settings is at target level, so Debug and Release both get it; CI builds x64.
- Every new red gives `[]` at 7599f93f and its expected message at head. The `[[nodiscard]]` and `[[]]` pins are refused at base. The comment pin gives `[]` at both.
- Mutants: accept-any, no-missing and depth-off are all killed.
