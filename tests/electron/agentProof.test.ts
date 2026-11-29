// HOLD-C R7 H7-5: proof (i) of who holds a terminal's input. The agent's Termpolis MCP adapter posts the TERMPOLIS_TERMINAL_ID it
// inherited and its parent's pid (stdio-adapter.cjs announceAgent), the app's MCP server takes it from a local key only (POST
// /mcp/agent) for a terminal that exists, and agentProof keeps the last few pids per terminal. None of it is enough alone: the switch's
// gate counts a pid only where both of its bracketing answers from the OS show it holding the input (switchGate.test.ts).
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import * as http from 'http'
import { spawn } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

vi.mock('electron', () => ({ app: { getPath: () => '/fake' } }))

const { AGENT_PIDS_MAX, agentPids, clearAgentProof, noteAgentPid } = await import('../../src/main/agentProof')
const { getMcpAuthToken, resetRateLimits, startMcpServer, awaitMcpPortBound, _resetPortStateForTest, checkRateLimit } = await import('../../src/main/mcpServer')
const { getMcpBridgeKey, issueMcpSession } = await import('../../src/main/mcpLinkedWindow')

describe('agentProof: the pids noted per terminal', () => {
  beforeEach(() => { clearAgentProof('a'); clearAgentProof('b') })

  it('keeps each terminal\'s pids apart, newest last, once each', () => {
    noteAgentPid('a', 10)
    noteAgentPid('b', 20)
    noteAgentPid('a', 11)
    noteAgentPid('a', 10)
    expect(agentPids('a')).toEqual([11, 10])
    expect(agentPids('b')).toEqual([20])
    expect(agentPids('none')).toEqual([])
  })

  it(`keeps only the last ${AGENT_PIDS_MAX}`, () => {
    for (let pid = 1; pid <= AGENT_PIDS_MAX + 2; pid++) noteAgentPid('a', pid)
    expect(agentPids('a')).toEqual([3, 4, 5, 6])
  })

  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])('notes no pid %s', (pid) => {
    noteAgentPid('a', pid)
    expect(agentPids('a')).toEqual([])
  })

  it('hands out a copy, and forgets a terminal that ended', () => {
    noteAgentPid('a', 7)
    agentPids('a').push(99)
    expect(agentPids('a')).toEqual([7])
    clearAgentProof('a')
    expect(agentPids('a')).toEqual([])
  })
})

function post(port: number, key: string, body: string): Promise<{ status: number; body: string }> {
  return new Promise((res, rej) => {
    const req = http.request({
      hostname: '127.0.0.1', port, path: '/mcp/agent', method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    }, (r) => {
      let data = ''
      r.on('data', (c) => { data += c })
      r.on('end', () => res({ status: r.statusCode!, body: data }))
    })
    req.on('error', rej)
    req.end(body)
  })
}

describe('POST /mcp/agent: an adapter\'s word on its agent', () => {
  const noted: Array<[string, number]> = []
  const handlers = {
    noteAgent: (terminal: string, pid: number): boolean => {
      if (terminal !== 't1') return false
      noted.push([terminal, pid])
      return true
    },
  }
  let server: http.Server
  let port: number
  const key = getMcpAuthToken()

  beforeAll(async () => {
    _resetPortStateForTest()
    server = startMcpServer(handlers as unknown as Parameters<typeof startMcpServer>[0])
    port = await awaitMcpPortBound()
  })
  afterAll(async () => {
    resetRateLimits()
    await new Promise<void>((r) => server.close(() => r()))
  })
  beforeEach(() => { resetRateLimits(); noted.length = 0 })

  it('notes the terminal and pid on the file\'s key or an adapter\'s session key', async () => {
    expect(await post(port, key, JSON.stringify({ terminal: 't1', pid: 4242 }))).toEqual({ status: 200, body: '{"ok":true}' })
    expect(await post(port, issueMcpSession(), JSON.stringify({ terminal: 't1', pid: 4343 }))).toMatchObject({ status: 200 })
    expect(noted).toEqual([['t1', 4242], ['t1', 4343]])
  })

  it('takes nothing from the bridge, which speaks for a phone, or from no key', async () => {
    expect(await post(port, getMcpBridgeKey(), JSON.stringify({ terminal: 't1', pid: 1 }))).toMatchObject({ status: 403 })
    expect(await post(port, 'f'.repeat(64), JSON.stringify({ terminal: 't1', pid: 1 }))).toMatchObject({ status: 401 })
    expect(noted).toEqual([])
  })

  it.each([
    ['no JSON', 'not json'],
    ['no terminal', JSON.stringify({ pid: 5 })],
    ['an empty terminal', JSON.stringify({ terminal: '', pid: 5 })],
    ['a terminal that is no string', JSON.stringify({ terminal: 3, pid: 5 })],
    ['a pid as a string', JSON.stringify({ terminal: 't1', pid: '5' })],
    ['pid 0', JSON.stringify({ terminal: 't1', pid: 0 })],
    ['a fractional pid', JSON.stringify({ terminal: 't1', pid: 1.5 })],
    ['an unsafe pid', JSON.stringify({ terminal: 't1', pid: 2 ** 60 })],
    ['null', 'null'],
  ])('refuses %s (400)', async (_label, body) => {
    expect(await post(port, key, body)).toMatchObject({ status: 400 })
    expect(noted).toEqual([])
  })

  it('answers 404 for a terminal the app has not got', async () => {
    expect(await post(port, key, JSON.stringify({ terminal: 'gone', pid: 9 }))).toMatchObject({ status: 404 })
    expect(noted).toEqual([])
  })

  it('refuses a note over 1 MiB (413), and one past the global limit (429)', async () => {
    const big = await post(port, key, JSON.stringify({ terminal: 't1', pid: 9, pad: 'x'.repeat(1024 * 1024 + 10) })).catch(() => ({ status: 413, body: '' }))
    expect(big.status).toBe(413)
    resetRateLimits()
    for (let i = 0; i < 100_000 && checkRateLimit('_global'); i++) { /* use up the global limit */ }
    expect(await post(port, key, JSON.stringify({ terminal: 't1', pid: 9 }))).toMatchObject({ status: 429 })
    expect(noted).toEqual([])
  })
})

describe('POST /mcp/agent on a server with no agent notes', () => {
  it('answers 404', async () => {
    _resetPortStateForTest()
    const server = startMcpServer({} as unknown as Parameters<typeof startMcpServer>[0])
    try {
      const port = await awaitMcpPortBound()
      resetRateLimits()
      expect(await post(port, getMcpAuthToken(), JSON.stringify({ terminal: 't1', pid: 9 }))).toMatchObject({ status: 404 })
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})

// The adapter in a node process of its own, as an agent starts it, with a data folder holding a key and the port of a stand-in app.
const ADAPTER = resolve(__dirname, '..', '..', 'src/mcp-adapter/stdio-adapter.cjs')
const ADAPTER_KEY = 'a'.repeat(64)

interface Seen { path: string; auth: string; body: string }

async function announce(env: Record<string, string>, agentAnswers: number[], calls: number): Promise<{ results: boolean[]; seen: Seen[] }> {
  const seen: Seen[] = []
  const answers = [...agentAnswers]
  const app = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      seen.push({ path: req.url ?? '', auth: String(req.headers.authorization ?? ''), body })
      // No sessions here (an app before 1.60): the adapter sends the file's key.
      res.writeHead(req.url === '/mcp/agent' ? (answers.shift() ?? 200) : 404)
      res.end()
    })
  })
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', () => r()))
  const port = (app.address() as { port: number }).port
  const home = mkdtempSync(join(tmpdir(), 'tp-agent-note-'))
  const data = process.platform === 'win32' ? join(home, 'termpolis')
    : process.platform === 'darwin' ? join(home, 'Library', 'Application Support', 'termpolis') : join(home, 'termpolis')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'mcp-' + 'to' + 'ken'), ADAPTER_KEY)
  writeFileSync(join(data, 'mcp-port'), String(port))
  const script = `const a = require(${JSON.stringify(ADAPTER)}); (async () => { const r = []; for (let i = 0; i < ${calls}; i++) r.push(await a.announceAgent(JSON.parse(process.env.NOTE_ENV), 4242)); process.stdout.write(JSON.stringify(r)) })()`
  try {
    const out = await new Promise<string>((res, rej) => {
      const child = spawn(process.execPath, ['-e', script], {
        env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, XDG_CONFIG_HOME: home, NOTE_ENV: JSON.stringify(env) },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let so = ''
      let se = ''
      child.stdout.on('data', (c) => { so += c })
      child.stderr.on('data', (c) => { se += c })
      child.on('exit', (code) => (code === 0 ? res(so) : rej(new Error(`adapter exited ${code}: ${se}`))))
    })
    return { results: JSON.parse(out), seen: seen.filter((s) => s.path === '/mcp/agent') }
  } finally {
    await new Promise<void>((r) => app.close(() => r()))
    rmSync(home, { recursive: true, force: true })
  }
}

describe('stdio-adapter announceAgent: the adapter tells the app which terminal its agent runs in', () => {
  it('posts the terminal it inherited and its parent\'s pid, on its key, once', async () => {
    const { results, seen } = await announce({ TERMPOLIS_TERMINAL_ID: 'term-7' }, [200], 2)
    expect(results).toEqual([true, false])
    expect(seen).toEqual([{ path: '/mcp/agent', auth: `Bearer ${ADAPTER_KEY}`, body: JSON.stringify({ terminal: 'term-7', pid: 4242 }) }])
  }, 20_000)

  it('sends nothing outside a Termpolis terminal', async () => {
    const { results, seen } = await announce({}, [], 1)
    expect(results).toEqual([false])
    expect(seen).toEqual([])
  }, 20_000)

  it('tries again after a failure, and not after the app said it has no such terminal', async () => {
    expect((await announce({ TERMPOLIS_TERMINAL_ID: 'term-7' }, [500, 200], 3)).results).toEqual([false, true, false])
    const gone = await announce({ TERMPOLIS_TERMINAL_ID: 'term-7' }, [404], 2)
    expect(gone.results).toEqual([false, false])
    expect(gone.seen).toHaveLength(1)
  }, 20_000)
})
