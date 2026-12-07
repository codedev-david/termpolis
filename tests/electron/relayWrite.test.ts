// @vitest-environment node
// 1.64.1: the handoff note is written in the background, by a hidden fork of the session (claude -p --resume <id>
// --fork-session --no-session-persistence), never typed into the pane: the user never sees the prompt or the id.
import { describe, it, expect, vi } from 'vitest'
import {
  forkArgs, noteFromForkOutput, trimToBytes, writeHandoff, HANDOFF_NOTE_PROMPT, HANDOFF_SHORTEN_PROMPT, FORK_TRIES, FORK_SETTINGS, safeModel, forkEnv, forkSessionId, forkTranscriptPath, forkDriftWarning,
} from '../../src/main/relayWrite'
import { RELAY_NOTE_MAX_CHARS } from '../../src/shared/relayLaunch'
import { PROMPT_TOKEN } from '../../src/main/secondOpinion'

const SID = '0b0e0f2a-1c2d-4e5f-8a9b-0c1d2e3f4a5b'
const json = (o: unknown): string => JSON.stringify(o)

describe('forkArgs', () => {
  it('forks the session read-only, saves nothing, runs no hooks, no tools, no MCP, and asks for JSON', () => {
    const a = forkArgs(SID, 'claude-opus-5-5', '/u/relay/fork-settings.json')
    expect(a).toEqual([
      '--resume', SID, '--fork-session', '--no-session-persistence',
      '--permission-mode', 'plan', '--tools', '', '--strict-mcp-config',
      '--settings', '/u/relay/fork-settings.json', '--output-format', 'json',
      '--model', 'claude-opus-5-5', '-p', PROMPT_TOKEN,
    ])
    expect(a.indexOf('--tools') + 2).toBe(a.indexOf('--strict-mcp-config'))
    expect(a[a.length - 1]).toBe(PROMPT_TOKEN)
  })

  it('leaves the model out when none (or an odd one) was read', () => {
    for (const m of [null, '', '<synthetic>', 'x y', '--dangerously-skip-permissions', 'a'.repeat(200)]) {
      expect(forkArgs(SID, m, '/s.json')).not.toContain('--model')
    }
  })

  it('safeModel keeps a plain model id only', () => {
    expect(safeModel('claude-opus-5-5')).toBe('claude-opus-5-5')
    expect(safeModel('claude-sonnet-5-5[1m]')).toBe('claude-sonnet-5-5[1m]')
    expect(safeModel('opus')).toBe('opus')
    expect(safeModel('-x')).toBeNull()
    expect(safeModel(undefined)).toBeNull()
  })

  it('the settings file turns every hook off', () => {
    expect(JSON.parse(FORK_SETTINGS)).toEqual({ disableAllHooks: true })
  })
})

describe('noteFromForkOutput', () => {
  it('takes .result from the JSON Claude prints', () => {
    expect(noteFromForkOutput(json({ type: 'result', is_error: false, result: '  Goal: x\nNext: y  ' }))).toBe('Goal: x\nNext: y')
  })

  it('finds the JSON after other output, and takes the last object', () => {
    expect(noteFromForkOutput(`warning: something\n${json({ type: 'result', result: 'A' })}\n`)).toBe('A')
  })

  it('an error, an empty result, no JSON or a non-string result is no note', () => {
    for (const out of [json({ is_error: true, result: 'API Error: 500' }), json({ result: '   ' }), 'plain text', '', json({ result: 5 }), json([1]), '{broken', json({ subtype: 'error_max_turns' })]) {
      expect(noteFromForkOutput(out)).toBeNull()
    }
  })

  it('strips terminal escapes and control characters from the note', () => {
    expect(noteFromForkOutput(json({ result: 'a\u001b[31mb\u0007c' }))).toBe('abc')
  })
})

describe('trimToBytes', () => {
  it('leaves a note within the limit alone', () => {
    expect(trimToBytes('héllo', 100)).toBe('héllo')
  })

  it('cuts at a whole character under the byte limit and says it was cut', () => {
    const t = trimToBytes('é'.repeat(5000), 1000)
    expect(Buffer.byteLength(t, 'utf8')).toBeLessThanOrEqual(1000)
    expect(t.endsWith('[Termpolis cut this note at the size limit.]')).toBe(true)
    expect(t).not.toContain('�')
  })

  it('never splits a surrogate pair', () => {
    const t = trimToBytes('😀'.repeat(1000), 500)
    expect(Buffer.byteLength(t, 'utf8')).toBeLessThanOrEqual(500)
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(t)).toBe(false)
  })
})

describe('writeHandoff', () => {
  const ok = (note: string): string => json({ type: 'result', result: note })

  it('one fork, one note', async () => {
    const run = vi.fn(async () => ok('Goal: ship 1.64.1'))
    expect(await writeHandoff(run)).toEqual({ ok: true, note: 'Goal: ship 1.64.1', forks: 1, shortened: false, trimmed: false })
    expect(run).toHaveBeenCalledWith(HANDOFF_NOTE_PROMPT)
  })

  it(`retries a failed or empty fork, up to FORK_TRIES (${FORK_TRIES}) runs`, async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error('timed out')).mockResolvedValueOnce(ok('N'))
    expect(await writeHandoff(run)).toMatchObject({ ok: true, note: 'N', forks: 2 })
    const empty = vi.fn().mockResolvedValueOnce(json({ result: '' })).mockResolvedValueOnce(ok('N'))
    expect(await writeHandoff(empty)).toMatchObject({ ok: true, forks: 2 })
  })

  it('fails with the last error once every try failed', async () => {
    const run = vi.fn(async () => { throw new Error('claude not found') })
    expect(await writeHandoff(run)).toEqual({ ok: false, reason: 'fork-failed', detail: 'claude not found' })
    expect(run).toHaveBeenCalledTimes(FORK_TRIES)
    const none = vi.fn(async () => json({ is_error: true, result: 'x' }))
    expect(await writeHandoff(none)).toEqual({ ok: false, reason: 'fork-failed', detail: 'no note in the output' })
  })

  it('a note over the limit is asked for once more, shorter', async () => {
    const big = 'x'.repeat(RELAY_NOTE_MAX_CHARS + 1)
    const run = vi.fn().mockResolvedValueOnce(ok(big)).mockResolvedValueOnce(ok('short'))
    expect(await writeHandoff(run)).toEqual({ ok: true, note: 'short', forks: 2, shortened: true, trimmed: false })
    expect(run).toHaveBeenNthCalledWith(2, HANDOFF_SHORTEN_PROMPT)
  })

  it('still over (or the shorter fork failed): the first note is cut to the limit rather than no relay at all', async () => {
    const big = 'x'.repeat(RELAY_NOTE_MAX_CHARS * 2)
    for (const second of [ok(big + big), new Error('boom'), json({ result: '' })]) {
      const run = vi.fn().mockResolvedValueOnce(ok(big))
      if (second instanceof Error) run.mockRejectedValueOnce(second); else run.mockResolvedValueOnce(second)
      const r = await writeHandoff(run)
      expect(r).toMatchObject({ ok: true, trimmed: true })
      if (r.ok) expect(Buffer.byteLength(r.note, 'utf8')).toBeLessThanOrEqual(RELAY_NOTE_MAX_CHARS)
    }
  })

  it('the prompts never ask for a tool and ask for the note only', () => {
    for (const p of [HANDOFF_NOTE_PROMPT, HANDOFF_SHORTEN_PROMPT]) {
      expect(p).not.toMatch(/memory_write/)
      expect(p).toMatch(/note only/i)
      expect(p.startsWith('-')).toBe(false)
    }
  })
})

describe('forkEnv', () => {
  it('the default profile removes CLAUDE_CONFIG_DIR (any case on Windows); another profile sets it', () => {
    expect(forkEnv('C:\\Users\\d\\.claude\\projects\\C--r\\s.jsonl', 'C:\\Users\\D', true).CLAUDE_CONFIG_DIR).toBeUndefined()
    expect('CLAUDE_CONFIG_DIR' in forkEnv('C:\\Users\\d\\.claude\\projects\\C--r\\s.jsonl', 'C:\\Users\\d', true)).toBe(true)
    expect(forkEnv('C:\\Users\\d\\.claude-work\\projects\\C--r\\s.jsonl', 'C:\\Users\\d', true).CLAUDE_CONFIG_DIR).toBe('C:\\Users\\d\\.claude-work')
    expect(forkEnv('/home/d/.claude/projects/-r/s.jsonl', '/home/d', false).CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(forkEnv('/home/d/.claude-codedev/projects/-r/s.jsonl', '/home/d', false).CLAUDE_CONFIG_DIR).toBe('/home/d/.claude-codedev')
    // POSIX paths are case-sensitive.
    expect(forkEnv('/home/d/.Claude/projects/-r/s.jsonl', '/home/d', false).CLAUDE_CONFIG_DIR).toBe('/home/d/.Claude')
  })

  it('removes the pane variables, so the fork is never taken for the pane', () => {
    const e = forkEnv('/h/.claude/projects/p/s.jsonl', '/h', false)
    for (const k of ['TERMPOLIS_TERMINAL_ID', 'TERMPOLIS_RELAY_NONCE', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']) {
      expect(k in e).toBe(true)
      expect(e[k]).toBeUndefined()
    }
  })
})

describe('forkSessionId / forkTranscriptPath (1.64.2 drift check)', () => {
  it('reads the session id from the JSON Claude prints, the last object winning', () => {
    expect(forkSessionId(`noise\n${JSON.stringify({ type: 'result', session_id: 'abc-123' })}\n`)).toBe('abc-123')
    expect(forkSessionId(`${JSON.stringify({ session_id: 'a' })}\n${JSON.stringify({ session_id: 'b' })}`)).toBe('b')
  })
  it('no id, a non-string, an odd id or no JSON is null', () => {
    for (const out of ['', 'plain', '{broken', JSON.stringify({ result: 'x' }), JSON.stringify({ session_id: 5 }), JSON.stringify({ session_id: '../x' }), JSON.stringify({ session_id: 'a b' })]) {
      expect(forkSessionId(out)).toBeNull()
    }
  })
  it("names the fork's transcript beside the pane's", () => {
    expect(forkTranscriptPath(String.raw`C:\Users\d\.claude\projects\C--r\s.jsonl`, 'f1', true)).toBe(String.raw`C:\Users\d\.claude\projects\C--r\f1.jsonl`)
    expect(forkTranscriptPath('/h/.claude/projects/-r/s.jsonl', 'f1', false)).toBe('/h/.claude/projects/-r/f1.jsonl')
  })
})

describe('forkDriftWarning (1.64.2)', () => {
  const out = (id: unknown): string => JSON.stringify({ type: 'result', session_id: id })
  const tr = '/h/.claude/projects/-r/pane.jsonl'
  it('warns only when the fork left its own transcript', async () => {
    const seen: string[] = []
    const yes = async (f: string): Promise<boolean> => { seen.push(f); return true }
    expect(await forkDriftWarning(out('fork1'), 'pane', tr, yes)).toMatch(/drift: the handoff fork saved a transcript \(fork1\)/)
    expect(seen[0]).toMatch(/fork1\.jsonl$/)
    expect(await forkDriftWarning(out('fork1'), 'pane', tr, async () => false)).toBeNull()
    expect(await forkDriftWarning(out('fork1'), 'pane', tr, async () => { throw new Error('io') })).toBeNull()
  })
  it('no id, or the pane\'s own id, is never a drift (and nothing is looked up)', async () => {
    let looked = 0
    const yes = async (): Promise<boolean> => { looked += 1; return true }
    expect(await forkDriftWarning('', 'pane', tr, yes)).toBeNull()
    expect(await forkDriftWarning(out('pane'), 'pane', tr, yes)).toBeNull()
    expect(looked).toBe(0)
  })
})
