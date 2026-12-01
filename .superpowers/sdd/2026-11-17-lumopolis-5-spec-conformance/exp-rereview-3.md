Verdict: NEEDS FIXES (Critical 0, Important 1, Minor 5)

# EXP fix round 3: security re-review

Scope: 911851a6..4ea62a1c on t11/exp (worktree `repos/termpolis-exp`, HEAD 4ea62a1c, clean before and after).
Commits: 7d397c50 (R1), 9ed544d1 (R2), 6599d96e (queued a), a2682646 (queued b), 4ea62a1c (queued c).

## What I ran

- My own esbuild bundles of `exportSanitize.ts` at 911851a6, 7d397c50 and 4ea62a1c (from `git show`, in scratch).
- The implementer's leak probe against them: 52,932 cases. Leaks 14,062 at 911851a6 and 1,636 at HEAD. Prefix eaten 281 at HEAD.
  No case leaks at HEAD that did not leak at 911851a6. This matches the report.
- A targeted probe of 76 cases (UNC and host forms, R2 run-ons, the basename rule, realistic forms of the remaining classes) on old and new bundles.
- vitest, with the env set up and only the 14 named files, with coverage scoped to the six touched sources: 14 files and 558 tests passed.
  Coverage was 100% on every measure: 1322/1322 statements, 838/838 branches, 293/293 functions, 996/996 lines.
- `vite build -c vite.world.config.ts --mode export` into scratch: `world-export.js` is 736,871 bytes. The bundle has no `.at(`, `replaceAll`, `findLast`, `Intl.Segmenter`, `??=`, `||=`, `&&=` or `Object.hasOwn`.
  The diff's added lines have none of them either.

## Verdicts

| Item | Verdict | Where |
|---|---|---|
| R1 (POSIX backslash home after `.`, `..`, word char, `:`, `-`, `$`) | ADDRESSED | `src/shared/world/exportSanitize.ts:245` (POSIX branch: refused only right after `\\name\`), Windows `:238` |
| R2 (JSON-escaped 8.3 home with no drive) | ADDRESSED, but see I1 | `exportSanitize.ts:252` (FOLDER_END), `:266` (beside group), `:276-280` (knownHit), `:172-177` (basename rule) |
| (a) Unicode tokenize | ADDRESSED (code shipped in 7adc8b57; this round adds the test) | `src/shared/world/askIndex.ts:88-89`, tests in `tests/shared/world/askIndex.test.ts` |
| (b) no empty file at the claimed name after a kill | ADDRESSED where hard links exist (see M3) | `src/main/world/export.ts:109-110` (`link?`), `:306-326` (placeNew), `:337-360` (writeAtomically, `:356`) |
| (c) controls.ts uses the app's tourCard | ADDRESSED | `src/world-export/controls.ts:8`, `:415`; `src/renderer/src/world/engine/cards.ts:155` |

Red-first checks with my bundles:
- R1: `.\home\qacct\x`, `a.ts:12:\home\qacct\x`, `$\…`, `-\…`, `w\…`, Windows `..\..\Users\dev\x` and `a.ts:12:\Users\dev\x` all leak at 911851a6 and are rewritten at 7d397c50 and HEAD.
- R2: `{"cwd":"\\Users\\WACCT~1\\x"}`, `\Users\WACCT~1\x`, `/home/qacct~1/x`, `/home/qacct+old/x` and `C:\Users\wacct+x\y` leak or half-leak at 7d397c50 and come out as `<outside the project>/x` at HEAD.
- Hard link: the placeNew tests (EPERM/ENOTSUP/EXDEV fallback, 101 EEXIST, cancel) drive the fake fs's `link` option, which only the new branch calls. I did not rerun them against the parent of a2682646; the report's red-first run is consistent with the code.
- Controls: the `toBe(tourCard(doc.tours[0]))` test cannot go red, because the removed local copy produced the same markup. It is a drift guard, which is all it can be (M4).

Hard-link fallback on file systems without hard links: every error except EEXIST drops to the old `wx` claim and tries the same number again (`n--`, `:321-324`). On Windows FAT/exFAT, libuv reports EPERM or EISDIR-class codes, and they take this path too. A share that refuses links does the same. No error escapes as a failed export, and a cancel removes both `part` and the claimed name.

UNC `\\host\home\x` under R1's rule that a backslash path is read anywhere except after a host's name: not broken. `\\host\home\dev\x` and `\\host\home\x` still come out as `<outside the project>/x`, the host's own folder. `\\host\home\dev` now gives `<outside the project>` (the old result was `<outside the project>/dev`).

## Findings

### I1 (Important, new in 9ed544d1): the beside group fires on the project root and on any sign, so the project reads as outside itself and the next word is eaten

`knownPattern` (`exportSanitize.ts:266`) takes any run that does not start with `[\w.-]` as "a folder beside a known one". It does this for every base: the project root and userData as well as home. `knownHit` (`:279-280`) then replaces the whole run with `<outside the project>`.

| Input (Windows/POSIX alike) | 7d397c50 | HEAD |
|---|---|---|
| `cd /home/dev/repo&&npm test` | `cd .&&npm test` | `cd <outside the project> test` |
| `bold **C:\Users\dev\repo** here` | `bold **.** here` | `bold **<outside the project> here` |
| `see C:\Users\dev\repo’s tests` | `see .’s tests` | `see <outside the project> tests` |
| `see /home/dev/repo(main) now` | `see .(main) now` | `see <outside the project>) now` |
| `see /home/dev/repo#readme`, `repo=1`, `repo@{u}`, `repo*` | `.#readme`, `.=1`, … | `<outside the project>`, `<outside the project>}`, … |

Nothing leaks, but two things go wrong:
- The export now tells the reader that the project itself is "outside the project".
- It deletes real words from AI-written text: `&&npm`, `(main`, `’s`, and a closing `**` that leaves Markdown bold unclosed.

All of these were right in the previous round. Only the home-name run-ons (`dev~1`, `dev+old`, `devé`) needed the whole-name replacement.

Cheapest fix: give the beside alternative only to the home base and its 8.3 spellings. The project root and userData keep `FOLDER_END` alone, which was the pre-R2 behaviour.
- If it should stay on every base, narrow its first character to `[~+]` or a non-ASCII letter (`[^\x00-\x7f]`) instead of "anything but `[\w.-]`". That still covers every R2 case listed above.
- Add the five rows above as tests.

### M1 (new in 7d397c50): host or share name shown for a UNC path that holds `home\<account>` deeper down

The POSIX lookbehind (`:245`) refuses a match only right after `\\name\`. When there are more segments in between, the match is allowed, the home part becomes `<outside the project>`, and then the UNC pass turns the prefix into its basename:
- `\\host\share\home\dev\x` → `<outside the project>/share<outside the project>/x`
- `\\?\UNC\host\home\dev\x` → `<outside the project>/host<outside the project>/x`
- JSON `\\\\host\\home\\dev\\x` → `\\<outside the project>/host<outside the project>/x`
- On Windows, `\\host\share$\Users\dev\x` → `<outside the project>/share$<outside the project>/x`: the `[a-z]\$` lookbehind at `:238` covers only a one-letter admin share.

All of these gave `<outside the project>/x` before. The account name is never shown. A host or share name is not part of the guarantee, but it can be personal (`DAVIDS-PC`).

Fix: make the lookbehind refuse anywhere after a UNC prefix in the same token, `(?<![\\/]{2}[^\s"'<>|]*)`, or let the UNC pass claim the whole token first.

### M2: the basename rule also drops an unrelated final name that equals the account

`relativePath` (`:172-177`) turns any outside path whose last name is the account into a bare `<outside the project>`:
- home `/home/node` turns `/usr/local/bin/node` into `<outside the project>`
- home `/root` turns `/var/lib/root` into `<outside the project>`
- `/srv/dev` and `../dev` become `<outside the project>`, and `/srv/dev y` becomes `<outside the project> y`

This applies to fields only. In text, `Error at /usr/local/bin/node:12` keeps its words. It is privacy-safe, and it costs only a basename on outside paths. It is most visible on container homes (`node`, `root`, `app`). Accept it, or apply it only when the folder sits beside home. Add one line to the header's known limits either way.

### M3: no-hard-link volumes still claim the name empty (conceded in the report)

On FAT, exFAT or a share without links, a kill between the `wx` claim and the rename still leaves an empty file at the new name. That is the old behaviour and it is documented at `export.ts:301-303`. Accept it.

### M4: the controls tourCard test cannot fail red

It guards against drift, and the markup is the same by construction. Accept it. The real check is that `cards.test.ts` covers `tourCard` itself, which it does.

### M5 (existing before this round, outside the diff, recorded only): the Git Bash reading of `/c/…` after `/mnt` or `vscode://file` eats a prefix

- `/mnt/c/Users/dev/repo/src/a.ts` → `/mntsrc/a.ts`
- `/mnt/c/Users/dev/x` → `<outside the project>/mnt<outside the project>/x`
- On a Mac, `vscode://file/Users/dev/repo/a.ts` → `vscode://filea.ts`

Nothing leaks, but text is lost. Fix it later: require `(?<![\w/])` before the Git Bash `/c/` form, and read `/mnt/<drive>/` as a drive.

## Remaining leak classes

The remaining leaks at HEAD are the 1,636 probe leaks, split by my classifier below, plus realistic forms I added in the targeted probe.

| Class | Probe count | Can it reach export data? | Fix before release? | Cheapest correct fix |
|---|---|---|---|---|
| Drive-relative `C:Users\…` (Windows) | 1,288 (fields come out `C:Users/wacct/…`; text passes through untouched) | Fields: no, because the scanner emits project-relative paths. Text: yes, but rarely. AI-written claims and labels can quote a Node error from a `path.join('C:', 'Users', …)` bug (`open 'C:Users\dev\repo\x.json'` leaks, verified). Git Bash also strips unquoted backslashes into `C:Usersdevrepo`, which leaks too (verified), and no rule reaches it. | Yes. It is not on the header's known-limits list, so the stated guarantee is false for it, and the fix is small. | In `baseSource`'s drive branch, allow the separator after `X:` to be absent (`[a-z]:[\\/]*`), and let the separators between this machine's own known parts be absent when a drive letter leads. Only known folders match, so there are no false positives. In `separatorReading`, read `^[A-Za-z]:(?![\\/])` as drive-rooted, so a field gives `<outside the project>/…`. |
| Percent-encoded | 297 (POSIX `%2Fhome%2Fqacct%2Fx` 165; Windows 132, all of the probe's unrealistic form `%2F:%2FUsers…`) | `file:///c%3A/Users/dev/…` is already handled. Two realistic forms leak (verified): `C%3A%5CUsers%5Cdev%5Cx` and a query string such as `?path=%2Fhome%2Fdev%2Fnotes` (Jupyter, VS Code remote, LSP logs quoted in agent text). They are uncommon. | Recommended. It is a ruled known limit (header line 26), so it is David's call and not counted as a finding. But "never contains the home folder" is the promise, and the fix is cheap. | Let `SEP` in `knownPattern` also match `%2F` and `%5C`, and the drive colon match `%3A` (the pattern is already case-insensitive). Decode those three in `knownHit` before `rewrite`. This only touches the known folders, so there are no false positives. |
| POSIX `.\home\<acct>\…` as a field | 51 (fields only; the text forms already come out `.<outside the project>/x`) | No in practice. Fields come from the scanner with forward slashes and are relative. Only an AI-written evidence path could hold this, and on Linux or a Mac that is implausible. | No. Fix it later for consistency with text. | In `placedPath`, when `backslashKept` would apply and the reading after a leading `.\` starts with a known folder's segments, take the known-folder reading. |
| `cwd:` / `/bin:` glued-drive reading | 0 leaks, 281 prefix-eaten | After R1, the single-backslash forms are clean (`cwd:\Users\dev\x` → `cwd:<outside the project>/x`). What is left is a UNC path right after a colon (`cwd:\\host\home\…`). It is read as drive `d:` and gives `cw<outside the project>` or `PATH=/bi<outside the project>`. | No. It is cosmetic and leaks nothing. | Make the letter-glued drive alternative require a single backslash, `(?<=[a-z])[a-z]:\\(?!\\)`, so the UNC pass claims `\\host`. |

Outside the path sanitiser's definition, also seen: a shell prompt such as `dev@laptop:~/repo$` keeps `dev@laptop`. That is an account name in text, but not as a path. If prompts can reach AI-written text, add it to the known limits or add a rule for `<account>@<host>:` with this machine's account only.

## Constraints

- No npm install, no npx fetches, no full suite, no stash, no commits.
- Only the 14 named test files were run, with `PROMPT_COMMAND` and `TERMPOLIS_LIMIT_CHOOSER` unset and Git on PATH.
- The worktree is clean at 4ea62a1c.
- Scratch work is in `%TEMP%\claude\…\scratchpad\exp-rr3\`.
