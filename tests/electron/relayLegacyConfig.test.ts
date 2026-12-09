// @vitest-environment node
// AUTORELAY (1.63.6, T4 run 6): the automatic fresh session on a profile connected the legacy way. A ledger carried
// over from before v1.55 says legacy: true with promptHook unset, so Termpolis installs only the SessionStart memory
// hook: no UserPromptSubmit, PreCompact or PostCompact. That is David's own profile, and there 1.63.6 never started.
//
// Every piece here is the real one except Claude Code itself: Agent Integration writes the profile from that ledger;
// the hook events this test delivers are only the ones that profile registers; each is the real hook script run as
// Claude Code runs it (node <hook>, the hook JSON on stdin, TERMPOLIS_TERMINAL_ID in its env) with only its HTTP call
// captured; what it sent goes through the real memory_primer tool into the real relay main, which reads the real
// transcript file this test writes the way Claude Code does. Nothing calls noteTranscript directly.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { executeTool } from '../../src/main/mcpServer'
import { resetPrimerGuard } from '../../src/main/primerSessionGuard'
import { createRelayMain } from '../../src/main/relayMain'
import { bootAgentIntegration } from '../../src/main/agentIntegrationManager'
import { ALL_MIGRATIONS, createSandbox, readJson, writeLedger, type Sandbox } from './_agentIntegrationManagerFixture'

vi.mock('electron', () => ({ app: { getPath: () => '/fake' } }))

const HOOK_PATH = join(process.cwd(), 'src', 'mcp-adapter', 'memory-primer-hook.cjs')
const ID = 'mem-1764790000000-3-abcdef'

// Replaces http.request in the hook's process: the request is written to TP_HOOK_CAPTURE and answered with a primer.
const PRELOAD = `
const http = require('http')
const fs = require('fs')
const { EventEmitter } = require('events')
http.request = (opts, cb) => {
  const req = new EventEmitter()
  let body = ''
  req.setTimeout = () => req
  req.destroy = () => {}
  req.write = (c) => { body += c }
  req.end = () => {
    fs.writeFileSync(process.env.TP_HOOK_CAPTURE, JSON.stringify(JSON.parse(body)))
    const res = new EventEmitter()
    cb(res)
    process.nextTick(() => {
      res.emit('data', JSON.stringify({ result: { content: [{ type: 'text', text: JSON.stringify({ project: 'p', primer: 'PRIMER' }) }] } }))
      res.emit('end')
    })
  }
  return req
}
`

let sb: Sandbox
let hookDir: string
let registered: Set<string>

beforeEach(() => {
  resetPrimerGuard()
  sb = createSandbox()
  // David's ledger: connected before v1.55, the session-start hook on, the prompt hook never asked about.
  writeLedger(sb, { consent: 'granted', primerHook: true, legacy: true, migrations: [...ALL_MIGRATIONS] })
  mkdirSync(sb.paths.claudeDir, { recursive: true })
  bootAgentIntegration({ ...sb.rt, hookShell: 'sh' })
  registered = new Set<string>()
  const hooks = (readJson(sb.files.settings).hooks ?? {}) as Record<string, Array<{ hooks?: Array<{ command?: string }> }>>
  for (const [event, groups] of Object.entries(hooks)) {
    for (const g of groups) for (const h of g.hooks ?? []) if (typeof h.command === 'string' && h.command.includes('memory-primer-hook.cjs')) registered.add(event)
  }
  hookDir = join(sb.root, 'hook')
  const dataDir = process.platform === 'darwin' ? join(hookDir, 'Library', 'Application Support', 'termpolis') : join(hookDir, 'termpolis')
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(join(dataDir, 'mcp-token'), 'tok')
  writeFileSync(join(hookDir, 'preload.cjs'), PRELOAD)
})
// The fired-sessions save runs in the background: the folder goes only after it (Windows and macOS answer ENOTEMPTY otherwise).
afterEach(async () => {
  await Promise.all(made.splice(0).map((m) => m.settled()))
  sb.dispose()
})

/** A Claude Code session in pane `pane`, writing `sid`'s transcript, on the profile the legacy ledger wrote. */
function session(m: ReturnType<typeof createRelayMain>, pane: string, sid: string) {
  const transcript = join(sb.root, 'projects', `${sid}.jsonl`)
  mkdirSync(join(sb.root, 'projects'), { recursive: true })
  const memoryPrimer = vi.fn(async () => ({ project: 'p', primer: 'DIGEST' }))
  const relayHandoff = vi.fn(async () => null)
  const handlers = { memoryPrimer, relayHandoff, noteTranscript: (...a: unknown[]) => (m.noteTranscript as (...x: unknown[]) => void)(...a) } as unknown as Parameters<typeof executeTool>[2]
  const delivered: string[] = []
  /** Claude Code runs the hook for an event only when the profile registers it. */
  async function hook(event: string, input: Record<string, unknown> = {}): Promise<void> {
    if (!registered.has(event)) return
    delivered.push(event)
    const capture = join(hookDir, 'capture.json')
    rmSync(capture, { force: true })
    const env: NodeJS.ProcessEnv = { ...process.env, APPDATA: hookDir, XDG_CONFIG_HOME: hookDir, HOME: hookDir, USERPROFILE: hookDir, TP_HOOK_CAPTURE: capture, TERMPOLIS_TERMINAL_ID: pane }
    for (const k of ['TERMPOLIS_LINKED_JOB', 'TERMPOLIS_READ_ONLY_RUN', 'TERMPOLIS_RELAY_NONCE']) delete env[k]
    const r = spawnSync(process.execPath, ['--require', join(hookDir, 'preload.cjs'), HOOK_PATH], {
      input: JSON.stringify({ hook_event_name: event, session_id: sid, transcript_path: transcript, cwd: sb.root, ...input }), env, encoding: 'utf8', timeout: 10_000,
    })
    expect(r.status).toBe(0)
    if (!existsSync(capture)) return
    const sent = JSON.parse(readFileSync(capture, 'utf8')) as { params: { name: string; arguments: Record<string, unknown> } }
    await executeTool(sent.params.name, sent.params.arguments, handlers)
  }
  const line = (o: Record<string, unknown>, at = Date.now()): void => {
    appendFileSync(transcript, `${JSON.stringify({ sessionId: sid, cwd: sb.root, timestamp: new Date(at).toISOString(), ...o })}\n`)
  }
  const start = async (source: 'startup' | 'resume' | 'clear' | 'compact'): Promise<void> => {
    await hook('SessionStart', { source })
    line({ type: 'attachment', attachment: { type: 'hook_additional_context', hookEvent: 'SessionStart', hookName: `SessionStart:${source}`, content: ['PRIMER'] } })
  }
  /** One typed prompt and the reply that ends the turn, its request carrying `context` tokens. */
  const prompt = async (text: string, context: number): Promise<void> => {
    line({ type: 'user', message: { role: 'user', content: text } })
    await hook('UserPromptSubmit', { prompt: text })
    line({ type: 'assistant', message: { id: `msg_${Math.random().toString(16).slice(2)}`, model: 'claude-opus-5-5', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }], usage: { input_tokens: 1, cache_read_input_tokens: context - 1 - Math.min(20_000, context - 1), cache_creation_input_tokens: Math.min(20_000, context - 1), output_tokens: 40 } } })
  }
  /** `/compact` typed by the user, written the way Claude Code 2.1.336 writes it: no assistant line follows. */
  const compactManual = async (postTokens: number): Promise<void> => {
    await hook('PreCompact', { trigger: 'manual' })
    line({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', isMeta: false, compactMetadata: { trigger: 'manual', preTokens: 131_000, postTokens } })
    line({ type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'This session is being continued from a previous conversation that ran out of context.' } })
    await hook('PostCompact', { trigger: 'manual' })
    await start('compact')
    line({ type: 'user', isMeta: true, message: { role: 'user', content: '<local-command-caveat>Caveat: The messages below were generated by the user while running local commands. DO NOT respond to these messages or otherwise consider them in your response unless the user explicitly asks you to.</local-command-caveat>' } })
    line({ type: 'user', message: { role: 'user', content: '<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>' } })
    line({ type: 'user', message: { role: 'user', content: '<local-command-stdout>Compacted </local-command-stdout>' } })
  }
  return { transcript, start, prompt, compactManual, delivered }
}

const made: Array<ReturnType<typeof createRelayMain>> = []
function mk(send?: (channel: string, payload: unknown) => void) {
  const m = createRelayMain({ dir: join(sb.root, 'pending'), logFile: join(sb.root, 'relay-log.jsonl'), noteById: async () => ({ content: 'Goal: ship.', ts: 2_000 }), ready: async () => ({ ok: true as const }), send })
  made.push(m)
  return m
}

/** The relay log main wrote: one JSON line per step. */
function relayLog(): Array<Record<string, unknown>> {
  const f = join(sb.root, 'relay-log.jsonl')
  return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []
}

describe('a profile connected the legacy way (legacy: true, promptHook unset)', () => {
  it('registers the memory hook for SessionStart only', () => {
    expect(registered.has('SessionStart')).toBe(true)
    for (const event of ['UserPromptSubmit', 'PreCompact', 'PostCompact']) expect(registered.has(event)).toBe(false)
  })

  it('a session typed by hand that ends a turn at 120,000 tokens starts the countdown', async () => {
    const sent: Array<[string, unknown]> = []
    const m = mk((c, p) => { sent.push([c, p]) })
    const s = session(m, 'term-1', 'sid-1')
    await s.start('startup')
    await s.prompt('Refactor the parser module so the tests in the suite pass again cleanly', 120_000)
    expect(s.delivered).toEqual(['SessionStart'])
    const fired = { terminalId: 'term-1', sessionId: 'sid-1', context: 120_000 }
    expect(await m.contextTick()).toEqual([fired])
    expect(sent).toEqual([['relay:context', fired]])
  })

  it('a resumed session is followed too, and one already long starts at its first clean turn end', async () => {
    const m = mk()
    const s = session(m, 'term-1', 'sid-1')
    writeFileSync(s.transcript, '')
    await s.prompt('an earlier turn, before Termpolis was watching', 90_000)
    await s.start('resume')
    expect(await m.contextTick()).toEqual([])
    await s.prompt('and the next step', 121_500)
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-1', context: 121_500 }])
  })

  it('a /clear names the new session the pane now runs', async () => {
    const m = mk()
    const a = session(m, 'term-1', 'sid-a')
    await a.start('startup')
    const b = session(m, 'term-1', 'sid-b')
    await b.start('clear')
    await b.prompt('go', 125_000)
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-b', context: 125_000 }])
  })

  it('the pane is watched once its SessionStart came, and not before', async () => {
    const m = mk()
    expect(await m.ready(undefined, 'term-1')).toEqual({ ok: false, reason: 'not-watching' })
    const s = session(m, 'term-1', 'sid-1')
    await s.start('startup')
    expect(await m.ready(undefined, 'term-1')).toEqual({ ok: true })
    // With no pane named, readiness is still the profile's alone.
    expect(await m.ready(undefined)).toEqual({ ok: true })
  })

  it('a /compact typed by hand starts the relay, also on a session that already started one, and is a clean point', async () => {
    const sent: Array<[string, unknown]> = []
    const m = mk((c, p) => { sent.push([c, p]) })
    const s = session(m, 'term-1', 'sid-1')
    await s.start('startup')
    await s.prompt('go', 131_000)
    expect(await m.contextTick()).toHaveLength(1)
    await s.compactManual(8_800)
    expect(s.delivered).toEqual(['SessionStart', 'SessionStart'])
    const compacted = { terminalId: 'term-1', sessionId: 'sid-1', context: 8_800, compacted: true }
    expect(await m.contextTick()).toEqual([compacted])
    expect(sent.map((x) => x[1])).toEqual([{ terminalId: 'term-1', sessionId: 'sid-1', context: 131_000 }, compacted])
    expect(await m.busy('term-1')).toMatchObject({ known: true, sessionId: 'sid-1', turnEnded: true, busy: false, queued: 0, live: [] })
    // Once only.
    expect(await m.contextTick()).toEqual([])
  })

  it('Go back resumes the old session: its old compactions start nothing, a new /compact does', async () => {
    const m = mk()
    const old = session(m, 'term-1', 'sid-old')
    await old.start('startup')
    await old.compactManual(7_000)
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-old', context: 7_000, compacted: true }])
    await old.prompt('more work', 131_000)
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-old', context: 131_000 }])
    // The relay: the pane now runs the fresh session, named by its own SessionStart.
    const prep = await m.prepare('term-1', ID, 'sid-old', 1_000) as { ok: true; nonce: string }
    expect(prep.ok).toBe(true)
    const neu = session(m, 'term-1', 'sid-new')
    writeFileSync(neu.transcript, '')
    expect(await m.claim('term-1', prep.nonce, 'sid-new', neu.transcript)).not.toBeNull()
    await neu.prompt('Carry on', 9_000)
    expect(await m.contextTick()).toEqual([])
    // Go back: claude --resume sid-old. Its transcript holds the first compaction, from before; nothing starts.
    await new Promise((r) => setTimeout(r, 5))
    await old.start('resume')
    expect(await m.contextTick()).toEqual([])
    await old.compactManual(6_500)
    expect(await m.contextTick()).toEqual([{ terminalId: 'term-1', sessionId: 'sid-old', context: 6_500, compacted: true }])
  })

  // GOBACKRACE: Go back says "back" only once main has seen the old session start after the resume line was typed,
  // both times on main's clock. On this profile SessionStart is the only delivery, and it is enough.
  it('GOBACKRACE: Go back on this profile: main sees the old session start again, on its own clock, after the line is typed', async () => {
    const m = mk()
    const old = session(m, 'term-1', 'sid-old')
    await old.start('startup')
    await old.prompt('more work', 50_000)
    const prep = await m.prepare('term-1', ID, 'sid-old', 1_000) as { ok: true; nonce: string }
    expect(prep.ok).toBe(true)
    const neu = session(m, 'term-1', 'sid-new')
    writeFileSync(neu.transcript, '')
    expect(await m.claim('term-1', prep.nonce, 'sid-new', neu.transcript)).not.toBeNull()
    expect((await m.busy('term-1')).notedAt).toEqual(expect.any(Number))
    // Go back quits the fresh session and reads main's clock just before it types the resume line.
    await new Promise((r) => setTimeout(r, 5))
    const typed = await m.busy('term-1')
    expect(typed.notedAt!).toBeLessThan(typed.at)
    await new Promise((r) => setTimeout(r, 5))
    await old.start('resume')
    const back = await m.busy('term-1')
    expect(back).toMatchObject({ known: true, sessionId: 'sid-old' })
    expect(back.notedAt!).toBeGreaterThan(typed.at)
    // A turn after it is no new start (and on this profile no prompt hook runs at all).
    await old.prompt('and on', 51_000)
    expect((await m.busy('term-1')).notedAt).toBe(back.notedAt)
    expect(old.delivered).toEqual(['SessionStart', 'SessionStart'])
  })

  // AFTERLOG (T4 run 9): main hears of the fresh session once, from its SessionStart, before any request; no prompt hook
  // re-notes it here. Its first five still reach the relay log, from the context check, once.
  it('AFTERLOG: the fresh session\'s first five reach the relay log on this profile, where SessionStart is the only delivery', async () => {
    const m = mk()
    const old = session(m, 'term-1', 'sid-old')
    await old.start('startup')
    for (const c of [50_000, 60_000, 70_000, 80_000, 90_000]) await old.prompt('more work', c)
    const prep = await m.prepare('term-1', ID, 'sid-old', 1_000) as { ok: true; nonce: string }
    expect(prep.ok).toBe(true)
    const neu = session(m, 'term-1', 'sid-new')
    writeFileSync(neu.transcript, '')
    expect(await m.claim('term-1', prep.nonce, 'sid-new', neu.transcript)).not.toBeNull()
    await neu.start('startup')
    const after = (): Array<Record<string, unknown>> => relayLog().filter((l) => l.event === 'after')
    for (const [i, c] of [9_000, 10_000, 11_000, 12_000].entries()) {
      await neu.prompt(`step ${i + 1}`, c)
      await m.contextTick()
      await new Promise((r) => setTimeout(r, 20))
      expect(after(), `after step ${i + 1}`).toEqual([])
    }
    await neu.prompt('step 5', 13_000)
    await m.contextTick()
    await new Promise((r) => setTimeout(r, 20))
    expect(after()).toHaveLength(1)
    expect(after()[0]).toMatchObject({ terminalId: 'term-1', sessionId: 'sid-new' })
    expect((after()[0].calls as Array<{ context: number }>).map((c) => c.context)).toEqual([9_000, 10_000, 11_000, 12_000, 13_000])
    await neu.prompt('step 6', 14_000)
    await m.contextTick()
    await new Promise((r) => setTimeout(r, 20))
    expect(after()).toHaveLength(1)
    expect(neu.delivered).toEqual(['SessionStart'])
    expect(old.delivered).toEqual(['SessionStart'])
  })
})
