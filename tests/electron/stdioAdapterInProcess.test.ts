// The stdio adapter's announce (HOLD-C R7 H7-5, R8 H8-3), run in this process: agentProof.test.ts runs it in a node process of its own,
// as an agent starts it, which no coverage of this run sees. Loaded with createRequire, as Node loads it for an agent and as
// mcpToolPolicy.test.ts and mcpAdapterProjectScope.test.ts load it, never through Vitest's import: a Vite import is a second instance
// of the same file, and coverage keeps only one instance's counts, so the other's hits are lost without a word (FLAKES 2a, run
// 46599712988; stdioAdapterLoadGuard.test.ts refuses it). It is loaded ONCE for the file, so each test points the one adapter at its own
// stand-in app by writing the key and port files and reading them again (rereadKeys), as the adapter does after a 401.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import http from 'node:http'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const KEY = 'a'.repeat(64)
const IN_TERMINAL = { TERMPOLIS_TERMINAL_ID: 'term-7', TERMPOLIS_TERMINAL_SPAWN: 'spawn-7' }
const ENV_KEYS = ['HOME', 'USERPROFILE', 'APPDATA', 'XDG_CONFIG_HOME', 'TERMPOLIS_TERMINAL_ID', 'TERMPOLIS_TERMINAL_SPAWN'] as const
const KEY_FILE = 'mcp-' + 'to' + 'ken'

interface Adapter {
  announceAgent(env?: Record<string, string | undefined>, parent?: number): Promise<boolean>
  callServer(body: unknown): Promise<unknown>
  probeHealth(): void
  rereadKeys(): void
}
/** One answer of the stand-in app: a status, one the test gives later, or 'abort' (the answer begun, then its connection dropped). */
type Answer = number | Promise<number> | 'abort'
interface Seen { path: string; auth: string; body: string }
interface App { seen: Seen[]; agentPosts: () => Seen[] }

const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {}
const cleanups: Array<() => Promise<void> | void> = []
let home = ''
let data = ''
let keyFile = ''
let adapter: Adapter

beforeAll(async () => {
  for (const k of ENV_KEYS) saved[k] = process.env[k]
  home = mkdtempSync(join(tmpdir(), 'tp-adapter-inproc-'))
  Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: home, XDG_CONFIG_HOME: home })
  delete process.env.TERMPOLIS_TERMINAL_ID
  delete process.env.TERMPOLIS_TERMINAL_SPAWN
  data = process.platform === 'darwin' ? join(home, 'Library', 'Application Support', 'termpolis') : join(home, 'termpolis')
  mkdirSync(data, { recursive: true })
  keyFile = join(data, KEY_FILE)
  adapter = createRequire(import.meta.url)('../../src/mcp-adapter/stdio-adapter.cjs') as Adapter
})

afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length) await cleanups.pop()!()
  delete process.env.TERMPOLIS_TERMINAL_ID
  delete process.env.TERMPOLIS_TERMINAL_SPAWN
})

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  rmSync(home, { recursive: true, force: true })
})

/** The adapter pointed at a fresh stand-in app, its data folder holding `key` (none where null) and the app's port (`port` instead,
 *  for an app that is not there), read again as after a 401. The app answers /health 200, /mcp/session from `session` (then 404, an app
 *  before sessions), /mcp/agent from `agent` (then 200) and /mcp from `mcp` (then 200). */
async function appWith(opts: { key?: string | null; session?: Answer[]; agent?: Answer[]; mcp?: Answer[]; port?: number; env?: Record<string, string> } = {}): Promise<App> {
  const seen: Seen[] = []
  const answers: Record<string, Answer[]> = { '/mcp/session': [...(opts.session ?? [])], '/mcp/agent': [...(opts.agent ?? [])], '/mcp': [...(opts.mcp ?? [])] }
  const fallback: Record<string, number> = { '/health': 200, '/mcp/session': 404, '/mcp/agent': 200, '/mcp': 200 }
  const app = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', async () => {
      const path = req.url ?? ''
      seen.push({ path, auth: String(req.headers.authorization ?? ''), body })
      const a = answers[path]?.shift() ?? fallback[path] ?? 404
      if (a === 'abort') {
        res.writeHead(200, { 'Content-Length': '100' })
        res.write('x')
        setImmediate(() => res.socket?.destroy())
        return
      }
      const status = await a
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(path === '/mcp' ? JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }) : path === '/health' ? '{"ok":true}' : '')
    })
  })
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', () => r()))
  cleanups.push(() => new Promise<void>((r) => { app.closeAllConnections(); app.close(() => r()) }))
  const key = opts.key === undefined ? KEY : opts.key
  if (key !== null) writeFileSync(keyFile, key)
  else rmSync(keyFile, { force: true })
  writeFileSync(join(data, 'mcp-port'), String(opts.port ?? (app.address() as { port: number }).port))
  Object.assign(process.env, opts.env ?? {})
  adapter.rereadKeys()
  return { seen, agentPosts: () => seen.filter((s) => s.path === '/mcp/agent') }
}

/** A free port nothing listens on. */
async function closedPort(): Promise<number> {
  const s = http.createServer()
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  const port = (s.address() as { port: number }).port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

/** The adapter's own timers (the 409 retry): each pause recorded and its callback run on the next turn, the handle `withUnref` or not.
 *  A timer anything else sets runs as it would. */
function quickRetries(withUnref: boolean): number[] {
  const pauses: number[] = []
  const real = globalThis.setTimeout
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
    if (!String(new Error().stack).includes('stdio-adapter')) return real(fn, ms, ...rest)
    pauses.push(ms ?? 0)
    setImmediate(fn)
    return (withUnref ? { unref: () => undefined } : {}) as unknown as NodeJS.Timeout
  }) as unknown as typeof setTimeout)
  return pauses
}

describe('stdio-adapter announceAgent, in this process', () => {
  it('posts the terminal, its spawn value and the parent pid on the file\'s key once, and nothing more once kept', async () => {
    const { agentPosts } = await appWith()
    expect(await adapter.announceAgent(IN_TERMINAL, 4242)).toBe(true)
    expect(await adapter.announceAgent(IN_TERMINAL, 4242)).toBe(false)
    expect(agentPosts()).toEqual([{ path: '/mcp/agent', auth: `Bearer ${KEY}`, body: JSON.stringify({ terminal: 'term-7', spawn: 'spawn-7', pid: 4242 }) }])
  })

  it('sends nothing outside a Termpolis terminal, without the spawn value, or with no key file', async () => {
    const { agentPosts } = await appWith()
    expect(await adapter.announceAgent({}, 1)).toBe(false)
    expect(await adapter.announceAgent({ TERMPOLIS_TERMINAL_ID: 'term-7' }, 1)).toBe(false)
    expect(agentPosts()).toEqual([])
    const none = await appWith({ key: null })
    expect(await adapter.announceAgent(IN_TERMINAL, 1)).toBe(false)
    expect(none.seen).toEqual([])
  })

  it('reads the terminal and the parent pid from its own process by default', async () => {
    const { agentPosts } = await appWith({ env: IN_TERMINAL })
    expect(await adapter.announceAgent()).toBe(true)
    expect(agentPosts().map((s) => JSON.parse(s.body))).toEqual([{ terminal: 'term-7', spawn: 'spawn-7', pid: process.ppid }])
  })

  it('tries again on the next call after a failure, an app that is not there, or an answer cut off; not after a 404', async () => {
    const failed = await appWith({ agent: [500, 200] })
    expect(await adapter.announceAgent(IN_TERMINAL, 1)).toBe(false)
    expect(await adapter.announceAgent(IN_TERMINAL, 1)).toBe(true)
    expect(failed.agentPosts()).toHaveLength(2)

    await appWith({ port: await closedPort() })
    expect(await adapter.announceAgent(IN_TERMINAL, 1)).toBe(false)
    expect(await adapter.announceAgent(IN_TERMINAL, 1)).toBe(false)

    const cut = await appWith({ agent: ['abort', 200] })
    expect(await adapter.announceAgent(IN_TERMINAL, 1)).toBe(false)
    expect(await adapter.announceAgent(IN_TERMINAL, 1)).toBe(true)
    expect(cut.agentPosts()).toHaveLength(2)

    const gone = await appWith({ agent: [404] })
    expect(await adapter.announceAgent(IN_TERMINAL, 1)).toBe(false)
    expect(await adapter.announceAgent(IN_TERMINAL, 1)).toBe(false)
    expect(gone.agentPosts()).toHaveLength(1)
  })

  // HOLD-C R8 (mutant n-ad-reqerror-kept, stdio-adapter.cjs :159): a request that found no app at all leaves the agent unannounced,
  // so the next call, with the app up on that port by then, posts it.
  it('asks again on the next call after its request found no app, and is kept once the app is up on that port', async () => {
    const port = await closedPort()
    const none = await appWith({ port })
    expect(await adapter.announceAgent(IN_TERMINAL, 1)).toBe(false)
    expect(none.agentPosts()).toEqual([])
    const posts: string[] = []
    const up = http.createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        posts.push(req.url ?? '')
        res.writeHead(req.url === '/mcp/agent' ? 200 : 404)
        res.end()
      })
    })
    await new Promise<void>((r) => up.listen(port, '127.0.0.1', () => r()))
    cleanups.push(() => new Promise<void>((r) => { up.closeAllConnections(); up.close(() => r()) }))
    expect(await adapter.announceAgent(IN_TERMINAL, 1)).toBe(true)
    expect(posts).toEqual(['/mcp/session', '/mcp/agent'])
  })

  // The retries are counted over the adapter's life, so this is the one test that meets a 409.
  it('asks again on its own after a 409, a second longer each time, stops at the first answer the OS bears out, and five times at most', async () => {
    const first = await appWith({ agent: [409, 200] })
    const pauses = quickRetries(false)
    expect(await adapter.announceAgent(IN_TERMINAL, 1)).toBe(false)
    await vi.waitFor(() => expect(first.agentPosts()).toHaveLength(2))
    expect(pauses).toEqual([1000])
    expect(await adapter.announceAgent(IN_TERMINAL, 1)).toBe(false)
    expect(first.agentPosts()).toHaveLength(2)

    vi.restoreAllMocks()
    const later = await appWith({ agent: [409, 409, 409, 409, 409, 409, 200] })
    const more = quickRetries(true)
    expect(await adapter.announceAgent(IN_TERMINAL, 1)).toBe(false)
    await vi.waitFor(() => expect(later.agentPosts()).toHaveLength(5))
    await new Promise((r) => setImmediate(r))
    await new Promise((r) => setImmediate(r))
    expect(more).toEqual([2000, 3000, 4000, 5000])
    expect(later.agentPosts()).toHaveLength(5)
  })

  it('announces again after a 401 on a call, with the keys read again', async () => {
    const { agentPosts, seen } = await appWith({ env: IN_TERMINAL, agent: [200, 200], mcp: [200, 401, 200] })
    await adapter.callServer({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(await adapter.announceAgent()).toBe(true)
    await adapter.callServer({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    await vi.waitFor(() => expect(agentPosts()).toHaveLength(2))
    expect(seen.filter((s) => s.path === '/mcp')).toHaveLength(3)
  })

  it('sends an empty key where the key file went away while it waited for its session', async () => {
    let answer401!: (status: number) => void
    let answerAsk!: (status: number) => void
    const held401 = new Promise<number>((r) => { answer401 = r })
    const heldAsk = new Promise<number>((r) => { answerAsk = r })
    const { agentPosts, seen } = await appWith({ env: IN_TERMINAL, session: [500, heldAsk], mcp: [held401, 200], agent: [401] })
    const call = adapter.callServer({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    await vi.waitFor(() => expect(seen.filter((s) => s.path === '/mcp')).toHaveLength(1))
    const told = adapter.announceAgent()
    await vi.waitFor(() => expect(seen.filter((s) => s.path === '/mcp/session')).toHaveLength(2))
    rmSync(keyFile)
    answer401(401)
    await call
    expect(seen.filter((s) => s.path === '/mcp').map((s) => s.auth.trim())).toEqual([`Bearer ${KEY}`, 'Bearer'])
    answerAsk(404)
    expect(await told).toBe(false)
    expect(agentPosts().map((s) => s.auth.trim())).toEqual(['Bearer'])
  })

  it('announces once the health check finds the app, after its key is settled', async () => {
    const { agentPosts, seen } = await appWith({ env: IN_TERMINAL })
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    adapter.probeHealth()
    await vi.waitFor(() => expect(agentPosts()).toHaveLength(1))
    expect(seen.map((s) => s.path)).toEqual(['/health', '/mcp/session', '/mcp/agent'])
    expect(JSON.parse(agentPosts()[0].body)).toEqual({ terminal: 'term-7', spawn: 'spawn-7', pid: process.ppid })
  })
})
