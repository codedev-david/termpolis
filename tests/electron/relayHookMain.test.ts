// @vitest-environment node
// AUTORELAY (1.63.6): the memory hook's own main(), run as Claude Code runs it (node <hook>, the hook JSON on
// stdin), with only the HTTP call to the app replaced (a --require preload): what the hook asks the app for at
// session start and at the first prompt, and what it hands Claude back. No port is bound and no app is needed.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOOK_PATH = join(process.cwd(), 'src', 'mcp-adapter', 'memory-primer-hook.cjs')
const N = 'c'.repeat(32)
const TRANSCRIPT = '/h/p/sid-1.jsonl'

// Replaces http.request in the hook's process: the request is written to TP_HOOK_CAPTURE and answered with a
// primer of "PRIMER", the shape the app's memory_primer tool returns.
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
    fs.writeFileSync(process.env.TP_HOOK_CAPTURE, JSON.stringify({ host: opts.hostname, port: opts.port, path: opts.path, body: JSON.parse(body) }))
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

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tp-relay-hook-'))
  // The app's data dir as the hook works it out (dataDir.cjs), holding the bearer file it reads.
  const dataDir = process.platform === 'win32' ? join(dir, 'termpolis') : process.platform === 'darwin' ? join(dir, 'Library', 'Application Support', 'termpolis') : join(dir, 'termpolis')
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(join(dataDir, 'mcp-token'), 'tok')
  writeFileSync(join(dir, 'preload.cjs'), PRELOAD)
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

function runHook(input: Record<string, unknown>, extra: Record<string, string>): { stdout: string; status: number | null; sent: { host: string; port: number; path: string; body: { params: { name: string; arguments: Record<string, unknown> } } } | null } {
  const capture = join(dir, 'capture.json')
  const env: NodeJS.ProcessEnv = { ...process.env, APPDATA: dir, XDG_CONFIG_HOME: dir, HOME: dir, USERPROFILE: dir, TP_HOOK_CAPTURE: capture, ...extra }
  for (const k of ['TERMPOLIS_LINKED_JOB', 'TERMPOLIS_READ_ONLY_RUN', 'TERMPOLIS_TERMINAL_ID', 'TERMPOLIS_RELAY_NONCE']) if (!(k in extra)) delete env[k]
  const r = spawnSync(process.execPath, ['--require', join(dir, 'preload.cjs'), HOOK_PATH], { input: JSON.stringify({ cwd: dir, ...input }), env, encoding: 'utf8', timeout: 10_000 })
  return { stdout: r.stdout, status: r.status, sent: existsSync(capture) ? JSON.parse(readFileSync(capture, 'utf8')) : null }
}
const RELAY_ENV = { TERMPOLIS_TERMINAL_ID: 'term-1', TERMPOLIS_RELAY_NONCE: N }

describe('the memory hook main(), run as Claude Code runs it', () => {
  it('a new session started by a relay asks the app with its nonce, pane, session and transcript, and gets the answer as SessionStart context', () => {
    const r = runHook({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'sid-1', transcript_path: TRANSCRIPT }, RELAY_ENV)
    expect(r.status).toBe(0)
    expect(r.sent).toMatchObject({ host: '127.0.0.1', port: 9315, path: '/mcp' })
    expect(r.sent!.body.params).toEqual({
      name: 'memory_primer',
      arguments: { cwd: dir, limit: 12, source: 'session-start', terminalId: 'term-1', relayNonce: N, sessionId: 'sid-1', transcriptPath: TRANSCRIPT },
    })
    expect(r.stdout).toBe(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'PRIMER' } }))
  })

  // T4 run 6: on a profile with only the SessionStart hook (legacy, promptHook unset), SessionStart is the only time
  // main learns which transcript a pane writes. So every SessionStart names it, whatever its source; only a relay's
  // own startup carries the nonce.
  it('a resumed session with the same nonce still set names its pane, session and transcript, with no relay', () => {
    const r = runHook({ hook_event_name: 'SessionStart', source: 'resume', session_id: 'sid-1', transcript_path: TRANSCRIPT }, RELAY_ENV)
    expect(r.sent!.body.params.arguments).toEqual({ cwd: dir, limit: 12, source: 'session-start', terminalId: 'term-1', sessionId: 'sid-1', transcriptPath: TRANSCRIPT })
    expect(r.stdout).toBe(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'PRIMER' } }))
  })

  it('a session with no relay names its pane, session and transcript', () => {
    for (const source of ['startup', 'resume', 'clear', 'compact']) {
      const r = runHook({ hook_event_name: 'SessionStart', source, session_id: 'sid-1', transcript_path: TRANSCRIPT }, { TERMPOLIS_TERMINAL_ID: 'term-1' })
      expect(r.sent!.body.params.arguments).toEqual({ cwd: dir, limit: 12, source: 'session-start', terminalId: 'term-1', sessionId: 'sid-1', transcriptPath: TRANSCRIPT })
    }
  })

  it('a session outside a Termpolis pane asks for the plain primer', () => {
    const r = runHook({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'sid-1', transcript_path: TRANSCRIPT }, {})
    expect(r.sent!.body.params.arguments).toEqual({ cwd: dir, limit: 12, source: 'session-start' })
  })

  it('the first prompt names the pane and its transcript, and the relay nonce while that transcript lacks the note (RELAYFIX B2: main gives it only to the session that claimed it)', () => {
    const prompt = 'Refactor the parser module so the tests in the suite pass again cleanly'
    const r = runHook({ hook_event_name: 'UserPromptSubmit', prompt, session_id: 'sid-1', transcript_path: TRANSCRIPT }, RELAY_ENV)
    expect(r.sent!.body.params.arguments).toEqual({ cwd: dir, query: prompt, limit: 6, source: 'prompt', sessionId: 'sid-1', terminalId: 'term-1', transcriptPath: TRANSCRIPT, relayNonce: RELAY_ENV.TERMPOLIS_RELAY_NONCE })
    expect(r.stdout).toBe(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'PRIMER' } }))
  })
})
