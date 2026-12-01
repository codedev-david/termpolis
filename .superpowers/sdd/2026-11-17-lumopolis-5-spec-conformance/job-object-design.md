# PRC2 design: ending an agent run's whole process tree on Cancel
Design study by a Plan agent (read-only) of termpolis-prc t16/prc @ 55d824b2, 2026-11-24. The controller recorded it from the agent's return.

## Recommendation
- **Windows:** a small N-API addon (`native/winjob/winjob.c`, NAPI 8), built in CI, signed by the existing eSigner step and loaded in-process. Each run goes in a Job Object with KILL_ON_JOB_CLOSE and DIE_ON_UNHANDLED_EXCEPTION, and NO breakaway flags. Cancel calls TerminateJobObject; activeCount confirms the job is empty. No pid is ever used after the spawn turn, and the addon must NEVER call JobObjectBasicProcessIdList.
  - API: createJob() returns an External with a finalizer; assign(job,pid) returns 0 or the GetLastError code; terminate(job); activeCount(job); close(job).
  - assign runs in the same synchronous turn as spawn(). libuv holds the child handle, so the pid can't be reused.
  - Gate: the TP_SO_FILE prompt is written only after assign succeeds. The PowerShell wrapper waits for it with a bounded loop, 250 × 20 ms.
  - Kill switch: TERMPOLIS_NO_RUN_JOB=1. A descendant that asks to break away gets ERROR_ACCESS_DENIED, so claude, codex and agy each need a smoke test.
- **Linux with a systemd user manager:** an argv rewrite to `/usr/bin/systemd-run --user --scope --quiet --collect --unit=termpolis-run-<uuid> --slice=app-termpolis.slice -p KillMode=control-group [-p BindsTo=<own user unit>] -- <bin> <args>`. Keep detached:true.
  - Cancel: SIGTERM to the process group; after the grace period, `systemctl --user show -p ControlGroup --value <unit>` (through the proc host, once per run); write `1` to cgroup.kill with fs.promises; confirm `populated 0` in cgroup.events.
  - Older kernel or cgroup v1: `systemctl --user kill --signal=SIGKILL <unit>`.
  - The probe uses async fs checks plus one cached `systemd-run --user --scope -- /bin/true`.
- **Linux without a user manager, and macOS:** today's process group with SIGTERM then SIGKILL. If the pipes are still open after STOP_SETTLE_MS, the run settles as "Cancel could not confirm every process ended" (wording → David). Never kill by a guessed pid and never enumerate. macOS gets a ~5 s SIGTERM grace so each CLI's own handler can end its shells.
- **Rejected:**
  - a signed helper exe: a new image whose reputation resets each release, close to the Cinjo.O!cl pattern;
  - koffi: an unsigned third-party DLL that can call any API;
  - PowerShell Add-Type / P/Invoke: AMSI T1059.001;
  - ConPTY: mangles JSON output;
  - PR_SET_CHILD_SUBREAPER on the Electron main process: zombies.

## Findings that change the premise
1. **Unsigned native files ship today:**
   - node-pty's pty.node, conpty.node, conpty_console_list.node and winpty.dll, and **winpty-agent.exe** (an unsigned exe, a Cinjo-class risk);
   - release.yml (lines 238-261 and 420-438) signs only Termpolis.exe and the installer.
2. **The current Windows path can't reach an orphan.** secondOpinionDeliver.ts:133-142 stop() skips the kill once the wrapper has exited. A job handle fixes this.
3. **Lumopolis labelling has no tree kill.** worldClaudeExec (index.ts:2696-2708) runs `claude -p` through the proc host's execFile with a timeout. That ends only the direct child, and the caller's signal is never passed to the proc host.

## Plug-in points
- **New runContainment.ts:** `RunContainer{kind:'win-job'|'systemd-scope'|'pgroup'; wrap(cmd,args,opts); adopt(child) (same turn); end({graceMs,sync}):Promise<'ended'|'unconfirmed'|'failed'>; dispose()}`, plus the cached probe.
- **New winJob.ts:** lazy load by absolute path: resourcesPath/native/termpolis_winjob.node when packaged, native/winjob/build/Release in dev, never userData or temp. Returns null when the addon is missing.
- **processTree.ts:** endProcessTree and killProcessTree take an optional container. With a job, the Windows branch calls terminate and keeps taskkill only as the fallback. Quit uses TerminateJobObject instead of spawnSync. Update the gap comment at line 19.
- **secondOpinionDeliver.ts:**
  - spawn around line 155: create the container, wrap, spawn, adopt in the same turn, then write the prompt (gate);
  - stop(): always end the container, even after exit;
  - exit handler: end the container if close hasn't fired after ~2 s;
  - finish(): dispose();
  - stopAll(): the job or cgroup.kill path.
- **procHost.ts / procClient.ts:** a contain option and a cancel message, so worldClaudeExec gets containment and its signal is honoured.
- **main-thread-allowlist.json:** add the addon load (user-action tag). Narrow the killProcessTree spawnSync entry.

## Build, signing and EDR
- **package.json:** win.extraResources `{from:"native/winjob/build/Release",to:"native",filter:["termpolis_winjob.node"]}`. No new dependency (node-gyp 12.4.0 is already in the lockfile).
- **release.yml:** run `npx node-gyp rebuild -C native/winjob --arch=x64` before `electron-builder --win --dir` (line 184).
  - eSigner signs resources/native/termpolis_winjob.node and verify-windows-signature.ps1 checks it before the NSIS pack. If eSigner refuses .node, sign a .dll copy and rename it.
  - This adds +1 eSigner signature per release (quota → David).
- **verifyPackagedResources.cjs:** require the addon in the Windows package.
- **endpointActivityGuard test 5:** a static ban on CreateToolhelp32Snapshot, Process32*, EnumProcesses, NtQuerySystemInformation, JobObjectBasicProcessIdList, PROCESS_VM_* and CreateRemoteThread. Plus a dumpbin /imports check that pins kernel32 to the expected list.
- **defender-scan.yml:**
  - the addon becomes a subject sample;
  - a behaviour step with real-time protection on: installed Termpolis.exe in Node mode loads the addon, builds a tree, ends the job, and all processes are dead; then Get-MpThreatDetection;
  - event-4688 auditing (test-installer-update.ps1) asserts a Cancel starts no taskkill, tasklist, wmic or PowerShell.
  - A runner can't reproduce MDE or ReliaQuest; the IT fact sheet gets one line.

## Tests
1. **Real-process test** (secondOpinionDeliver.process.test.ts) with four descendants: (a) a normal grandchild, (b) a detached one, (c) an orphan left by an intermediate that exits at once, (d) one with stdio:'ignore' that calls setsid. All must be dead within 5 s of Cancel.
   - Negative control: with TERMPOLIS_NO_RUN_JOB=1, (c) and (d) survive.
   - Linux runs both tiers: with linger plus XDG_RUNTIME_DIR and DBUS_SESSION_BUS_ADDRESS, and the fallback with no XDG_RUNTIME_DIR, which asserts "unconfirmed".
   - macOS asserts the fallback.
2. **Crash safety:** the tree dies when the parent is killed (kill-on-close, or BindsTo on Linux).
3. **Cancel after the wrapper exits:** the orphans are killed.
4. **Unit tests with a fake addon:** same-turn adopt, the assign-failure fallback, no taskkill when a job exists, the quit path, linger after exit, gate order.
5. **Skipping:** on the laptop, skip when the addon is missing. In CI on Windows, FAIL when it is missing (the test.yml Windows unit job builds it first).
6. **Smoke test:** claude, codex and agy under the job.

## Estimate
4 implementer rounds plus 1 contingency:
1. The addon, winJob.ts, the CI build, the import check, unit tests and the Windows real-process test.
2. Wiring into processTree and secondOpinionDeliver, the allowlist, guard test 5, signing and the Defender steps.
3. The Linux scope tier, CI linger, the macOS grace and the "unconfirmed" note.
4. Proc-host containment for worldClaudeExec, and a Defender run on a draft tag.
