# PRC2 round 1 brief (2026-11-29): the Windows Job Object addon

Design (read it whole first, it is the spec for this package):
.superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/job-object-design.md. Rulings: progress.md 2026-11-24 04:40
("ADOPT PRC2 as designed"). Testing rules: .superpowers/ci-runs.md (CI-2: every vitest, coverage, mutant, lint,
typecheck and e2e run happens on GitHub Actions; nothing heavy on this laptop, and no node-gyp build here either).

Worktree: C:\Users\DavidEngelhart\repos\termpolis-prc2, branch t97/prc2 (from main 69c2b456), pushes to batch/prc2.
No node_modules here; do not npm install. Read code with the file tools and the termpolis code_* tools.

## Round 1 scope (design "Estimate" item 1)
1. `native/winjob/` : `winjob.c` (N-API, NAPI 8) and `binding.gyp` producing `termpolis_winjob.node`.
   API exactly as the design: createJob() -> External with a finalizer; assign(job, pid) -> 0 or GetLastError;
   terminate(job); activeCount(job); close(job). Job limits: KILL_ON_JOB_CLOSE | DIE_ON_UNHANDLED_EXCEPTION, NO
   breakaway flags. Open the process by pid with only the rights AssignProcessToJobObject needs
   (PROCESS_SET_QUOTA | PROCESS_TERMINATE). Import only from kernel32 (and what N-API needs).
   Forbidden anywhere: CreateToolhelp32Snapshot, Process32*, EnumProcesses, NtQuerySystemInformation,
   JobObjectBasicProcessIdList, PROCESS_VM_*, CreateRemoteThread (this is the EDR line; guard test 5 comes in round 2,
   but write a static test for it now).
2. `src/main/winJob.ts`: lazy load by ABSOLUTE path only (resourcesPath/native/termpolis_winjob.node packaged;
   native/winjob/build/Release in dev; never userData or temp); returns null when missing or off Windows; the kill
   switch TERMPOLIS_NO_RUN_JOB=1 returns null. Never throws to callers.
3. CI build: the Unit run workflow on main already builds the addon on windows-latest when
   native/winjob/binding.gyp exists in the ref (step "Build the Job Object addon"). Add the same build step to
   test.yml's Windows unit job on your branch (the CI-1 draft PR runs it). Do NOT touch release.yml or signing in
   this round (round 2; each extra signature costs David money and is his call).
4. Tests:
   - unit tests of winJob.ts with a fake addon (load paths, null cases, kill switch, never throws);
   - a static test over winjob.c for the forbidden names above;
   - the Windows real-process test from the design, Tests item 1 (a)-(d) with the job, all dead within 5 s of
     terminate, plus the negative control without the job where (c) and (d) survive. On Windows CI it FAILS when
     the addon is missing; elsewhere and on a local run it skips. Run it on windows-latest via Unit run.
   - activeCount reaches 0 after terminate; a closed job ends its members (kill-on-close).
5. Do not wire winJob into processTree/secondOpinionDeliver yet (round 2). Nothing in the app calls it this round.

## Rules
- Red test first for every behaviour (named), then the code, then green, with Actions run ids as evidence.
- Mutants on the TS guards (load path choice, kill switch, null on failure); equivalence argument per survivor.
  The C file is covered by the real-process test instead.
- 100% changed-line coverage of winJob.ts on Windows; repo gates lines 97 / fn 96 / branches 95 / stmts 96 hold.
- Finish: whole suite os=all, Windows coverage, task=static, and a CI-1 draft PR "CI: PRC2 R1 (do not merge)" from
  batch/prc2 into main for test.yml; close it after the run, never merge.
- Commits: lowercase `processes:` subject that states the behaviour; trailer
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Push only batch/prc2 and wip/prc2-<n> throwaways.
- EDR (monitored laptop): never run process, network or credential-store enumeration here, never run the
  real-process test here, no credential-signature words on command lines.
- GitHub's ~20-job limit means runs queue: dispatch independent runs together and keep a `gh run watch` live in the
  background; never end a turn waiting with nothing running.

## Report (under 300 words)
Commits, pushed sha, red-then-green test names with run ids, the real-process timings on windows-latest, the
dumpbin/static import result, mutants, coverage, suite/static run ids, the CI-1 PR, and what round 2 must know.
