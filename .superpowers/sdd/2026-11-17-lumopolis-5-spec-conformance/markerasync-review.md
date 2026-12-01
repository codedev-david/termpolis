
## Round 1 (Opus, 57ed1cf0)

**Verdict: LAND.** No blocking findings.

Runs (temp worktree at 57ed1cf0): mnemeLessonRecheck + linkedHistoryRecheck + mainThreadHotPaths 119/119; mainIpcMemory 375/375; mainThreadScan 23/23; mainThreadHotPaths 5x in sequence plus 2 rounds of 4 runs in parallel (under load), 13/13 green. The new indexer window took about 260 ms.

Checks
1. Memo under concurrency is sound. The indexer's `running` flag in runTier (memoryIndexer.ts:106) keeps passes from overlapping, the three callers run one after another, each on its own file, and `run` is the only caller (git grep). A look that rejects is dropped only while it is still the memo entry (mnemeLessonRecheck.ts:219), so a markDone that lands meanwhile stands. A sync throw is caught by the Promise executor. No unhandled rejection: `look.catch` and `known.catch` are both attached.
2. Double run or skip: no new path to either. A double run still needs a non-ENOENT look or a failed write, and both re-ran before too. Nothing can skip a recheck for good: true is memoized only from a successful write or an access that succeeded.
3. EACCES/EPERM: no extra recheck work compared with the base. existsSync answered false and memoized it, so the recheck already re-ran on every pass. The only new cost is one async access per marker per pass. That is the right trade.
4. The new test drives a full `run` pass inside a measured window and it counts nothing. mainThreadScan agrees.
5. The allowlist removals are required (the scan rejects stale entries); `reloadMemoryFromSync` is kept. mainIpcMemory now asserts writeFile was called and writeFileSync was not, and the added reset makes the second run read the disk instead of the memo. Both make the tests stricter.
6. The new test is deterministic: synthetic home, empty store, it waits out a pass already running, and its assertions are counts.

Findings
- LOW, pre-existing, comment: mnemeLessonRecheck.ts:227 says `/* runs again next launch */`. In fact the look stays memoized false, so a markDone that keeps failing re-runs the full recheck (list every lesson, judge them again) on every 30-minute pass of this launch. The recheck is idempotent, so this is only extra work. Fix the comment, or remember "tried this launch".
- INFO: mainThreadHotPaths.test.ts:426-428. When a timed pass in flight returns `more:true`, scheduledTick re-arms a drain after stopIndexer (memoryIndexer.ts:165), and that drain could land in the window. With the empty synthetic home this can't happen today.
