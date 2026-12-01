# EXP re-review 2: fix round 509f6877..911851a6 (t11/exp)

Reviewer: re-reviewer, 2026-11-24. Worktree `C:\Users\DavidEngelhart\repos\termpolis-exp` at 911851a6, read-only (`git status` clean before and after). The scope is N1 to N4 from `exp-rereview-1.md`, the three fix commits (5b163800, 97af7821, 911851a6) and the "Fix round 2" section of `exp-report-r1.md`. Code the diff does not touch was not reviewed again; anything found there is under "Out of scope".

## What I ran

Every run used `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER` with `/c/Program Files/Git/cmd` first on PATH. Builds, bundles and coverage output went to the scratchpad and were deleted afterwards. There was no npm install and no full suite.

| Run | Result |
|---|---|
| `vitest run`: the 13 covering files from the report, with `--coverage` included for exportSanitize.ts, askIndex.ts and exportIpc.ts | 13 files, 529 passed; 100/100/100/100 (598 statements, 430 branches, 150 functions, 438 lines) |
| Leak probe: esbuild bundles of exportSanitize.ts at 911851a6 and at 509f6877, run side by side. 9 contexts (Linux, macOS, a home under `/data/u`, a home under `/export` with the project elsewhere, a POSIX design world, Windows on C:, a home on D:, the project on D: with the home on C:, and a Windows design world). About 60 path forms each: POSIX and Windows, leading backslash, drive-relative, `\\?\`, `\\.\`, `\\?\UNC\`, admin share, mixed and doubled separators, `..` climbing back inside, trailing separators, `file:` URLs, percent-encoding, case changes, 8.3 names, Git Bash and Cygwin forms. Each form was run as a path field and inside 32 text wrappers (quotes, brackets, `cwd:`, `a.ts:12:`, `PATH=…:`, JSON, line ends and others) | 17,787 cases. The only forms that leak now and did not at 509f6877 are R1 (POSIX, all contexts) and R2 (Windows, 4 cases) |
| Targeted probes: `onDrive` with a UNC root and a drive home, the project on D: with the home on C:, single-letter top folders (`\a\b.ts`), `\D\repo`, `//?/D:/…` | no leak; a drive-less `\repo\a.ts` with a project at `D:\repo` now resolves into the project (`a.ts`), which is safe |
| `tokenize` (esbuild bundle of askIndex.ts) on `1️⃣`, `1⃣`, `❤️`, `❤`, `#️⃣`, NFC and NFD `café`, ASCII | the keycap with and without VS16 gives the same token; ASCII is unchanged |
| `vite build -c vite.world.config.ts --mode export --outDir <scratch>` and then `checkBundle(<scratch>)` | 736,865 bytes (bound 800,000), `checkBundle` returns `[]`, no .wasm. Byte-identical to the worktree's `dist-world/world-export.js`. The VS strip `/[\uFE0E\uFE0F]/g` is present. No `</script`, `<!--`, `import(` or `import.meta` |
| ES2020: the diff's added lines checked for `.at(`, `replaceAll`, `findLast`, `??=`, `\|\|=`, `&&=`, `hasOwn`, `structuredClone` | none. Lookbehind (ES2018) was already in REVEALING_PATH. The six `.at(` in the bundle are Three.js `Ray.at` and appear in both builds |

## Findings from re-review 1

### N1. A backslash-rooted path inside the project was shown whole on POSIX: **Fixed for its own cases, with a regression (R1)**

- `separatorReading` now applies `onDrive` only when the home is on a drive. `backslashKept` refuses a leading `\`. The POSIX `baseSource` now also matches a backslash-written folder, so `\home\dev\repo\a.ts` gives `a.ts`, and `\a.ts` gives `<outside the project>/a.ts` as ruled.
- The three new tests fail at 509f6877 and pass now.
- The guard added for this (`(?<![\w.$:\\/-])` in front of a backslash folder) is too wide. See R1.

### N2. A digit keycap with VS16 did not match: **Fixed**

`tokenize` strips U+FE0E and U+FE0F after NFC, so `1️⃣` and `1⃣` both give the token `1⃣`. No `u` flag is needed because both selectors are in the BMP. The new askIndex test covers it. The shipped bundle carries the strip.

### N3. Stale comment at exportIpc.ts:130: **Fixed**

The comment is removed. No code changed.

### N4. Report section missing: **Fixed**

`exp-report-r1.md` has a "Fix round 2" section, and its numbers match my run.

## New findings (in the diff)

### R1 (Critical). POSIX free text: a backslash-written home or project folder after `.`, `..`, a word character, `:`, `-` or `$` is no longer rewritten, and some forms now print the account name

- **Cause.** The new POSIX `baseSource` prefix `(?:[\\/]{2}[?.]|(?=/)|(?<![\w.$:\\/-]))` means the known-folder pass only takes a backslash folder that has nothing before it. At 509f6877 it matched anywhere.
- **What happens now:**
  - Some forms pass whole and keep the account: `a.ts:12:\home\qacct\x`, `-\home\…` and `$\home\…`.
  - For `cwd:\home\qacct`, REVEALING_PATH's `(?<=[a-z])[a-z]:\\` takes `d:\home\qacct` for a drive path. The result is `cw<outside the project>/qacct`, so the account becomes the basename.
- **Scale.** About 210 of the probe's cases per POSIX context: 620 after `.`, 295 after a word character, 66 after `:`, 36 after `-` and 36 after `$`.

| Text (Linux home `/home/qacct`; macOS `/Users/macct` is the same) | 911851a6 | 509f6877 |
|---|---|---|
| `cwd:\home\qacct` | `cw<outside the project>/qacct` | `cwd:<outside the project>` |
| `a.ts:12:\home\qacct\x` | unchanged (leaks) | `a.ts:12:<outside the project>/x` |
| `see src\..\..\..\home\qacct\.ssh\id_rsa now` | unchanged (leaks) | `see src\..\..\..<outside the project>/id_rsa now` |
| `see ..\home\qacct\x now`, `.\home\…`, `-\home\…`, `$\home\…` | unchanged (leaks) | rewritten |
| `PATH=/bin:\home\qacct\bin` | `PATH=/bi<outside the project>/bin` (eats `n:`) | `PATH=/bin:<outside the project>/bin` |

- **Why this is Critical.** It is the same class as C1 and N1, a home folder shown in the export. The text form of re-review 1's own C1 example, `src\..\..\..\home\dev\.ssh\id_rsa`, leaks again.
- **Why the tests missed it.** The suite tests `cwd:` and `a.ts:12:` only with forward slashes (exportSanitize.test.ts:488-490). The `.ssh` case is tested only through `relativePath` (line 721).
- **Fix direction.** The lookbehind is there so that `\\host\home\ann` stays a folder on that host. Keep only that exclusion: refuse a match right after `\\name\` (a backslash with a name before it that starts with `\\`). Allow `.`, `..`, `:`, `-`, `$` and a word character before the folder, which is what 509f6877 did.
- **Tests to add (Linux and macOS):**
  - `cwd:\home\dev` and `cwd:\home\dev\x`;
  - `a.ts:12:\home\dev\x`;
  - `see src\..\..\..\home\dev\.ssh\id_rsa now`;
  - `see ..\home\dev\x now`;
  - `PATH=/bin:\home\dev\bin`.

### R2 (Important). Windows JSON-escaped 8.3 home with no drive shows the short account name

- **Example.** In the Windows context (home `C:\Users\wacct`), `{"cwd":"\\Users\\WACCT~1\\x"}` gives `{"cwd":"<outside the project>/WACCT~1\\x"}`. At 509f6877 it gave `<outside the project>/x`. The same happens in every Windows context, 4 probe cases in all.
- **Cause.** The new drive `bare` alternative lets the known pass take `\\Users\\WACCT` as the home. The end check `(?![\w-]|\.[\w.-])` allows a `~` after it, and `i` folds the case. `relativePath` then reads the leading `\\` as a UNC host, so `WACCT` becomes the basename, and `~1\\x` is left in the text. Before, REVEALING_PATH took the whole run.
- **Single backslash.** `\Users\WACCT~1\x` gives `<outside the project><outside the project>/x`. That is a new improvement (it leaked at 509f6877) but prints a doubled marker.
- **Fix direction.**
  - End a known folder only at a separator, a quote, whitespace or end of text, not before `~`, so an 8.3 name is left whole to REVEALING_PATH.
  - Or, in `bare`, match a doubled leading separator as one root rather than as UNC.
- **Tests to add:** `{"cwd":"\\Users\\DEV~1\\x"}` and `see \Users\DEV~1\x now` in the Windows context.

### Counts

Critical 1 (R1), Important 1 (R2), Minor 0.

### Improvements seen (no action)

The drive `bare` form now catches several Windows forms that leaked at 509f6877:

- `see \Users\wacct now`;
- `"\Users\wacct"`;
- `see \\?\Users\wacct now` and `\\.\Users\wacct\x`;
- the field forms `\\?\Users\wacct\repo\a.ts` and `//?/Users/wacct/repo/a.ts` (now `a.ts`).

The POSIX long form `\\?\home\qacct` now gives `<outside the project>` instead of `\\?<outside the project>`.

## Out of scope (same output at 509f6877 and 911851a6)

1. A doubled leading backslash is read as UNC, so the account becomes the basename:
   - `{"cwd":"\\Users\\wacct"}` and `see \\Users\wacct now` on Windows give `<outside the project>/wacct`;
   - `{"cwd":"\\home\\qacct"}` and `//home/qacct` on POSIX give `<outside the project>/qacct`;
   - `/\home\qacct` behaves the same way.
2. Windows `cwd:\Users\wacct` gives `cw<outside the project>/wacct`. This is the REVEALING_PATH `[a-z]:\\` read that R1 now also triggers on POSIX.
3. Windows text `a.ts:12:\Users\wacct\x` and `..\..\Users\wacct\x` pass whole. These are never caught, by either version.
4. A drive-relative `C:Users\wacct\x` passes whole as a field (`C:Users/wacct/x`) and in text.
5. A percent-encoded home (`%2Fhome%2Fqacct%2Fx`) passes whole. This is a ruled known limit.
6. A UNC path ending in the account name (`\\host\home\qacct`) shows the account as the basename. This is by design for a folder on another host.

## Constraints

- Worktree not edited.
- Only the covering tests were run; no full suite, no npm install.
- Every probe was a throwaway file in the scratchpad and was deleted.
- No process, network or credential-store commands were run.
- No Artifact was published.

## Verdict

**NEEDS FIXES.** N1 to N4 are fixed as asked, but the N1 guard reopens the C1 class in POSIX free text (R1, Critical) and adds a Windows 8.3 leak (R2, Important). Both need a fix and the tests listed above before EXP can be approved.
