Verdict: NEEDS FIXES (Critical 0, Important 2, Minor 6)

# EXP export sanitizer: re-review of fix round 4

Scope: diff 4ea62a1c..a9ca5d76 on branch t11/exp (worktree `repos/termpolis-exp`, HEAD a9ca5d76, clean before and after).
Files: `src/shared/world/exportSanitize.ts` (+186/-25) and `tests/shared/world/exportSanitize.test.ts` (+189).

Method:
- I bundled the source at 7d397c50, 4ea62a1c and a9ca5d76 with esbuild into the scratch folder.
- I ran about 320 shape cases against all three bundles through `sanitizeText`, `relativePath` and the field-then-text composition (`path = s => text(relativePath(s))`, :490).
- Contexts: POSIX `/home/dev`, Windows `C:\Users\dev`, `C:\Users\Ann Lee`, and `C:\Users\DavidEngelhart` (this laptop's shape, an account longer than 8 characters).
- I timed inputs from 16 KB to 1 MB, and bisected the slowdown with two patched variants (IN_UNC disabled, decodeUrls disabled).
- I ran the covering vitest file with coverage, ran the head tests against the 4ea62a1c source, built the export bundle and grepped the added lines for post-ES2020 APIs.

## Findings carried in

| Finding | Verdict | Evidence |
|---|---|---|
| I1: the project read as "<outside the project>" (a sign after the root ate the project's text) | ADDRESSED | `beside` at :387 only takes a run-on that starts with `~`, `+` or a non-ASCII letter. `see /Users/dev/repo&&npm test` gives `.&&npm test`. `«.»`, `“.”`, `.—the project`, `.…` and `.）` are all kept now; 4ea62a1c ate each of them. `DEV~1`, `dev+old`, `devé`, combining marks and CJK run-ons are still taken whole. Windows `cd C:\Users\dev&&npm test` keeps `&&npm test` (4ea62a1c: `cd <outside the project> test`). |
| M1: a known folder deeper inside a UNC path showed the host and share | ADDRESSED (residue in m6) | `IN_UNC` at :277 is used in the `bare` form at :296 and in the POSIX return of `baseSource`. All of these give `<outside the project>/x` with no host or share: `\\host\share\home\dev\x`, `\\host\a\b\c\home\dev\x`, `\\?\UNC\host\home\dev\x`, the JSON-escaped forms, `\\DAVIDS-PC\share\home\dev`, `\\host\share$\Users\dev\x`, `(\\host\...)`, `=\\host\...` and three leading backslashes. |
| Drive-relative (`C:Users\dev`, separators dropped) | ADDRESSED | `gluedFolders`, `gluedBase` and `driveRead` (:226-262), `separatorReading` (:200) and `unglue` (:411). These are clean: `open 'C:Users\dev\repo\x.json'` gives `'x.json'`, `cd C:Usersdevrepo` gives `.`, `C:Usersdev` gives `<outside the project>`, and `c:usersDEVrepo\src` gives `src`. The fields `C:Users\...` and `C:Usersdevrepo\...`, `{"cwd":"C:Users\\dev\\x"}` and `C:UsersAnn Leex` are clean too. |
| Percent-encoded folders | ADDRESSED (residue in m5; part of I-1) | `urlSource`, `unescapeUrl` and `decodeUrls` (:307-350); `relativePath` decodes at :179. These are clean: `C%3A%5CUsers%5Cdev%5Cx` in both hex cases, `%2F`-only forms, drive-less `%5CUsers%5Cdev`, encoded `~` and `+`, `vscode://file/C%3A/...`, `?path=%2Fhome%2Fdev%2Fnotes`, `Ann%20Lee`, and fields. `src/a%20b.ts` and a `src/%2Fhome%2Fdev.md` field are kept as written, which is correct. |
| Shell-prompt account names | ADDRESSED (side effect in m2) | `PROMPT_AFTER` and `promptPattern` (:359-370), `unprompt` (:418). Bash, zsh, bracketed, MINGW64, MSYS, uppercase and `.local` prompts are hidden. `root@` is kept, plain emails are kept, and so are `@dev/pkg`, `git@github.com:` and `dev@1.2.3`. `scp`/`rsync` `dev@host:/path` is hidden too, which is fine. |
| M5: WSL `/mnt/c/`, and the slash before a known folder that runs on from a name | ADDRESSED | `/mnt/` is added in `separatorReading` (:200) and the lead slash is kept in `knownHit` (:400). `/mnt/c/Users/dev/repo/src/a.ts` gives `src/a.ts` in both text and fields. `a/<outside the project>/x`, `https://example.com/<outside the project>/x` and `vscode:/file/<outside the project>/x` now keep their slash. |
| M2, M3, M4 | Accepted known limits | Not re-opened. |

## New findings

### I-1 Important (regression): quadratic time on long tokens, on the Electron main thread
`sanitizeWorld` and `sanitizeText` run synchronously in the main process (`src/main/world/export.ts:236`, `:486-487`). No worker is involved, and `validate.ts` puts no cap on string lengths. The world can come from a cloned remote repository, so an attacker can reach this.

Times in ms, `text` (sanitizeText) and `field` (relativePath); timings were noisy because other probes ran at the same time:

| Input (no whitespace) | Size | 4ea62a1c | a9ca5d76 |
|---|---|---|---|
| minified code `a.b(c)&&d[e]=f/g*h;` repeated, POSIX | 256 KB | 6 | **34,089** |
| same, Windows ctx | 256 KB | 5 | **16,872** |
| base64-like token with some `/`, POSIX | 256 KB | 6 | **36,160** |
| `/` run, POSIX | 64 KB | 28,514 / field 0 | **111,602 / field 51,025** |
| `\` run, POSIX | 64 KB | 16,374 / field 7 | **76,450 / field 38,856** |
| `/` run, Windows | 64 KB | 14,149 / field 0 | **46,640 / field 40,635** |
| `a/home/devx` repeated, POSIX | 64 KB | 8 | **8,825** |
| `/mnt/c` repeated, POSIX | 64 KB | 9 | **5,640** |
| `file:/` repeated, Windows | 64 KB | 4 | **7,710** |
| `%2F` run, POSIX | 64 KB | 3 | **3,726 / field 3,942** |

Growth is quadratic, so a 1 MB minified or base64 line (a vendored bundle, a data: URI) would take more than 10 minutes at head; at 4ea62a1c it took milliseconds. Prose, paths in prose, JSON and prompts stay linear at 1 MB (head: 22-192 ms).

Bisected with patched copies of the head source:
- **`IN_UNC` (:277)** is a variable-length lookbehind `(?<!...[^\s"'<>|]*)` inside `baseSource` (:296 and the POSIX return). At every slash it scans back over the whole token, which makes it O(n) per position. With IN_UNC disabled, the minified 256 KB case drops from 34 s to 8 ms, and `a/home/devx` from 297 ms to 3 ms at 16 KB.
- **`URL_SEP` `(?:[\\/]|%2F|%5C)+` in `decodeUrls` (:307, :343)** is now also called on every path field through `relativePath` (:179). It restarts on each separator of a run. With it disabled, the field time for a 16 KB `/` run drops from 1,762 ms to 0 ms.
- The run-of-separators cost in the known pattern's `SEP` was already there at 4ea62a1c (563 ms for 16 KB). It now has more alternatives, so it is about 4 times worse.

Suggested fix:
- Replace the lookbehind with a linear pre-pass that records the UNC token spans, and skip matches inside those spans in the replacer callbacks.
- Anchor `URL_SEP` and the `SEP` alternatives so a run is only tried at its first separator (`(?<![\\/])`, `(?<!%2F|%5C)`), or collapse separator runs before matching.
- Add a test that runs 1 MB of minified-code-like text, a 1 MB `/` run and a 1 MB field through `sanitizeText` and `relativePath` within a budget of about 1 s each.

### I-2 Important (pre-existing, newly found): an 8.3 short name of an account longer than 8 characters shows
Every earlier probe used a 5-letter account, where the 8.3 name (`DEV~1`) is a run-on of the account and `beside` takes it. For `C:\Users\DavidEngelhart` (this laptop: TEMP is `C:\Users\DAVIDE~1\AppData\Local\Temp`), the short name `DAVIDE~1` matches no known base. It is caught only when the generic revealing pass happens to see a drive and a deeper name. The results are the same at 4ea62a1c and a9ca5d76:
- `see /c/Users/DAVIDE~1/AppData/Local/Temp/x.txt now` (Git Bash) is unchanged, so it **leaks**.
- `see /c/Users/DAVIDE~1 now` is unchanged, so it **leaks**.
- `see \Users\DAVIDE~1\x now` is unchanged, so it **leaks**.
- `see C:\Users\DAVIDE~1 now` and `cwd: C:\Users\DAVIDE~1` give `<outside the project>/DAVIDE~1`, which **leaks the short name**. A field gives the same.
- `C:\Users\ANNLEE~1` (for `Ann Lee`) behaves the same way.
- Caught: `C:\Users\DAVIDE~1\AppData\...\x.txt`, the JSON-escaped `C:\\Users\\DAVIDE~1\\...`, `file:///C:/Users/DAVIDE~1/x` and the `/c/Users/DAVIDE~1/x` field.

Because a project under the 8.3 spelling is read as outside, `C:/Users/DAVIDE~1/repos/termpolis/src/a.ts` gives `<outside the project>/a.ts` (cosmetic).

Suggested fix: for each base whose last name is longer than 8 characters or holds a space or dot, also accept that name's 8.3 shape at the same position: the first 6 (or fewer) of its letters after dropping spaces and dots, then `~` and a digit, with an optional `.EXT`. Add test rows for `/c/Users/DAVIDE~1/...`, `\Users\DAVIDE~1\x` and a bare `C:\Users\DAVIDE~1`.

### Minor
- **m1. Sibling leak (implementer concern 1).** `C:\Users\devx` gives `<outside the project>/devx`, and `C:\Users\devnotes.txt` gives `<outside the project>/devnotes.txt`. The second is the realistic case (`home + 'notes.txt'` with the separator dropped). The string alone cannot tell it from a real neighbour such as `dev2`, so I accept it as a known limit. A cheap improvement: in a folder at home's level, hide a name that starts with the account (case-insensitive) as a bare `<outside the project>`. That widens M2 only to names that already carry this account.
- **m2. Prompt rule over-redacts (implementer concern 2), confirmed.** `mail dev@example.com foo > out` gives `mail <outside the project> foo > out`, and `--author dev@example.com --oneline > log` gives the same kind of result. It only over-redacts, and only this account's own local part, so I accept it.
- **m3. Forward-slash UNC.** On POSIX, `//host/share/home/dev/x` gives `//host/share/<outside the project>/x` (implementer concern 3): the host shows, which is outside the definition and now stated in the header, so I accept it. On a **Windows** context, `//host/share/Users/dev/x`, `//host/Users/dev` and `smb://host/share/Users/dev/x` come out **unchanged**, so the account and host both show. That is the Git Bash spelling of the UNC form M1 asked for, and it is pre-existing (identical at 7d397c50). In a field, the same string gives `<outside the project>/x`.
- **m4. A sign after the home folder shows the deeper names (I1 tradeoff).** `C:\Users\dev%20x\y` gives `<outside the project>%20x\y`, and likewise `dev&x`, `dev(1)\secret\notes.txt`, `dev=old`, `dev@corp`, `dev#2`, `dev$`, and POSIX `dev*`. 4ea62a1c gave `<outside the project>/y`. These are names inside a folder beside home rather than the account name itself. Consider applying the I1 keep-the-text rule only after the project root, and taking the old run-on to the next separator after home and userData.
- **m5. Encoding residue.** Double-encoded `%253A` and `%252F` are not decoded, and a form-encoded space (`Ann+Lee`) shows the name.
- **m6. UNC prefix gaps (M1 residue).** With a word character, `:`, `$`, `-`, `%` or `.` right before the double backslash, the share name shows: `x\\host\share\home\dev\x` gives `x<outside the project>/share<outside the project>/x`, and so do `a.ts:12:\\host...`, `$\\host...` and `a\\host\share$\Users\dev\x`. The account is hidden. This is the same as at 4ea62a1c and follows from IN_UNC's prefix class at :277. Accept it or document it.

Cosmetic (not counted): `C:Usersdev.txt` gives `<outside the project>/.txt`. A drive-less `vscode://file/Users/dev/x` on a Windows context stays unchanged after the field and text passes (unrealistic form).

## Tests, coverage, bundle
- **Red first:** all 6 tests added in round 4 fail against the 4ea62a1c source, and all 148 pass at head. I put the 4ea62a1c source in the worktree, ran the head test file and restored it with `git checkout`; the worktree is clean afterwards.
- **Coverage** of `exportSanitize.ts` with `exportSanitize.test.ts` alone: 100% statements (300/300), branches (235/235), functions (97/97) and lines (212/212).
- **No timing test** exists for any of the new regexes, which is how I-1 got through.
- **ES2020:** the added lines contain no `.at(`, `findLast`, `replaceAll`, `Intl.Segmenter`, `structuredClone` or `hasOwn`. Lookbehind and `\p{L}` with the `u` flag are ES2018, so they are fine.
- **Bundle:** `vite build -c vite.world.config.ts --mode export` (built into scratch) gives `world-export.js` at 736,871 bytes, under 800,000, matching the report.

## Implementer's concerns
1. Sibling leaks (280 probe rows): accepted as Minor m1, with a cheap prefix rule suggested.
2. The prompt rule hiding `dev@` in email-like text: confirmed. Over-redaction only, so Minor m2.
3. `//host/share/home/<account>` showing the host: acceptable as documented. The Windows-context variant shows the account too, which is Minor m3.
