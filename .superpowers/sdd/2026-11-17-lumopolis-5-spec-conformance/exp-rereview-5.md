### Finding Verdicts

- **I-1: sanitizer time is quadratic on long tokens (IN_UNC lookbehind, URL_SEP)** — ADDRESSED. `RUN_START` (exportSanitize.ts:351) anchors each separator run so it is tried at most twice. `SHARE_START`/`SHARE` (:354-355) and the forward `UNC_TOKEN` match replace the variable-length lookbehind. `TRAILING` and the `trimSlashes` loop remove the other two back-scans. Checks run on head 100ddcca:
  - The scratch linearity scan (`exp-rr5/scan.cjs`) times 150 run units, 21 single-token shapes and 4 random mixes, in 5 contexts, as both text and field, at 16 KB, 64 KB and 256 KB. 0 shapes flagged. The worst 4x step ratio was 6.63 (winSp field, run of `\`, 28 ms at 256 KB).
  - The units include runs of `/`, `\`, `~`, `//`, `smb:`, `smb://`, `%2F`, `%5C`, `+`, `~name`, `DAVIDE~digits`, mixed `/\%2F%5C` and `/\~`, long share hosts and folders, and `%2Fhome%2FAnn+…+Lee`.
  - The 1 MB pass is reported under Verdict.
  - `exportSanitizeCost.test.ts` passes under coverage while the 1 MB scan loaded the machine (2 files, 159 tests).

- **I-2: the 8.3 short name of an account longer than 8 characters leaks** — NOT ADDRESSED for dotted account names. Undotted names are fixed. `shortSource` (exportSanitize.ts:173-177, documented at :168-172 and in the header at :25) builds the short name as "the first 6 characters with spaces and dots removed, then `~N`", and requires the name to be longer than 8 characters or to hold a space. That is not how Windows shortens a name with a dot. Windows takes the part before the last dot (other dots and spaces removed), cuts it to 6 characters, adds `~N`, then adds `.` and the first 3 characters after the last dot:
  - `david.engelhart` becomes `DAVID~1.ENG`; shortSource expects `DAVIDE~N`;
  - `ann.lees` (8 characters) becomes `ANN~1.LEE`; shortSource gives no short name at all, because of the length rule.

  A `first.last` account is the common corporate shape, so the requirement "including Windows 8.3 short names of the account folder" fails for it. Results on head with home `C:\Users\david.engelhart` (`exp-rr5/leak.cjs`, the `dotted` and `dot8` rows):
  - These are left unchanged in text, so the whole short name leaks:
    - `see /c/Users/DAVID~1.ENG/AppData/Local/Temp/x.txt now`
    - `\Users\DAVID~1.ENG\x`
    - `C%3A%5CUsers%5CDAVID~1.ENG%5Cx` (also in a field)
    - `%2FUsers%2FDAVID~1.ENG%2Fx`
    - `C:UsersDAVID~1.ENGx`
    - `//host/share/Users/DAVID~1.ENG/x`
    - `smb://host/s/Users/DAVID~1.ENG/x`
    - `/cygdrive/c/Users/DAVID~1.ENG/x`
  - `C:\Users\DAVID~1.ENG` becomes `<outside the project>/DAVID~1.ENG`, in both text and field.
  - The same set leaks for `ann.lees` with `ANN~1.LEE`.

  The tests (exportSanitize.test.ts:1072-1091) cover only `DAVIDE~1` and `ANNLEE~1`. The output is the same at a9ca5d76, so nothing regressed, but the defect the finding names still exists.

  Fix: build the short name from the base before the last dot (at most 6 characters, other dots and spaces removed), then `~[1-9][0-9]*`, then an optional `\.` plus the first 3 characters after the last dot. Require it when the base is longer than 8 characters, the extension is longer than 3, the name holds a space, or the name holds more than one dot. Add test rows for `david.engelhart` (`DAVID~1.ENG`) and `ann.lees` (`ANN~1.LEE`) in the Git Bash, encoded, glued and share forms.

- **m3: forward-slash and `smb:` UNC paths on a Windows context** — ADDRESSED for the shapes the finding named:
  - `SHARE` (exportSanitize.ts:354-355) is used in baseSource's drive branch and in `urlSource` (:413). plainPath strips `^smb:(?=[\\/]{2})`.
  - In text, these now give `<outside the project>/x`: `//host/share/Users/dev/x`, `smb://host/share/Users/dev/x`, `SMB://host/Users/dev`, `//DAVIDS-PC/Users/dev/x`, `//host/s/x/Users/dev/y`, `smb:\\host\…`, and the forms after `(`, `"`, `=`, `,`, `;smb:`, `@`, `*`, `&`, `+`, `#` and `!`.
  - The residue is listed under New Breakage (Minor).

- **m5 (`+` part): `Ann+Lee` in an encoded known folder** — ADDRESSED.
  - `plusNames` (:403) feeds `urlSource` (:413-415), `spaced` (:465) and `urlForms` (:451, now `[RegExp, Set]`). They read `+` as a space in the folder part only.
  - `%2Fhome%2FAnn+Lee%2Fx`, `C%3A%5CUsers%5CAnn+Lee%5Cx` and `?p=%2Fhome%2FAnn+Lee%2Fx` now give `<outside the project>/x`.
  - `%2Fhome%2FAnn+Lee%2Frepo%2Fa+b.ts` keeps the file's `+` (`a+b.ts`).
  - `%2Fhome%2FAnn+Leex%2Fy` is not over-matched.

### New Breakage in the Fix Diff

- **Differential fuzz, a9ca5d76 vs 100ddcca** (`exp-rr5/fuzz.cjs`): 40,000 random token strings × 5 contexts × text and composed field. Results:
  - 0 regressions: no output that was clean before leaks now.
  - 198 fixed.
  - 0 changed-but-clean diffs outside `smb:` fields.
  - The 1,752 clean `smb:` field diffs are the intended m3 change. `smb://h/…` used to become `smb:/h/…` and now becomes `<outside the project>/…`. That is not over-redaction: a share is outside the project.
  - The 787 "both leak" diffs are pre-existing words outside a path (for example `:DavidEngelhart+`), where head hides more than a9c did.
- The 8 earlier probe files (`exp-rr4/shapes*.cjs`) show no new over-redaction; every diff from a9c is a fix. No previously correct output changed in the probes.
- Minor (m3 residue, not covered by the fix): `smb:///host/Users/dev/x` and `///host/Users/dev/x` are left unchanged in text. The three-slash forms fall outside `SHARE`'s `//host` (exportSanitize.ts:355).
- Minor (m3 residue): a percent-encoded share is left unchanged in text and field: `%2F%2Fhost%2Fs%2FUsers%2Fdev%2Fx` and `smb%3A%2F%2Fhost%2Fs%2FUsers%2Fdev%2Fx`. `urlSource` (:413) adds `SHARE` only to the plain-slash form.
- Minor (m3 × m5): `smb://host/s/Users/Ann+Lee/x` is left unchanged in text; the field is clean. `plusNames` applies only to the encoded forms (:403-415), so `Ann+Lee` after a plain `smb://` does not match `Ann Lee`. Plain `/home/Ann+Lee/…` is handled (test :1155), so the share form is the only gap.
- Minor (implementer concern 4): a hashed 8.3 name (`DA1F2B~1`) is not matched (`C:/Users/DA1F2B~1` becomes `<outside the project>/DA1F2B~1`). Windows uses that form only after four clashes on the same 6-character base, so it is rare. The header (:25) does not list it as a limit and should.
- Minor (test robustness, implementer concern 1): the timing test is robust enough to keep.
  - It takes the minimum of 5 interleaved rounds after a warm-up and allows 3 attempts. The limit of 24 sits 2.7x above the worst ratio seen (9.01) and well below the quadratic ratio of 64.
  - `Math.max(a, 0.01)` can only lower the ratio, so a fast machine cannot fail it falsely.
  - It passed here with coverage on and under load.
  - Its 8 shapes do not include runs of `~`, `smb:`, `%2F` or `+`, which were the I-1 hot spots this round touched. A regression there would get past it. Adding `text: a run of ~`, `field: smb:// + folders` and `text: %2F run after an encoded home` would close that.

### Out-of-Scope Observations

- A share path in a field that starts with a sign keeps the host and the account. `relativePath('(//host/s/Users/dev/x)')` gives `(/host/s/Users/dev/x)`. The same happens after `"`, `=`, `,`, `;smb:`, `@`, `*`, `&`, `+`, `#` and `!`. After the sign only one slash is left, so the composed text pass does not hide it either. The output is the same at a9ca5d76. Path fields rarely start with a sign.
- A home folder with a trailing dot shows the account in a field. `C:\Users\dev.`, `/c/Users/dev.` and `//host/s/Users/dev.` give `<outside the project>/dev.` (the basename rule). In text it is correct (`<outside the project>.`). The field output is the same at a9ca5d76.
- Implementer concern 2: a bare `?p=` field prints `?p=/home/Ann Lee/x` from `relativePath` alone. The export always composes `text(relativePath(…))` (exportSanitize.ts:626), which gives `?p=<outside the project>/x`. The `%20` form behaved the same before this round. Acceptable.
- Implementer concern 3: `//host/share/home/dev/x` with a POSIX home gives `//host/share/<outside the project>/x`. The host stays but the account is hidden. Acceptable, and in line with the header's share rule (:26).
- Implementer concern 5: another account's `//host/share/Users/other/x` and `smb://host/share/Users/other/x` are left unchanged. The header (:27-29) documents this limit. Acceptable.
- `+` residue: `%2Fhome%2FAnn++Lee`, `%2Fhome%2F+Ann+Lee` and `%2Fhome%2FAnn%2BLee` keep the words. These do not spell the folder, so this is acceptable. `%252F` is the accepted double-encoding limit.
- The implementer's claims were spot-checked:
  - 159 tests pass, re-run here on the 2 files with coverage;
  - exportSanitize.ts coverage is 100% (374/374 statements, 290/290 branches, 121/121 functions, 270/270 lines);
  - `dist-world/world-export.js` is 736,871 bytes, under 800,000.
  - The new code uses only ES2020 regex features (lookbehind and `i`; no `v` flag and no `d` indices).

### Verdict

**Fix round:** Findings remain open. I-2 is NOT ADDRESSED for dotted account names: a `first.last` account's 8.3 name (`DAVID~1.ENG`, `ANN~1.LEE`) leaks in every path form. The cause is `shortSource` at exportSanitize.ts:173-177, which uses the wrong rule for a name with a dot. I-1, m3 and m5 `+` are addressed, and no Critical or Important breakage is new. Minor: 5 in the fix diff (three-slash share, percent-encoded share, `smb://…Ann+Lee` in text, hashed 8.3 name, gaps in the cost test's shapes). The sign-prefixed share in a field and the trailing-dot account in a field are older issues, listed under Out-of-Scope. 1 MB linearity pass: one shape was flagged, a winSp field made of `/home/dev` repeated. It took 25 ms at 256 KB and 253 ms at 1 MB, a step ratio of 10.1. Timed again with the best of 4 runs, it is linear: 40, 56, 162 and 312 ms at 256 KB, 512 KB, 1 MB and 2 MB, against 34, 64, 138 and 279 ms at a9ca5d76. The flag was timing noise (most likely garbage collection), not a quadratic path. Every other shape was linear up to 1 MB.
