### Finding Verdicts

Head checked: b5ca9aa3 (diff 100ddcca..b5ca9aa3). `exportSanitize.test.ts` and `exportSanitizeCost.test.ts` pass with coverage on: 2 files, 167 tests, 100% statements, branches, functions and lines (403/403, 331/331, 126/126, 296/296), matching the report. leak.cjs and fuzz.cjs (30,000 cases, 100ddcca against b5ca9aa3, with a new `dotted` context and a check for a broken `<outside the project>` token) were re-run against a bundle built from b5ca9aa3.

- **I-2: the 8.3 short name of a dotted account leaks**: ADDRESSED.
  - `shortSource` (exportSanitize.ts:186) now builds the Windows rule. The head is the part before the last dot (spaces and dots removed), cut to 6 characters, then `~N`, then `.` and up to 3 characters of the extension. A name that already fits 8.3 is skipped.
  - The leak.cjs `dotted` and `dot8` rows now show 0 leaks. Before, every row leaked.
  - Tests cover this at exportSanitize.test.ts:1128-1135. They check `DAVID~1.ENG`, `david~2.eng`, `DAVID~1` and `DAVIDE~1` in every path form, and that the near-misses `DAVID~1.EN` and `DAVID~1.ENGx` are left alone.
- **Residue: three-slash share (`smb:///host/Users/dev/x`, `///host/...`)**: ADDRESSED in the account sense.
  - The text gives `smb:///host/<outside the project>/x`. The field gives `<outside the project>/x`.
  - The backstop does this (backstopOf :540, backstopped :554). Test :1200-1201.
  - The host still shows. The header lists that (:31-33, :38-39).
- **Residue: percent-encoded share (`%2F%2Fhost%2Fs%2FUsers%2Fdev%2Fx`, `smb%3A%2F%2F...`)**: ADDRESSED in the account sense.
  - The result is `%2F%2Fhost%2Fs%2F<outside the project>/x`. That mixes encoded and plain slashes, but it is only cosmetic, and the header gives it as its own example (:33).
  - Test :1202-1203.
- **Residue: `smb://host/s/Users/Ann+Lee/x` in text**: ADDRESSED.
  - The text gives `smb://host/s/<outside the project>/x`. The `+` spelling is one of the backstop's forms (:545).
  - Test :1204. `x/Users/Ann+Lee/y` and `x/Users/Ann%20Lee/y` are covered too (:1205-1206).
- **Residue: trailing-dot home in a field (`C:\Users\dev.`)**: ADDRESSED.
  - relativePath's named check now accepts dots alone after the name (:257, `/^\.+$/.test(after)`).
  - The field gives `<outside the project>.`, where 100ddcca gave `<outside the project>/dev.`. `C:/Users/dev..` gives `<outside the project>..`.
  - Test :1209-1210.
- **Residue: sign-prefixed share in a field (`(//host/s/Users/dev/x)`)**: ADDRESSED in the account sense.
  - The field gives `(/host/s/<outside the project>/x)`, so the host shows but the account does not. Test :1208.
- **Cost-test gaps (no runs of `~`, `smb:`, `%2F` or `+`)**: ADDRESSED.
  - `exportSanitizeCost.test.ts` grows from 8 shapes to 14 (:41-54). The new shapes are:
    - `~` after a short name's head;
    - an smb: URL with many folders;
    - `%2F` after an encoded home;
    - `+` after an encoded home;
    - the account's folder over and over, in text and in a field.
- **Hashed 8.3 name (`DA1F2B~1`) not in the header**: ADDRESSED. It is now a header-listed known limit (:44-46), with the reason: the hash cannot be worked out from the name, and only 2 letters show.

### New Breakage in the Fix Diff

Linearity on my own shapes. The 1 MB scan of every earlier shape flagged one: a winSp field of a mixed separator run, with step ratio 8.7 from 64 KB to 256 KB. Timed again (best of 3 runs), it is linear: 4.7, 23.3, 33.3 and 72.8 ms at 64 KB, 256 KB, 512 KB and 1 MB, against 4.1, 17.3, 44.3 and 79.9 ms at 100ddcca. The flag was timing noise.

I also timed 19 new shapes aimed at the backstop, in text and in a field, at 256 KB and 1 MB:

- account folder over and over;
- `~`, `.` and encoded repeats;
- slash, dot and `.,;x` runs after the account;
- `a:` and `file%3A` runs;
- mixed `%2F%5C` runs;
- `/Users%2F` runs;
- `~` digit runs;
- `DAVIDE~1`, `DAVID~1.ENG` and `DAVID~1.` repeats;
- `Ann+Lee` and `+` runs;
- `<outside the project>/Users/dev` repeats.

Every shape steps by 2.4x to 5.6x for 4x the input, so all are linear. The backstop is anchored by `URL_RUN`, and its rest is a single character class.

- **Minor: a `/Users/DAVID~1.` repeat costs about 8 times more than before. It is still linear.**
  - In text, with the `dotted` context, it takes 271, 542, 1,085 and 2,081 ms at 256 KB, 512 KB, 1 MB and 2 MB. At 100ddcca it took 33, 76, 138 and 226 ms.
  - That is above the report's 453 ms worst case, which measured other shapes.
  - The cost test checks ratios, so it cannot catch a change in absolute cost, and its shapes do not include the dotted short name.
  - Nothing grows quadratically. Ruling: accept, since export text fields are far below 1 MB.
- **Minor (ordering): the backstop can write the token twice.**
  - When an earlier pass has left `<outside the project>` right after an account folder, or right before an encoded one, the backstop matches the `/Users/dev` beside it. Its rest is then empty or is the account itself, so it writes `<outside the project>` again, against the token already there.
  - The cause is the end lookahead at :547, which accepts `<`.
  - Examples:
    - text `Ann/Users/dev/file:/Users/dev/z` gives `Ann/<outside the project><outside the project>/z`, where 100ddcca gave `Ann/Users/dev/<outside the project>/z`;
    - field `#%2FUsers%2Fdev~%2FUsers%2Fdev%3A//...` gives `#<outside the project><outside the project>:/...`.
  - Fuzz found 121 such cases out of 30,000, in unusual inputs only.
  - Nothing leaks, and the token never comes out broken (no stray `the project>` fragment). It only repeats.
  - An input that already holds a literal `<outside the project>/Users/dev/x` doubled the same way at 100ddcca, so that form is not new.
  - Ruling: accept as cosmetic, or collapse repeats of `<outside the project>` in backstopped as a one-line follow-up.
- **Minor (over-redaction ruling): a folder inside the project named as the account below its parent is hidden.**
  - `src/Users/dev/a/b/c.ts` now gives `src/<outside the project>/c.ts`. Three earlier tests were flipped to expect this.
  - It is acceptable for a privacy export:
    - it hides the account's own name, and nothing else is lost;
    - members are display lists, not join keys, so a collision only repeats a shown entry;
    - the header lists it as a known limit (:35-36).
  - Two side effects should be named in the ruling as well:
    1. The rest of the path is greedy (`[^\s"'<>|&#?]*`), so everything up to the last name goes, including entries joined by `;` or `:`. `a/Users/dev/x;b=c/d` gives `a/<outside the project>/d`, so `;b=c` is lost. The `:`-joined PATH case (`x/home/dev/bin:/usr/bin:/sbin` gives `x/<outside the project>/sbin`) behaved the same way at 100ddcca.
    2. The paths of web URLs are rewritten: `https://example.com/Users/dev/profile` gives `https://example.com/<outside the project>/profile`. For a `/home/<account>` URL this already happened at 100ddcca.
  - Dotfiles and home-manager repos that keep a `home/<user>/` tree will lose those folder names in an export.
- **Minor (fuzz "regressed": 32 rows, all one shape): a file name that starts with the account now shows.**
  - The field `;\\~%2FUsers%2Fdev%2FUsers%2Fdev~Users` now gives `;/~<outside the project>/dev~Users`. 100ddcca gave `;/~<outside the project>~Users`.
  - The backstop inside relativePath consumes the span first and keeps the last name, `dev~Users`.
  - This is the existing rule for last names: a real home path shows `dev-notes.md` at both heads (`C:\Users\dev\dev-notes.md` gives `<outside the project>/dev-notes.md`). Only the earlier passes' special handling of `dev~` hid it before.
  - No folder spelling of the account shows. Ruling: accept. It is the same as the basename rule.

### Out-of-Scope Observations

- leak.cjs at b5ca9aa3: 31 LEAK rows and 371 ok. Every remaining row is one of these:
  - a host or share shown without the account;
  - implementer concerns 3 and 5;
  - the accepted `+` and double-encoding limits (`Ann++Lee`, `Ann%2BLee`, `+Ann+Lee`, `%252F`).

  All are in the header (:38-44). No row shows the account's folder in a form the header does not list.
- Fuzz otherwise: 1,829 cases fixed and 873 changed but clean. The `smbField` class has 268 fixed and 238 changed but clean. 297 cases leak at both heads, in the header-listed forms.

### Verdict

**Fix round:** All findings addressed, no new Critical/Important breakage. I-2 is fixed for dotted names (`DAVID~1.ENG`). The 5 residue forms no longer show the account, and the host shows only where the header lists it. The cost test has 14 shapes. The hashed 8.3 name is a header-listed limit. Every shape is linear up to 1 MB (2 MB on re-timing).

This is the final round. The four Minors close as rulings:

1. the doubled `<outside the project>` token: cosmetic, accept or collapse it later;
2. the in-project folder hiding, its greedy rest and the URL paths: accept, header-listed;
3. the dotted short name costing 8 times more: linear, accept;
4. a file name that starts with the account showing: same as the basename rule, accept.

Counts: Critical 0 / Important 0 / Minor 4.
