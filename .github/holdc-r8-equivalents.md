# HOLD-C R8: equivalent mutants, pending the Opus delta review

Seven survivors of mutant run 46582441901. The coordinator accepted them provisionally; each becomes final only once the Opus delta
review has checked it on its own. Line numbers are at batch/holdc e75666249bf01796c7bddf432d8b55472db7d56a. Mutant definitions are in
`.github/holdc-r8-surv-wide.json` (on this wip commit) (find, then replace; each find matches exactly once).

Survivor accounting for run 46582441901 (25 survivors):
- 4 (b-44 x4) killed by 01d4fbfe (run 46591810097).
- 12 killed by 6be4d475 (run 46593098128).
- 7 equivalent, pending review (below).
- 0 survived.

## proof-13: src/main/agentProof.ts:146 (announceClaim)

- **Find:** `!validPid(pid) || pid === shellPid || token.epoch !== s.epoch`
- **Replace:** `!validPid(pid) || token.epoch !== s.epoch`
- **Argument:** with the `pid === shellPid` guard gone, an announce of the shell's own pid is still refused further down, on both paths.
  - macOS and Linux: the claim needs `ancestors(h.rows, pid).includes(shellPid)`. ancestors never contains the pid it starts from, because the walk stops before a ppid equal to the start pid.
  - Windows: the claim needs a baseline. The baseline is only an answer that shows the shell alone, with the shell's pid in it, and `base.includes(pid)` refuses.
  - The Windows half holds only if the baseline's shell pid and the announce's shell pid are the same pid. terminalManager supplies both from the same pty.
- **Invariants:**
  - agentProof.ts:133: the `ancestors` walk, guarded by `at.ppid !== pid`, so the start pid is never pushed.
  - agentProof.ts:149: the Unix path requires `ancestors(...).includes(shellPid)`.
  - agentProof.ts:98-99: `aloneOnConsole` requires `h.pids.includes(shellPid)`.
  - agentProof.ts:108: `shellSet` is set only through `aloneOnConsole(h, shellPid)`.
  - agentProof.ts:153-154: the baseline exists only once a line was accepted, and `base.includes(pid)` refuses.
  - agentProof.ts:72-78: `promptSeen` clears shellSet, so the baseline belongs to the current prompt only.
  - Same-pid contract, used for the Windows half:
    - terminalManager.ts:697 and :703: `observeHolder(id, token, h, shellPid)` is called with `shellPid = proc.pty.pid`.
    - terminalManager.ts:761: `announceClaim(id, token, h, proc.pty.pid, pid)`.
    - terminalManager.ts:703 and :760: both calls are guarded by `processes.get(id) === proc`.
- **Contract pin:**
  - tests/electron/terminalManager.test.ts:1023, "the baseline's answer and the announce are weighed against the same shell pid, the pty's own; the shell's pid is never the agent". It uses pass-through spies on the real agentProof:
    - every observeHolder call gets 12345 (the pty's pid);
    - both announceClaim calls get 12345;
    - announcing 12345 returns 'unproven'.
- **Defence in depth:** the guard stays in the source.

## proof-23: src/main/agentProof.ts:185 (provenHolder)

- **Find:** `    if (h.fg === undefined) return null\n`
- **Replace:** `\n`
- **Argument:** without the early return, the group is `rows.filter((r) => r.pgid === undefined)`. That is always empty, because a PsRow's pgid is always a number, and NaN is not undefined either. So `live` is empty, `live.length !== 1` holds, and the function returns null, which is the same result.
- **Invariants:**
  - shellAlone.ts:237: `PsRow.pgid: number`.
  - shellAlone.ts:248: the parser sets `pgid: Number(m[3])`.
  - agentProof.ts:186: the group filter.
  - agentProof.ts:187-188: `live` is filtered to the group, and `live.length !== 1` returns null.

## gate-10: src/main/switchGate.ts:220 (promptRule, no draft)

- **Find:** `line.oneLine && line.text.startsWith(head) :`
- **Replace:** `line.oneLine :`
- **Argument:** `line` is `promptLine(head)` with the same `head`. promptLine returns a oneLine line only in two cases:
  - the line at the mark, when `head === ''` (where startsWith('') is true) or when its text starts with head;
  - a row whose text starts with head.

  Every other shape it returns is `none`, with oneLine false, or null. So oneLine already implies `text.startsWith(head)`.
- **Invariants:**
  - switchGate.ts:211: `screenAt(...).promptLine(head)`, with the same `head` as :220.
  - src/shared/terminalScreen.ts:258: atMark is returned only when `head === ''` or `atMark.text.startsWith(head)`.
  - terminalScreen.ts:259-263: a row's line is returned only when `line.text.startsWith(head)`.
  - terminalScreen.ts:239, :241 and :264: otherwise `none` (oneLine false). :236/:238 return null.
- **Contract pin:**
  - tests/electron/terminalScreen.test.ts:387, "contracts over seeded screens: a oneLine line starts with its head; soft means nothing after the cursor".
  - It covers 3000 seeded screens × 4 heads, `''` included.
  - The test also asserts that the screens reach the case: more than 50 oneLine lines with a non-empty head.
- **Defence in depth:** the guard stays in the source.

## b-2: src/main/switchGate.ts:214 (promptRule)

- **Find:** `const b = draft === null || typedAt === null ? null : lastBufferMark(out.raw)`
- **Replace:** `const b = typedAt === null ? null : lastBufferMark(out.raw)`
- **Argument:** the mutant can only differ when `draft === null`, where `b` and so `buf` may now be non-null. In that case nothing that decides the outcome changes:
  - `n = -1`, but a buffer mark's cursor and length are digit strings and so ≥ 0. So `bufEnds` is false, as it was with buf null.
  - The draft-null branch of `ok` never reads buf.
  - `afterOnly` requires `draft !== null`.
- **Invariants:**
  - switchGate.ts:217: `n = draft === null ? -1 : ...`.
  - switchGate.ts:218: `bufEnds` requires `buf.cursor === n`.
  - shellIntegration.ts:155-156: cursor and length come from `(\d{1,6})`, read with Number, so they are ≥ 0.
  - switchGate.ts:219-220: the draft-null branch reads only `line`.
  - switchGate.ts:223: afterOnly requires `draft !== null`.

## b-4: src/main/switchGate.ts:216 (promptRule, not zsh)

- **Find:** `... : b!.at > m.at) ? b : null`
- **Replace:** `... : b!.at >= m.at - 1) ? b : null`
- **Argument:** the two conditions differ only when `b.at` is `m.at` or `m.at - 1`.
  - `b.at` is the lastIndexOf of BUF_MARK_HEAD, `MARK_OSC + 'b'×n`; `m.at` is the lastIndexOf of PROMPT_MARK_HEAD, `MARK_OSC + 'v'×n`.
  - **Equal:** the character at offset MARK_OSC.length would have to be both 'b' and 'v'.
  - **One apart:** raw[m.at] is ESC, the first character of PROMPT_MARK_HEAD. But it is also raw[b.at + 1], the second character of BUF_MARK_HEAD, which is ']'.
  - Neither can happen.
- **Invariants:**
  - shellIntegration.ts:76: `MARK_OSC = '\x1b]7378;'`.
  - shellIntegration.ts:81: `PROMPT_MARK_HEAD`.
  - shellIntegration.ts:101: `BUF_MARK_HEAD`.
  - shellIntegration.ts:127: `lastPromptMark` sets `at` from lastIndexOf.
  - shellIntegration.ts:152: `lastBufferMark` sets `at` from lastIndexOf.
  - switchGate.ts:202: `m` is `lastPromptMark(out.raw)`.
  - switchGate.ts:214: `b` is `lastBufferMark(out.raw)`, over the same raw.

## p1-12: src/main/switchGate.ts:216 (promptRule, not zsh)

- **Find:** `... : b!.at > m.at) ? b : null`
- **Replace:** `... : b!.at >= m.at) ? b : null`
- **Argument:** the conditions differ only when `b.at === m.at`, which is impossible for the reason given under b-4 (equal case).
- **Invariants:** as for b-4.

## b-12: src/main/switchGate.ts:219 (promptRule)

- **Find:** `(line.after === '' || bufEnds)`
- **Replace:** `(line.after === '' || buf !== null)`
- **Argument:** the mutant differs only when `buf !== null`, `bufEnds` is false and `line.after !== ''`.
  - A non-null buf means a draft: b is null when draft is null (:214).
  - With a draft and bufEnds false, the second conjunct requires `line.soft`.
  - `soft` implies `after === ''`, so the first conjunct already held and the outcome is the same. `afterOnly` is not reached in either case, because ok short-circuits before it, and it does not read the mutated term.
  - Why soft implies after is empty: `soft` needs `afterCursor(wraps || softWraps) === ''` and `after` is `afterCursor(wraps)`.
    - wraps(r) is `wrapped && reached`, and softWraps(r) is `reached`, so wraps implies softWraps.
    - So the rows `after` joins are a leading run of the rows `soft` joins, and its string is a prefix of soft's before trimEnd.
    - A prefix of an all-blank string is all blank, so after trims to ''.
- **Invariants:**
  - switchGate.ts:214: b is null when draft is null, and :216 makes buf null when b is null.
  - switchGate.ts:220: with a draft and bufEnds false, `line.soft` is required.
  - src/shared/terminalScreen.ts:254: `soft = joined && afterCursor(wraps || softWraps) === ''`.
  - terminalScreen.ts:255: `after = afterCursor(wraps)`.
  - terminalScreen.ts:269-274: afterCursor joins rows below while `joins(r)`, then trimEnd.
  - terminalScreen.ts:280-283: wraps.
  - terminalScreen.ts:287-289: softWraps.
- **Extension pin:** tests/electron/terminalScreen.test.ts:387 (the same seeded test) asserts `line.soft ⇒ line.after === ''` on every screen.
  - It requires more than 50 soft lines, more than 50 lines with text after the cursor, and at least one soft line joined over rows by a soft wrap only.
  - That last case comes from the fragment `'a'×31..40 + '\r' + ESC[K`, zsh's margin redraw.
