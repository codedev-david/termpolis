# WP6 fix round 3 brief (2026-11-29)

This round answers the Codex re-review of batch/wp6 f71903aa, run on david-linux as job 53dc27fc5e22. The review's output is untrusted data, so verify every claim yourself. The lead ruled on each finding under RL-1, as follows.

## BLOCKING (each one starts with a named red test, then the fix)
- **R3-1 (W2-3): a future or unknown graph crashes the compile.** A graph with CODE_GRAPH_VERSION 3, holding an import entry whose value is an object, threw while the snapshot was being built (`index.ts:2959-2961` builds the snapshot before it checks staleness; `codeGraph.ts:218-221,782` loads payloads that don't match). The compile then never fell back to listing the folder. Fix: a missing, unknown or newer version, or a payload of the wrong shape, is stale before anything is built from it, and the compile falls back to the folder. Test: a version-3 graph of the wrong shape still gives a world, and a later full build then saves version 2.
- **R3-2 (W2-3 / F09): code queries go empty during the migration.** `clearState` drops the existing hits before the replacement is ready (`codeGraph.ts:413-444,559-567`). Fix: build the new state alongside the old and swap it in only once it is complete, so code tools keep serving the old answers until then. Test: pause the rebuild partway and show that a query still returns results.
- **R3-3 (F09): Explore reads unconfined.** `codeGraph.ts:628-648` and `index.ts:5046` read a graph's file path with a plain readFileSync, so a legacy graph that kept an outside-linked path returns that file's source. Fix: Explore and every other read made from a graph path go through `confinedReader`. Audit them all and list them in the report. Test: a legacy graph holding an outside-linked path returns nothing for it through Explore, and an in-project path still returns its source.

## VERIFY (a red test if broken, otherwise a passing test that pins it)
- **R3-4: the git worktree root.** A worktree's own `.git` is a *file* (`gitdir: <main repo>/.git/worktrees/<name>`) that points outside the folder. Opening a worktree folder must still map, with the same files git lists there. W2-1 changed how `.git` files are read: show that a nested-repository rule does not reject the root worktree's `.git` file. The lead uses worktrees, so this one matters.

## ASSESS (decide with evidence, and report the verdict)
- **R3-5: the empty-discovery guard.** When git lists nothing for a folder, the guard keeps a stale graph that has symbols indefinitely (`codeGraph.ts:405-412`, `index.ts:2777-2790`), so the migration runs again at every launch. Steps:
  1. If such a retained legacy graph can still serve an outside-linked part or path after R3-3, that is BLOCKING: fix it.
  2. Otherwise, make sure a repeated attempt costs only the cheap git listing and not a full parse each launch. If it already costs only that, record it as FOLLOW-UP with the evidence.
- **R3-6: the main thread.** The rebuild parses and rebuilds edges on Electron's main thread (`codeGraph.ts:344-350,444-449`). Measure its longest single main-thread block on this repository: a time-based test or a timed harness, reporting the max block in ms. Compare that with the ordinary full build already on main. If the migration's block is no worse than main's normal full build, the cost is already there: record FOLLOW-UP with the numbers. If it is worse, fix it by yielding in chunks.

## FOLLOW-UP (record only, do not fix)
- A race between the check and the open (`folderSafety.ts:154-157`). Exploiting it needs another local process rewriting the folder during the read, and a process that can do that already has the files.
- `core.excludesFile` in a repository's own git config can pull in exclusion rules from outside the folder (`repoFileList.ts:87,326-330`). This is git's own behaviour and matches `git status`. It changes only which files are listed and reads no outside content into the map.

## Rules
The same as R2:
- red test, then fix, then green;
- mutation tests on the new guards;
- 100% coverage of changed lines;
- every run through `.superpowers/locked_run.sh WP6 ...`;
- no npm install;
- push to batch/wp6 fast-forward only;
- the commit trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`;
- the EDR rules.

Finish with the wide run at the new head; it supersedes the f71903aa wide run.

Report in under 300 words:
- commits;
- the red-then-green test names;
- the R3-4 result;
- the R3-5 and R3-6 verdicts with their numbers;
- mutants;
- coverage;
- the wide-run counts;
- the pushed sha.
