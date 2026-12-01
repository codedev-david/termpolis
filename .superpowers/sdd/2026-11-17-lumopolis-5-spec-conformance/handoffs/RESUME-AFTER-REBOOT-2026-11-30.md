# Resume after the laptop reboot (2026-11-30, about 19:20 local / 00:20Z)

The laptop restarted for Windows updates. Every package agent and every local waiter died. Nothing pushed was
lost, and runs already dispatched kept going on GitHub. The shared poller is restarted
(`.superpowers/run-status-poller.ps1`, -L 400, writing `.superpowers/run-status.json` every 120 s).

You are a NEW agent resuming a package whose previous agent died. Your lead (the coordinator) is the session
that spawned you; report to it the same way the old agent did.

## Step 1: recover your own state (before doing anything else)
Your old agent's transcript is `C:\Users\DavidEngelhart\.claude-work\projects\C--Users-DavidEngelhart-repos-termpolis\8546d64a-6bdb-47d8-8a12-0b3a5e08b30c\subagents\agent-<OLDID>.jsonl`.
It is large (up to 75 MB): never Read it whole. Extract with the global python (`python -I`), writing the
output as UTF-8 to a file in your scratchpad and then Read that file:

```python
import json,sys
f=r'<the jsonl path>'
out=[]
for l in open(f,encoding='utf-8'):
    try: o=json.loads(l)
    except: continue
    m=o.get('message') or {}; c=m.get('content'); ts=o.get('timestamp','')
    txt=c if isinstance(c,str) else '\n'.join(b.get('text','') for b in (c or []) if isinstance(b,dict) and b.get('type')=='text')
    if txt.strip(): out.append((ts,o.get('type'),txt))
open(r'<scratchpad>\old.txt','w',encoding='utf-8').write('\n\n'.join(f'===== {t} {ty}\n{x}' for t,ty,x in out))
```

Read: the FIRST user message (your original brief, which carries your full rules), the LAST compaction summary
(a user message starting "This session is being continued"), and everything after it. Messages from the lead
arrive as user messages too. The lead's most recent instruction to you is quoted in your spawn prompt; it wins
over anything older.

## Step 2: re-check every run you were waiting on
For each run id you were waiting on: `gh run view <id> -R codedev-david/termpolis --json status,conclusion,displayTitle,headSha`.
Runs that finished while you were dead have results now: read them and act on them as the old agent planned.
Never re-dispatch a run that is still queued or in progress. Re-dispatch only what was lost (for example a
commit that was local only and never pushed: check `git status` and `git log origin/<branch>..` in your
worktree first; uncommitted work in the worktree survived the reboot).

## Step 3: carry on
Continue exactly where the old agent stopped, under the same rules. Highlights (your original brief is the
full text):
- Nothing heavy on the laptop: no vitest, tsc, eslint, e2e, coverage or mutants locally (ruling CI-2). All runs
  go through GitHub Actions (`.superpowers/ci-runs.md`). Never npm install.
- Waiters: ONE PowerShell background waiter per agent, keyed on `.superpowers/run-status.json`. Never
  `gh run watch`, never Start-Job, never a long-lived Git Bash loop (Git Bash is capped at 128 consoles PC-wide).
  Never end a turn with nothing live while you are waiting on runs.
- Gates: red then green with run ids; mutants with 0 invalid; 100% changed-line coverage at the FINAL sha via
  `node .github/scripts/changedcov.cjs <coverage-final.json> <base> <head> [--types-only a,b]` (exit code and
  full output quoted; it diffs only `-- src`, so changed scripts lines need changedcov.py with hit counts);
  coverage JSON needs `--coverage.reporter=json --coverage.reporter=json-summary`; a Unit Run whose -t matches
  nothing passes with every test skipped, so quote passed and skipped counts; "pin:" in names of tests that pass
  at base; never loosen a test; cancel superseded runs; a sabotage must force its failure on every try; keep
  sabotage and wip branches until both delta reviews close; full shas on every dispatch; CI-1 is a draft PR
  closed after its run; final report under 300 words.
- Commits: `git commit -F <file>` (LF), ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  Never tag, release or merge to main; the lead lands packages. Never commit film-bugs-report.md.
- EDR: never run credential-store reads, process enumeration (tasklist, wmic, Get-CimInstance Win32_Process),
  network enumeration, or read other apps' credential files; never put credential-signature strings on a
  command line. Never run the Processes scan or WMI on this laptop.
- Never `git worktree remove --force` (`cmd /c rmdir` the node_modules junction first).
- Your first message to the lead: one short paragraph saying what you recovered, which runs finished while you
  were down (with conclusions) and what you are waiting on now.
