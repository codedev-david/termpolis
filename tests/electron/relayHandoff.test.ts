// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fsp, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  PENDING_TTL_MS, RELAY_FIRST_PROMPT, RELAY_NOTE_MAX_CHARS, consumePending, createPending, dropPending, endMarker, injectedText, receiptFrom,
} from '../../src/main/relayHandoff'
import { HOOK_CONTEXT_BUDGET, HOOK_CONTEXT_CAP } from '../../src/shared/relayLaunch'

let dir: string
const T0 = 1_800_000_000_000
const NA = 'a'.repeat(32)
const NB = 'b'.repeat(32)

beforeEach(() => { dir = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'tp-relay-'))), 'pending') })
afterEach(() => { rmSync(join(dir, '..'), { recursive: true, force: true }) })

const files = (): string[] => (existsSync(dir) ? readdirSync(dir).sort() : [])

describe('endMarker', () => {
  it('is a 16-hex sha256 prefix of exactly the note', () => {
    expect(endMarker('abc')).toBe('[termpolis-handoff-end ba7816bf8f01cfea]')
    expect(endMarker('abc ')).not.toBe(endMarker('abc'))
  })
})

describe('the first prompt', () => {
  it('is a fixed literal with no id, no quotes and nothing a shell expands', () => {
    expect(RELAY_FIRST_PROMPT).toBe('Carry on from the handoff note Termpolis loaded at session start, beginning with its next step.')
    expect(RELAY_FIRST_PROMPT).not.toMatch(/["'`$%!\\]|mem-/)
  })
})

describe('createPending', () => {
  it('writes one file named by terminal and nonce, holding the trimmed note, its marker and the old session', async () => {
    const r = await createPending(dir, { terminalId: 'term-1', note: '  next: run the tests \n', oldSessionId: 'old-sid' }, T0, NA)
    expect(r).toEqual({ ok: true, nonce: NA, marker: endMarker('next: run the tests') })
    expect(files()).toEqual([`term-1.${NA}.json`])
    expect(JSON.parse(readFileSync(join(dir, `term-1.${NA}.json`), 'utf8'))).toEqual({
      terminalId: 'term-1', nonce: NA, note: 'next: run the tests', marker: endMarker('next: run the tests'), createdAt: T0, oldSessionId: 'old-sid',
    })
  })

  it('makes a fresh 32-hex nonce by default', async () => {
    const a = await createPending(dir, { terminalId: 't', note: 'n', oldSessionId: null })
    const b = await createPending(dir, { terminalId: 'u', note: 'n', oldSessionId: null })
    expect(a.ok && b.ok).toBe(true)
    if (a.ok && b.ok) {
      expect(a.nonce).toMatch(/^[0-9a-f]{32}$/)
      expect(a.nonce).not.toBe(b.nonce)
    }
  })

  it('replaces an older pending handoff of the same terminal and leaves other terminals alone', async () => {
    await createPending(dir, { terminalId: 't1', note: 'old', oldSessionId: null }, T0, NA)
    await createPending(dir, { terminalId: 't10', note: 'other', oldSessionId: null }, T0, NA)
    await createPending(dir, { terminalId: 't1', note: 'new', oldSessionId: null }, T0, NB)
    expect(files()).toEqual([`t1.${NB}.json`, `t10.${NA}.json`])
  })

  it('never truncates: a note over the limit is refused whole, one at the limit is kept whole', async () => {
    expect(await createPending(dir, { terminalId: 't', note: 'x'.repeat(RELAY_NOTE_MAX_CHARS + 1), oldSessionId: null }, T0, NA)).toEqual({ ok: false, reason: 'too-long' })
    expect(files()).toEqual([])
    const r = await createPending(dir, { terminalId: 't', note: 'x'.repeat(RELAY_NOTE_MAX_CHARS), oldSessionId: null }, T0, NA)
    expect(r.ok).toBe(true)
    expect((await consumePending(dir, 't', NA, T0))?.note).toHaveLength(RELAY_NOTE_MAX_CHARS)
  })

  it('HOOKCAP: counts the note in UTF-8 bytes, so one of fewer characters that is over the limit in bytes is refused whole', async () => {
    // 'é' is 2 bytes: just over the limit in bytes, well under it in characters.
    const wide = 'é'.repeat(RELAY_NOTE_MAX_CHARS / 2) + 'x'
    expect(wide.length).toBeLessThan(RELAY_NOTE_MAX_CHARS)
    expect(await createPending(dir, { terminalId: 't', note: wide, oldSessionId: null }, T0, NA)).toEqual({ ok: false, reason: 'too-long' })
    expect(files()).toEqual([])
    const fits = 'é'.repeat(RELAY_NOTE_MAX_CHARS / 2)
    expect((await createPending(dir, { terminalId: 't', note: fits, oldSessionId: null }, T0, NA)).ok).toBe(true)
    expect((await consumePending(dir, 't', NA, T0))?.note).toBe(fits)
  })

  it('HOOKCAP: the longest note, injected with its first line, marker and nonce, fits the hook budget on its own, which is within 90% of the cap', () => {
    expect(HOOK_CONTEXT_BUDGET).toBeLessThanOrEqual(HOOK_CONTEXT_CAP * 0.9)
    for (const ch of ['x', 'é', '€', '😀']) {
      // The longest note of that character the limit lets through.
      const note = ch.repeat(Math.floor(RELAY_NOTE_MAX_CHARS / Buffer.byteLength(ch, 'utf8')))
      const text = injectedText({ note, marker: endMarker(note), nonce: NA })
      expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(HOOK_CONTEXT_BUDGET)
      // The cap counts UTF-16 code units, never more than the bytes.
      expect(text.length).toBeLessThanOrEqual(Buffer.byteLength(text, 'utf8'))
    }
  })

  it('refuses an empty note and a terminal id that is not a plain name', async () => {
    expect(await createPending(dir, { terminalId: 't', note: ' \n ', oldSessionId: null }, T0, NA)).toEqual({ ok: false, reason: 'empty' })
    for (const bad of ['', '../x', 'a/b', 'a.b', 'a b', 'x'.repeat(129)]) {
      expect(await createPending(dir, { terminalId: bad, note: 'n', oldSessionId: null }, T0, NA)).toEqual({ ok: false, reason: 'bad-terminal' })
    }
    expect((await createPending(dir, { terminalId: 'x'.repeat(128), note: 'n', oldSessionId: null }, T0, NA)).ok).toBe(true)
  })

  it('says unwritable when the folder cannot be made', async () => {
    const blocker = join(dir, '..', 'blocker')
    writeFileSync(blocker, '')
    expect(await createPending(join(blocker, 'pending'), { terminalId: 't', note: 'n', oldSessionId: null }, T0, NA)).toEqual({ ok: false, reason: 'unwritable' })
  })
})

describe('consumePending', () => {
  beforeEach(async () => { await createPending(dir, { terminalId: 'term-1', note: 'the note', oldSessionId: 'old' }, T0, NA) })

  it('hands the note to the session with its terminal and nonce, once, and leaves no file behind', async () => {
    const p = await consumePending(dir, 'term-1', NA, T0 + 1000)
    expect(p).toEqual({ terminalId: 'term-1', nonce: NA, note: 'the note', marker: endMarker('the note'), createdAt: T0, oldSessionId: 'old' })
    expect(await consumePending(dir, 'term-1', NA, T0 + 2000)).toBeNull()
    expect(files()).toEqual([])
  })

  it('gives a later Claude started by hand with the stale nonce still set (PowerShell, cmd) nothing', async () => {
    expect(await consumePending(dir, 'term-1', NA, T0)).not.toBeNull()
    // the variable outlived the session; a newer relay has since made its own pending note
    await createPending(dir, { terminalId: 'term-1', note: 'newer', oldSessionId: null }, T0 + 60_000, NB)
    expect(await consumePending(dir, 'term-1', NA, T0 + 61_000)).toBeNull()
    expect(files()).toEqual([`term-1.${NB}.json`])
  })

  it('PowerShell with the clear skipped (Ctrl+C at the prompt): a claude started by hand gets nothing and the store is unchanged', async () => {
    // The relay line set $env:TERMPOLIS_RELAY_NONCE; the session claimed its note; Ctrl+C stopped the line before its
    // Remove-Item, so the variable is still set when the user types `claude` by hand and the hook forwards it again.
    const snapshot = (): Array<[string, string]> => files().map((f) => [f, readFileSync(join(dir, f), 'utf8')])
    expect(await consumePending(dir, 'term-1', NA, T0 + 1_000)).not.toBeNull()
    // 1. nothing pending in the store
    expect(snapshot()).toEqual([])
    expect(await consumePending(dir, 'term-1', NA, T0 + 30_000)).toBeNull()
    expect(snapshot()).toEqual([])
    // 2. a newer relay is pending for the same terminal: the stale nonce neither takes nor touches it
    await createPending(dir, { terminalId: 'term-1', note: 'newer', oldSessionId: null }, T0 + 40_000, NB)
    await createPending(dir, { terminalId: 'term-2', note: 'other pane', oldSessionId: null }, T0 + 40_000, NA)
    const before = snapshot()
    expect(before.map(([f]) => f)).toEqual([`term-1.${NB}.json`, `term-2.${NA}.json`].sort())
    expect(await consumePending(dir, 'term-1', NA, T0 + 41_000)).toBeNull()
    expect(snapshot()).toEqual(before)
    // and the newer relay's own session still gets its note
    expect((await consumePending(dir, 'term-1', NB, T0 + 42_000))?.note).toBe('newer')
  })

  it('gives a stale nonce nothing once a newer relay replaced its unclaimed note', async () => {
    await createPending(dir, { terminalId: 'term-1', note: 'newer', oldSessionId: null }, T0, NB)
    expect(await consumePending(dir, 'term-1', NA, T0)).toBeNull()
    expect((await consumePending(dir, 'term-1', NB, T0))?.note).toBe('newer')
  })

  it('drops a note not claimed within the expiry, and keeps one claimed at the edge', async () => {
    expect(await consumePending(dir, 'term-1', NA, T0 + PENDING_TTL_MS + 1)).toBeNull()
    expect(files()).toEqual([])
    await createPending(dir, { terminalId: 'term-1', note: 'n', oldSessionId: null }, T0, NA)
    expect(await consumePending(dir, 'term-1', NA, T0 + PENDING_TTL_MS)).not.toBeNull()
  })

  it('RELAYDIALOG: a note kept alive lives PENDING_TTL_MS from the keep; without it, its plain life from creation', async () => {
    const kept = T0 + PENDING_TTL_MS - 1_000
    expect((await consumePending(dir, 'term-1', NA, kept + PENDING_TTL_MS, kept))?.note).toBe('the note')
    await createPending(dir, { terminalId: 'term-1', note: 'n', oldSessionId: null }, T0, NA)
    expect(await consumePending(dir, 'term-1', NA, kept + PENDING_TTL_MS + 1, kept)).toBeNull()
    // A restart loses the keep: a claim 1 s past the plain life, which the keep would allow, is then refused.
    await createPending(dir, { terminalId: 'term-1', note: 'n', oldSessionId: null }, T0, NA)
    expect(await consumePending(dir, 'term-1', NA, T0 + PENDING_TTL_MS + 1_000, kept)).not.toBeNull()
    await createPending(dir, { terminalId: 'term-1', note: 'n', oldSessionId: null }, T0, NA)
    expect(await consumePending(dir, 'term-1', NA, T0 + PENDING_TTL_MS + 1_000)).toBeNull()
    // A keep dated before the note never shortens its life, and a note dated in the future stays refused.
    await createPending(dir, { terminalId: 'term-1', note: 'n', oldSessionId: null }, T0, NA)
    expect(await consumePending(dir, 'term-1', NA, T0 + PENDING_TTL_MS, T0 - 60_000)).not.toBeNull()
    await createPending(dir, { terminalId: 'term-1', note: 'n', oldSessionId: null }, T0, NA)
    expect(await consumePending(dir, 'term-1', NA, T0 - 1, T0 + 5_000)).toBeNull()
  })

  it('refuses a note dated in the future', async () => {
    expect(await consumePending(dir, 'term-1', NA, T0 - 1)).toBeNull()
  })

  it('gives nothing to a session with no nonce, another nonce, another terminal or malformed values', async () => {
    for (const [t, n] of [['term-1', undefined], ['term-1', ''], ['term-1', NB], ['term-2', NA], ['term-1', NA.toUpperCase()], ['term-1', `${NA}0`], [undefined, NA], ['../term-1', NA], [7, NA], ['term-1', 7]] as const) {
      expect(await consumePending(dir, t, n, T0)).toBeNull()
    }
    expect(files()).toEqual([`term-1.${NA}.json`])
  })

  it('still hands the note over when it cannot be removed afterwards, and keeps its claim so no one else gets it', async () => {
    const rm = vi.spyOn(fsp, 'rm').mockRejectedValue(new Error('EBUSY'))
    try {
      const p = await consumePending(dir, 'term-1', NA, T0 + 1000)
      expect(p?.note).toBe('the note')
      // the note first; it would not go, so the claim is not removed
      expect(rm).toHaveBeenCalledTimes(1)
      expect(String(rm.mock.calls[0][0])).toBe(join(dir, `term-1.${NA}.json`))
    } finally { rm.mockRestore() }
    // the note and its claim are left: the next session with that nonce gets nothing, and a drop clears both
    expect(files()).toEqual([`term-1.${NA}.json`, `term-1.${NA}.json.claim`])
    expect(await consumePending(dir, 'term-1', NA, T0 + 2000)).toBeNull()
    await dropPending(dir, 'term-1')
    expect(files()).toEqual([])
  })

  it('a claim whose handle fails to close still holds: the note is handed over once and nothing is left (OF-2)', async () => {
    const closeFails = {
      open: async (file: string, flags: 'wx') => {
        const h = await fsp.open(file, flags)
        await h.close()
        return { close: (): Promise<void> => Promise.reject(new Error('EIO')) }
      },
      readFile: (file: string): Promise<string> => fsp.readFile(file, 'utf8'),
      rm: (file: string): Promise<void> => fsp.rm(file, { force: true }),
    }
    expect((await consumePending(dir, 'term-1', NA, T0, undefined, closeFails))?.note).toBe('the note')
    expect(files()).toEqual([])
    expect(await consumePending(dir, 'term-1', NA, T0, undefined, closeFails)).toBeNull()
  })

  it('lets exactly one of two racing sessions claim it', async () => {
    const got = await Promise.all([consumePending(dir, 'term-1', NA, T0), consumePending(dir, 'term-1', NA, T0), consumePending(dir, 'term-1', NA, T0)])
    expect(got.filter(Boolean)).toHaveLength(1)
  })

  // OF-2: on Windows a rename opens the file by its name and then renames it through that handle, so two claims can
  // both open it before either renames, and both renames succeed (1 in 13 Windows runs of the test above). This
  // filesystem picks no winner on any OS: every rename succeeds and leaves its own copy of the note, and the
  // original goes only once all of them are inside. Every other operation is the real one, and all the claims must
  // be inside their claim together (the barrier), so the claim that holds here is one the filesystem makes atomic.
  function noWinnerFs(claims: number) {
    let arrived = 0
    let release!: () => void
    const together = new Promise<void>((r) => { release = r })
    const timer = setTimeout(() => release(), 2_000)
    const gate = async (): Promise<void> => {
      arrived++
      if (arrived === claims) release()
      await together
    }
    const reads: string[] = []
    const removes: string[] = []
    const fs = {
      rename: async (from: string, to: string): Promise<void> => {
        await fsp.copyFile(from, to)
        await gate()
        await fsp.rm(from, { force: true })
      },
      open: async (file: string, flags: 'wx') => {
        await gate()
        return fsp.open(file, flags)
      },
      readFile: async (file: string): Promise<string> => {
        reads.push(file)
        return fsp.readFile(file, 'utf8')
      },
      rm: async (file: string): Promise<void> => {
        removes.push(file)
        await fsp.rm(file, { force: true })
      },
    }
    return { fs, arrived: () => arrived, reads, removes, done: () => clearTimeout(timer) }
  }

  it('gives the note to exactly one of three claims even where a rename picks no winner (OF-2)', async () => {
    const race = noWinnerFs(3)
    const got = await Promise.all([1, 2, 3].map(() => consumePending(dir, 'term-1', NA, T0, undefined, race.fs)))
    race.done()
    expect(race.arrived()).toBe(3)
    expect(got.filter(Boolean)).toHaveLength(1)
    expect(got.find(Boolean)?.note).toBe('the note')
    expect(race.reads.length).toBeGreaterThan(0)
    expect(race.removes.length).toBeGreaterThan(0)
    expect(files()).toEqual([])
  })

  it('a claim left by a session that died blocks a second claim of that note, and dropping the terminal clears it (OF-2)', async () => {
    writeFileSync(join(dir, `term-1.${NA}.json.claim`), '')
    expect(await consumePending(dir, 'term-1', NA, T0)).toBeNull()
    expect(files()).toEqual([`term-1.${NA}.json`, `term-1.${NA}.json.claim`])
    await dropPending(dir, 'term-1')
    expect(files()).toEqual([])
  })

  it('a claim made after the winner cleaned up gets the claim, finds no note, and removes its claim (OF-2)', async () => {
    expect((await consumePending(dir, 'term-1', NA, T0))?.note).toBe('the note')
    const opened: string[] = []
    const misses: string[] = []
    const lateFs = {
      open: async (file: string, flags: 'wx') => {
        const h = await fsp.open(file, flags)
        opened.push(file)
        return h
      },
      readFile: async (file: string): Promise<string> => {
        try { return await fsp.readFile(file, 'utf8') } catch (e) {
          misses.push(String((e as NodeJS.ErrnoException).code))
          throw e
        }
      },
      rm: (file: string): Promise<void> => fsp.rm(file, { force: true }),
    }
    expect(await consumePending(dir, 'term-1', NA, T0, undefined, lateFs)).toBeNull()
    expect(opened).toEqual([join(dir, `term-1.${NA}.json.claim`)])
    expect(misses).toEqual(['ENOENT'])
    expect(files()).toEqual([])
  })

  it('real files: 20 rounds of 8 claims at once give exactly one note a round and leave nothing (guard, OF-2)', async () => {
    for (let round = 0; round < 20; round++) {
      const nonce = round.toString(16).padStart(32, '0')
      await createPending(dir, { terminalId: 'term-9', note: `note ${round}`, oldSessionId: null }, T0, nonce)
      const got = await Promise.all(Array.from({ length: 8 }, () => consumePending(dir, 'term-9', nonce, T0)))
      expect(got.filter(Boolean).map((p) => p!.note)).toEqual([`note ${round}`])
      expect(files().filter((n) => n.startsWith('term-9.'))).toEqual([])
    }
  })

  it('refuses a file whose note no longer matches its marker, whose ids differ from its name, or that is not JSON', async () => {
    const f = join(dir, `term-1.${NA}.json`)
    const good = JSON.parse(readFileSync(f, 'utf8'))
    for (const bad of [{ ...good, note: 'the note, cut' }, { ...good, terminalId: 'term-2' }, { ...good, nonce: NB }, { ...good, note: 5 }]) {
      writeFileSync(f, JSON.stringify(bad))
      expect(await consumePending(dir, 'term-1', NA, T0)).toBeNull()
      expect(files()).toEqual([])
    }
    writeFileSync(f, '{not json')
    expect(await consumePending(dir, 'term-1', NA, T0)).toBeNull()
    expect(files()).toEqual([])
  })
})

describe('dropPending', () => {
  it('removes only that terminal\'s pending notes and tolerates a missing folder', async () => {
    await dropPending(join(dir, 'missing'), 't1')
    await createPending(dir, { terminalId: 't1', note: 'a', oldSessionId: null }, T0, NA)
    await createPending(dir, { terminalId: 't2', note: 'b', oldSessionId: null }, T0, NA)
    writeFileSync(join(dir, 't1.notes.txt'), '')
    await dropPending(dir, 't1')
    expect(files()).toEqual(['t1.notes.txt', `t2.${NA}.json`])
  })

  it('a note that cannot be removed is left as it is, and the drop still finishes', async () => {
    await createPending(dir, { terminalId: 't1', note: 'a', oldSessionId: null }, T0, NA)
    const rm = vi.spyOn(fsp, 'rm').mockRejectedValue(new Error('EPERM'))
    try {
      await expect(dropPending(dir, 't1')).resolves.toBeUndefined()
      expect(rm).toHaveBeenCalledTimes(1)
    } finally { rm.mockRestore() }
    expect(files()).toEqual([`t1.${NA}.json`])
  })
})

describe('injectedText', () => {
  it('carries the whole note, then its marker and the nonce on the last line', () => {
    const text = injectedText({ note: 'line 1\nline 2', marker: endMarker('line 1\nline 2'), nonce: NA })
    expect(text).toBe(`Handoff from the previous session in this terminal (Termpolis fresh session). Continue the work it describes.\n\nline 1\nline 2\n\n${endMarker('line 1\nline 2')} relay ${NA}`)
  })
})

describe('receiptFrom', () => {
  const marker = endMarker('the note')
  const ctx = (content: unknown, hookEvent = 'SessionStart'): string => JSON.stringify({ type: 'attachment', sessionId: 'new-sid', attachment: { type: 'hook_additional_context', hookEvent, content } })
  const assistant = (extra: Record<string, unknown> = {}): string => JSON.stringify({ type: 'assistant', sessionId: 'new-sid', message: { model: 'claude-opus-5-5' }, ...extra })
  const injected = injectedText({ note: 'the note', marker, nonce: NA })

  it('needs the marker and the nonce in SessionStart context, then a real first assistant turn', () => {
    expect(receiptFrom([ctx([injected]), assistant()].join('\n'), NA, marker)).toEqual({ delivered: true, turnBegun: true, sessionId: 'new-sid' })
    expect(receiptFrom(ctx(injected), NA, marker)).toEqual({ delivered: true, turnBegun: false, sessionId: 'new-sid' })
  })

  it('reads context given as a string, a list of strings or a list of text parts', () => {
    expect(receiptFrom(ctx([{ type: 'text', text: injected }]), NA, marker).delivered).toBe(true)
    expect(receiptFrom(ctx(['other', injected]), NA, marker).delivered).toBe(true)
    expect(receiptFrom(ctx([{ type: 'text', text: 5 }, null, 3]), NA, marker).delivered).toBe(false)
    expect(receiptFrom(ctx({ text: injected }), NA, marker).delivered).toBe(false)
  })

  it('counts a cut-off note (no marker), another nonce or another hook event as a miss', () => {
    expect(receiptFrom(ctx(injected.slice(0, injected.indexOf('[termpolis-handoff-end'))), NA, marker).delivered).toBe(false)
    expect(receiptFrom(ctx(injected), NB, marker).delivered).toBe(false)
    expect(receiptFrom(ctx(injected), NA, endMarker('other')).delivered).toBe(false)
    expect(receiptFrom(ctx(injected, 'UserPromptSubmit'), NA, marker).delivered).toBe(false)
    expect(receiptFrom(JSON.stringify({ type: 'user', attachment: { type: 'hook_additional_context', hookEvent: 'SessionStart', content: injected } }), NA, marker).delivered).toBe(false)
    expect(receiptFrom(JSON.stringify({ type: 'attachment', attachment: { type: 'hook_success', hookEvent: 'SessionStart', content: injected } }), NA, marker).delivered).toBe(false)
  })

  it('does not count an assistant turn before the delivery, a sidechain or a synthetic message as the first turn', () => {
    expect(receiptFrom([assistant(), ctx(injected)].join('\n'), NA, marker).turnBegun).toBe(false)
    expect(receiptFrom([ctx(injected), assistant({ isSidechain: true })].join('\n'), NA, marker).turnBegun).toBe(false)
    expect(receiptFrom([ctx(injected), JSON.stringify({ type: 'assistant', message: { model: '<synthetic>' } })].join('\n'), NA, marker).turnBegun).toBe(false)
    expect(receiptFrom([ctx(injected), JSON.stringify({ type: 'user' })].join('\n'), NA, marker).turnBegun).toBe(false)
  })

  it('skips blank and broken lines and takes the first session id', () => {
    const r = receiptFrom(['', '{broken', JSON.stringify({ type: 'system', sessionId: 5 }), JSON.stringify({ type: 'system', sessionId: 'first' }), ctx(injected), assistant()].join('\n'), NA, marker)
    expect(r).toEqual({ delivered: true, turnBegun: true, sessionId: 'first' })
    expect(receiptFrom('', NA, marker)).toEqual({ delivered: false, turnBegun: false, sessionId: null })
  })
})
