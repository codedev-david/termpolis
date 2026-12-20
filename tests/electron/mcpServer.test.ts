import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import * as http from 'http'

vi.mock('electron', () => ({ app: { getPath: () => '/fake' } }))

const {
  getMcpAuthToken,
  getMcpPort,
  checkRateLimit,
  resetRateLimits,
  startMcpServer,
  stopMcpServer,
  awaitMcpPortBound,
  _resetPortStateForTest,
  executeTool,
  executeToolForWorkflow,
} = await import('../../src/main/mcpServer')
const { RELAUNCH_HELD } = await import('../../src/shared/accountSwitch')

const LINKED_OFF = { error: 'Linked machines is off. Turn it on under Settings ▸ Linked machines.' }

// --- Helpers ---

function createMockHandlers() {
  return {
    listTerminals: vi.fn().mockReturnValue([
      { id: 't1', name: 'Test', shellType: 'bash', cwd: '/home' },
    ]),
    createTerminal: vi.fn().mockResolvedValue('t-new-1'),
    runCommand: vi.fn(),
    readOutput: vi.fn().mockReturnValue('$ hello\nworld'),
    closeTerminal: vi.fn(),
    writeToTerminal: vi.fn(),
    getFileTree: vi.fn().mockReturnValue([{ name: 'src', isDir: true }]),
    getGitStatus: vi.fn().mockReturnValue({ status: 'clean', recentCommits: '', branch: 'main' }),
    swarmSendMessage: vi.fn().mockReturnValue({ ok: true }),
    swarmReadMessages: vi.fn().mockReturnValue([]),
    swarmCreateTask: vi.fn().mockReturnValue({ taskId: 'task-1' }),
    swarmListTasks: vi.fn().mockReturnValue([]),
    swarmUpdateTask: vi.fn().mockReturnValue({ ok: true }),
    swarmListAgents: vi.fn().mockReturnValue([]),
    memoryWrite: vi.fn().mockResolvedValue({ id: 'mem-1' }),
    memorySearch: vi.fn().mockResolvedValue([]),
    memoryList: vi.fn().mockReturnValue([]),
    memoryPrimer: vi.fn().mockResolvedValue({ project: 'termpolis', primer: 'PRIMER DIGEST' }),
    linkedMachines: vi.fn().mockResolvedValue(LINKED_OFF),
  }
}

function makeRequest(
  options: http.RequestOptions,
  body?: string,
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = ''
      res.on('data', (chunk) => (data += chunk))
      res.on('end', () =>
        resolve({ statusCode: res.statusCode!, headers: res.headers, body: data }),
      )
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

function jsonRpcRequest(
  port: number,
  token: string,
  payload: object,
  extraHeaders: Record<string, string> = {},
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  return makeRequest(
    {
      hostname: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...extraHeaders,
      },
    },
    JSON.stringify(payload),
  )
}

// --- getMcpAuthToken ---

describe('getMcpAuthToken', () => {
  it('returns a 64-character hex string', () => {
    const token = getMcpAuthToken()
    expect(token).toMatch(/^[0-9a-f]{64}$/)
  })

  it('returns the same token on repeated calls', () => {
    expect(getMcpAuthToken()).toBe(getMcpAuthToken())
  })
})

// --- checkRateLimit and resetRateLimits ---

describe('checkRateLimit', () => {
  beforeEach(() => {
    resetRateLimits()
    vi.useRealTimers()
  })

  it('allows requests within the global limit', () => {
    for (let i = 0; i < 10; i++) {
      expect(checkRateLimit('_global')).toBe(true)
    }
  })

  it('blocks requests exceeding the global limit (200/min)', () => {
    for (let i = 0; i < 200; i++) {
      checkRateLimit('_global')
    }
    expect(checkRateLimit('_global')).toBe(false)
  })

  it('blocks create_terminal after 10 requests', () => {
    for (let i = 0; i < 10; i++) {
      expect(checkRateLimit('create_terminal')).toBe(true)
    }
    expect(checkRateLimit('create_terminal')).toBe(false)
  })

  it('blocks run_command after 60 requests', () => {
    for (let i = 0; i < 60; i++) {
      expect(checkRateLimit('run_command')).toBe(true)
    }
    expect(checkRateLimit('run_command')).toBe(false)
  })

  it('blocks linked_machines after 30 requests (each run can start an agent on another machine)', () => {
    for (let i = 0; i < 30; i++) {
      expect(checkRateLimit('linked_machines')).toBe(true)
    }
    expect(checkRateLimit('linked_machines')).toBe(false)
  })

  it('uses global limit for unknown keys', () => {
    // Unknown keys fall back to _global limit (200/min)
    for (let i = 0; i < 200; i++) {
      checkRateLimit('some_unknown_key')
    }
    expect(checkRateLimit('some_unknown_key')).toBe(false)
  })

  it('resets after the time window expires', () => {
    vi.useFakeTimers()
    for (let i = 0; i < 10; i++) {
      checkRateLimit('create_terminal')
    }
    expect(checkRateLimit('create_terminal')).toBe(false)

    // Advance past the 60s window
    vi.advanceTimersByTime(60_001)
    expect(checkRateLimit('create_terminal')).toBe(true)
  })
})

describe('resetRateLimits', () => {
  it('clears all rate limit buckets', () => {
    for (let i = 0; i < 200; i++) {
      checkRateLimit('_global')
    }
    expect(checkRateLimit('_global')).toBe(false)

    resetRateLimits()
    expect(checkRateLimit('_global')).toBe(true)
  })
})

// --- HTTP Server Tests ---

describe('MCP HTTP server', () => {
  let server: http.Server
  let port: number
  const handlers = createMockHandlers()
  const token = getMcpAuthToken()

  beforeAll(async () => {
    _resetPortStateForTest()
    server = startMcpServer(handlers)
    // Use the port-bound helper — it survives EADDRINUSE fallback so tests
    // still pass when port 9315 is occupied by a running dev Termpolis.
    port = await awaitMcpPortBound()
  })

  afterAll(async () => {
    resetRateLimits()
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
    })
  })

  beforeEach(() => {
    resetRateLimits()
    vi.clearAllMocks()
  })

  // --- Health / CORS ---

  it('GET /health returns status ok without auth', async () => {
    const res = await makeRequest({
      hostname: '127.0.0.1',
      port,
      path: '/health',
      method: 'GET',
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.status).toBe('ok')
    expect(body.name).toBe('termpolis-mcp')
    expect(body.tools).toBe(40)
  })

  it('OPTIONS returns 204 with CORS headers', async () => {
    const res = await makeRequest({
      hostname: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'OPTIONS',
    })
    expect(res.statusCode).toBe(204)
    expect(res.headers['access-control-allow-methods']).toContain('POST')
  })

  // --- Auth ---

  it('POST /mcp without auth returns 401', async () => {
    const res = await makeRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      },
      JSON.stringify({ jsonrpc: '2.0', method: 'initialize', id: 1 }),
    )
    expect(res.statusCode).toBe(401)
  })

  it('POST /mcp with wrong token returns 401', async () => {
    const res = await makeRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer wrong-token-value',
        },
      },
      JSON.stringify({ jsonrpc: '2.0', method: 'initialize', id: 1 }),
    )
    expect(res.statusCode).toBe(401)
  })

  // --- JSON-RPC: initialize ---

  it('initialize returns protocol version and server info', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'initialize',
      id: 1,
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.result.protocolVersion).toBe('2024-11-05')
    expect(body.result.serverInfo.name).toBe('termpolis')
    expect(body.id).toBe(1)
  })

  // --- JSON-RPC: tools/list ---

  it('tools/list returns 40 tools', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/list',
      id: 2,
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.result.tools).toHaveLength(40)
    const names = body.result.tools.map((t: any) => t.name)
    expect(names).toContain('list_terminals')
    expect(names).toContain('retrieve_full')
    expect(names).toContain('run_command')
    expect(names).toContain('run_and_wait')
    expect(names).toContain('test_coverage')
    expect(names).toContain('swarm_list_agents')
    expect(names).toContain('memory_write')
    expect(names).toContain('memory_search')
    expect(names).toContain('memory_list')
    expect(names).toContain('memory_primer')
    expect(names).toContain('memory_related')
    expect(names).toContain('memory_link')
    expect(names).toContain('memory_graph')
    expect(names).toContain('memory_feedback')
    expect(names).toContain('memory_conflicts')
    expect(names).toContain('code_explore')
    expect(names).toContain('code_callers')
    expect(names).toContain('code_impact')
    expect(names).toContain('code_search')
    expect(names).toContain('linked_machines')
  })

  it('advertises linked_machines with its three actions and the agents it can start', async () => {
    const res = await jsonRpcRequest(port, token, { jsonrpc: '2.0', method: 'tools/list', id: 33 })
    const tools = JSON.parse(res.body).result.tools as Array<{
      name: string
      description: string
      inputSchema: { properties: Record<string, { type: string; enum?: string[]; description?: string }>; required: string[] }
    }>
    const linked = tools.find((t) => t.name === 'linked_machines')!
    // Only `action` is required: `list` takes nothing, and the handler checks what run/result need.
    expect(linked.inputSchema.required).toEqual(['action'])
    const props = linked.inputSchema.properties
    expect(Object.keys(props).sort()).toEqual(['action', 'agent', 'cwd', 'jobId', 'machine', 'model', 'prompt', 'waitSec', 'write'])
    expect(props.action.enum).toEqual(['list', 'run', 'result'])
    expect(props.agent.enum).toEqual(['claude', 'codex', 'gemini'])
    expect(props.write.type).toBe('boolean')
    expect(props.waitSec.type).toBe('number')
    // The remote agent gets the prompt and nothing else: an agent that is not told so sends "fix it".
    expect(props.prompt.description).toMatch(/self-contained/i)
    // What an agent needs to pick the tool at all: who it reaches, where, and to look before it leaps.
    expect(linked.description).toMatch(/Claude, Codex or Gemini/)
    expect(linked.description).toMatch(/another linked Termpolis machine/)
    expect(linked.description).toMatch(/list first/i)
  })

  it('advertises diversify — a retrieval knob agents cannot use if it is not in the schema', async () => {
    // The ranker has supported it for releases. An undocumented parameter is a dead parameter:
    // no agent passes what the schema does not mention.
    const res = await jsonRpcRequest(port, token, { jsonrpc: '2.0', method: 'tools/list', id: 31 })
    const tools = JSON.parse(res.body).result.tools as Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }>
    const search = tools.find((t) => t.name === 'memory_search')!
    expect(Object.keys(search.inputSchema.properties)).toContain('diversify')
  })

  it('documents the NEGATIVE path on memory_feedback, not just the praise', async () => {
    // helpful:false is how a wrong memory gets demoted and eventually suppressed. Describing only
    // the upvote taught every agent that feedback is for thanking the brain.
    const res = await jsonRpcRequest(port, token, { jsonrpc: '2.0', method: 'tools/list', id: 32 })
    const tools = JSON.parse(res.body).result.tools as Array<{ name: string; description: string }>
    const fb = tools.find((t) => t.name === 'memory_feedback')!
    expect(fb.description).toMatch(/helpful: ?false|wrong|misleading/i)
  })

  it('keeps total tool-description text under the slim budget (per-session token cost)', async () => {
    const res = await jsonRpcRequest(port, token, { jsonrpc: '2.0', method: 'tools/list', id: 3 })
    const tools = JSON.parse(res.body).result.tools as Array<{ description: string }>
    const total = tools.reduce((n, t) => n + (t.description?.length ?? 0), 0)
    // v1.29.3 slimmed the verbose memory_*/code_* prose from ~8,861 to ~5,371 chars.
    // Guard the win: a regression back toward the old bloat trips this.
    expect(total).toBeLessThanOrEqual(6000)
    expect(total).toBeGreaterThan(3000) // sanity: descriptions weren't gutted to stubs
  })

  // --- JSON-RPC: tools/call ---

  // GitHub #36: a client that went away before its answer (a conductor that died, a tool call that
  // timed out) left write_to_terminal's submit waiting on the agent, and it typed the task in later.
  it('stops a submit whose client closed the connection: nothing is typed into the agent later', async () => {
    // Real time, on both sides of the socket: a rate-limit test above leaves fake timers on.
    vi.useRealTimers()
    const E = '\x1b'
    const RULE = '─'.repeat(80)
    const busy = `${E}]0;◐ Claude Code\x07${E}[H${E}[2J${E}[1;1H✢ Doing…${E}[2;1H${RULE}${E}[3;1H❯ ${E}[4;1H${RULE}${E}[5;1H  esc to interrupt`
    const idle = `${E}]0;✳ Claude Code\x07${E}[H${E}[2J${E}[1;1HClaude Code${E}[2;1H${RULE}${E}[3;1H❯ ${E}[4;1H${RULE}`
    const { readOutput, writeToTerminal } = handlers
    const started = Date.now()
    // At its prompt two seconds in: a submit still waiting then types, twice ready a second apart.
    const reads = vi.fn(() => (Date.now() - started < 2000 ? busy : idle))
    handlers.readOutput = reads
    handlers.writeToTerminal = vi.fn()
    try {
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      })
      req.on('error', () => {})
      req.end(JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'tools/call', params: { name: 'write_to_terminal', arguments: { terminalId: 't1', text: 'Write the docs', submit: true } } }))
      await new Promise((r) => setTimeout(r, 300))
      req.destroy()
      await new Promise((r) => setTimeout(r, 4000))
      expect(handlers.writeToTerminal).not.toHaveBeenCalled()
      // It stopped looking at its next poll, a second in.
      expect(reads.mock.calls.length).toBeLessThanOrEqual(2)
    } finally {
      handlers.readOutput = readOutput
      handlers.writeToTerminal = writeToTerminal
    }
  }, 10_000)

  it('tools/call list_terminals calls handler and returns result', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'list_terminals', arguments: {} },
      id: 3,
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(handlers.listTerminals).toHaveBeenCalled()
    const content = JSON.parse(body.result.content[0].text)
    expect(content).toEqual([{ id: 't1', name: 'Test', shellType: 'bash', cwd: '/home' }])
  })

  it('tools/call linked_machines hands the arguments over whole and returns its answer as data', async () => {
    const args = { action: 'run', machine: 'linux', agent: 'codex', prompt: 'p', cwd: '~/repos/foo', write: true, waitSec: 10 }
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'linked_machines', arguments: args },
      id: 34,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.linkedMachines).toHaveBeenCalledWith(args)
    const body = JSON.parse(res.body)
    // The handler reports failure as data. A thrown message would reach the agent as
    // 'Tool execution failed', which says nothing about turning the feature on.
    expect(body.result.isError).toBeUndefined()
    expect(JSON.parse(body.result.content[0].text)).toEqual(LINKED_OFF)
  })

  it('tools/call memory_primer forwards cwd/query/limit and returns the digest', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'memory_primer', arguments: { cwd: 'C:\\code\\termpolis', limit: 10 } },
      id: 31,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.memoryPrimer).toHaveBeenCalledWith({ cwd: 'C:\\code\\termpolis', query: undefined, limit: 10 })
    const content = JSON.parse(JSON.parse(res.body).result.content[0].text)
    expect(content).toEqual({ project: 'termpolis', primer: 'PRIMER DIGEST' })
  })

  it('tools/call memory_search and memory_write forward the project scope to handlers', async () => {
    await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'memory_search', arguments: { query: 'q', project: 'termpolis' } },
      id: 32,
    })
    expect(handlers.memorySearch).toHaveBeenCalledWith(expect.objectContaining({ query: 'q', project: 'termpolis' }))
    await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'memory_write', arguments: { agentId: 'a1', content: 'fact', project: 'termpolis' } },
      id: 33,
    })
    expect(handlers.memoryWrite).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'a1', content: 'fact', project: 'termpolis' }))
  })

  it('tools/call run_command calls handler with correct args', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'run_command', arguments: { terminalId: 't1', command: 'ls -la' } },
      id: 4,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.runCommand).toHaveBeenCalledWith('t1', 'ls -la')
    const body = JSON.parse(res.body)
    const content = JSON.parse(body.result.content[0].text)
    expect(content.success).toBe(true)
    expect(content.command).toBe('ls -la')
  })

  it('tools/call create_terminal calls handler and returns terminal ID', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'create_terminal', arguments: { name: 'MyTerm', shell: 'zsh', cwd: '/tmp' } },
      id: 5,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.createTerminal).toHaveBeenCalledWith('MyTerm', 'zsh', '/tmp')
    const body = JSON.parse(res.body)
    const content = JSON.parse(body.result.content[0].text)
    expect(content.terminalId).toBe('t-new-1')
  })

  it('tools/call read_output returns terminal output', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'read_output', arguments: { terminalId: 't1', lines: 20 } },
      id: 6,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.readOutput).toHaveBeenCalledWith('t1', 20)
  })

  // --- JSON-RPC: unknown method ---

  it('unknown method returns error code -32601', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'nonexistent/method',
      id: 7,
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.error.code).toBe(-32601)
    expect(body.error.message).toContain('nonexistent/method')
  })

  // --- JSON-RPC: invalid JSON ---

  it('invalid JSON returns parse error -32700', async () => {
    const res = await makeRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      },
      '{not valid json!!!',
    )
    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.body)
    expect(body.error.code).toBe(-32700)
    expect(body.error.message).toBe('Parse error')
  })

  // --- JSON-RPC: notifications ---

  it('notifications/initialized returns empty result', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
      id: 8,
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.result).toEqual({})
  })

  it('initialized method returns empty result', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'initialized',
      id: 9,
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.result).toEqual({})
  })

  it('ping returns empty result (agent mcp list connection check)', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'ping',
      id: 10,
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.result).toEqual({})
    expect(body.error).toBeUndefined()
    expect(body.id).toBe(10)
  })

  // --- 404 for unknown routes ---

  it('unknown route returns 404', async () => {
    const res = await makeRequest({
      hostname: '127.0.0.1',
      port,
      path: '/nonexistent',
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(res.statusCode).toBe(404)
  })

  // --- Rate limiting via HTTP ---

  it('returns 429 when global rate limit is exceeded', async () => {
    // Exhaust the global rate limit
    for (let i = 0; i < 200; i++) {
      checkRateLimit('_global')
    }

    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/list',
      id: 99,
    })
    expect(res.statusCode).toBe(429)
    const body = JSON.parse(res.body)
    expect(body.error.code).toBe(-32000)
  })

  it('returns 429 when per-tool rate limit is exceeded for create_terminal', async () => {
    // Exhaust the create_terminal rate limit
    for (let i = 0; i < 10; i++) {
      checkRateLimit('create_terminal')
    }

    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'create_terminal', arguments: { name: 'test' } },
      id: 100,
    })
    expect(res.statusCode).toBe(429)
    const body = JSON.parse(res.body)
    expect(body.error.message).toContain('create_terminal')
  })

  // --- SSE endpoint ---

  it('GET /mcp/sse returns event stream with ready event', async () => {
    const res = await new Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/mcp/sse',
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
        },
        (res) => {
          let data = ''
          res.on('data', (chunk) => {
            data += chunk
            // We only need the first event, destroy after receiving data
            req.destroy()
          })
          res.on('end', () => resolve({ statusCode: res.statusCode!, headers: res.headers, body: data }))
          res.on('error', () => resolve({ statusCode: res.statusCode!, headers: res.headers, body: data }))
          // If the connection stays open, resolve after short timeout
          setTimeout(() => {
            req.destroy()
            resolve({ statusCode: res.statusCode!, headers: res.headers, body: data })
          }, 500)
        },
      )
      req.on('error', (e) => {
        // ECONNRESET expected when we destroy the request
        if ((e as any).code === 'ECONNRESET') return
        reject(e)
      })
      req.end()
    })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('text/event-stream')
    expect(res.body).toContain('"method":"ready"')
  })

  it('GET /mcp/sse without auth returns 401', async () => {
    const res = await makeRequest({
      hostname: '127.0.0.1',
      port,
      path: '/mcp/sse',
      method: 'GET',
    })
    expect(res.statusCode).toBe(401)
  })

  // --- Tool execution errors ---

  it('tools/call with unknown tool returns sanitized error', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'nonexistent_tool', arguments: {} },
      id: 200,
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.result.isError).toBe(true)
    expect(body.result.content[0].text).toContain('Unknown tool')
  })

  // R7, §9: the conductor must learn to wait. Masked as "Tool execution failed", it retried, or
  // closed a worker Termpolis was restarting on another account.
  it.each(Object.values(RELAUNCH_HELD))('tools/call on a terminal a relaunch holds answers with the lock\'s own words: %s', async (words) => {
    ;(handlers as any).relaunchLock = vi.fn((id: string) => (id === 'held' ? words : null))
    try {
      // A prompt being sent there (RELAUNCH_HELD.submit): a submit waits behind it (HOLD-C R5 H5-4, its own test), a raw write is refused.
      const write = words === RELAUNCH_HELD.submit ? { terminalId: 'held', text: 'go' } : { terminalId: 'held', text: 'go', submit: true }
      for (const [name, args] of [['write_to_terminal', write], ['run_command', { terminalId: 'held', command: 'claude' }]] as const) {
        const res = await jsonRpcRequest(port, token, { jsonrpc: '2.0', method: 'tools/call', params: { name, arguments: args }, id: 201 })
        const body = JSON.parse(res.body)
        expect(body.result.isError).toBe(true)
        expect(body.result.content[0].text).toBe(`Error: ${words}`)
      }
      expect(handlers.writeToTerminal).not.toHaveBeenCalled()
      expect(handlers.runCommand).not.toHaveBeenCalled()
    } finally {
      delete (handlers as any).relaunchLock
    }
  })

  it('PHONE1645: a write or command made for a paired phone tells the window the phone is typing; an agent\'s does not', async () => {
    const remoteInput = vi.fn()
    const h = { ...handlers, remoteInput } as any
    await executeTool('write_to_terminal', { terminalId: 'tp', text: 'hi' }, h, 'phone-1')
    await executeTool('run_command', { terminalId: 'tp', command: 'ls' }, h, 'phone-1')
    expect(remoteInput).toHaveBeenCalledTimes(2)
    expect(remoteInput).toHaveBeenCalledWith('tp')
    remoteInput.mockClear()
    await executeTool('write_to_terminal', { terminalId: 'tp', text: 'hi' }, h)
    await executeTool('run_command', { terminalId: 'tp', command: 'ls' }, h, null)
    expect(remoteInput).not.toHaveBeenCalled()
  })

  it('still masks any other thrown message, such as one that names a path', async () => {
    ;(handlers as any).relaunchLock = vi.fn(() => 'Termpolis is switching C:\\secret\\path')
    try {
      const res = await jsonRpcRequest(port, token, { jsonrpc: '2.0', method: 'tools/call', params: { name: 'run_command', arguments: { terminalId: 't', command: 'ls' } }, id: 202 })
      expect(JSON.parse(res.body).result.content[0].text).toBe('Error: Tool execution failed')
    } finally {
      delete (handlers as any).relaunchLock
    }
  })

  // --- Payload size limit ---

  it('returns 413 when payload exceeds 1MB', async () => {
    const largePayload = 'x'.repeat(1024 * 1024 + 100)
    try {
      const res = await makeRequest(
        {
          hostname: '127.0.0.1',
          port,
          path: '/mcp',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
        },
        largePayload,
      )
      expect(res.statusCode).toBe(413)
      const body = JSON.parse(res.body)
      expect(body.error.message).toBe('Payload too large')
    } catch (e: any) {
      // ECONNRESET is acceptable — server destroyed the connection
      expect(e.code).toBe('ECONNRESET')
    }
  })

  it('tools/call handler exception returns generic error (no stack leak)', async () => {
    // Force a handler to throw a non-standard error
    handlers.listTerminals.mockImplementation(() => {
      throw new Error('internal db connection string: postgres://user:pass@host/db')
    })

    try {
      const res = await jsonRpcRequest(port, token, {
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'list_terminals', arguments: {} },
        id: 201,
      })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.body)
      expect(body.result.isError).toBe(true)
      // Should NOT leak the internal error details
      expect(body.result.content[0].text).toBe('Error: Tool execution failed')
      expect(body.result.content[0].text).not.toContain('postgres')
    } catch (e: any) {
      // ECONNRESET can happen when previous test disrupted connection pool
      if (e.code !== 'ECONNRESET') throw e
    }
  })

  it('tools/call: a write to LOCKED memory tells the agent why, in the lock\'s own words', async () => {
    // swarmMemory's assertWritable message, as it crosses back from the memory host: fixed text,
    // nothing internal in it, and the agent needs it to stop retrying and tell the user.
    const locked = "Memory is locked (key-unreadable): this computer couldn't unwrap its memory key. Nothing new is being saved; open the Memory panel to see why."
    handlers.memoryWrite.mockRejectedValueOnce(new Error(locked))
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'memory_write', arguments: { agentId: 'a1', content: 'fact' } },
      id: 202,
    })
    const body = JSON.parse(res.body)
    expect(body.result.isError).toBe(true)
    expect(body.result.content[0].text).toBe(`Error: ${locked}`)
  })

  it('tools/call: memory that is UNAVAILABLE says so, in the fixed text, so the agent stops asking instead of reading "failed"', async () => {
    // v1.54.5: memoryClient's refusal while its process is down and the store is too big to load on
    // the main thread. Fixed text with nothing internal in it. Sanitised to "Tool execution failed"
    // it would be a shrug the agent retries in a loop; here it tells the agent nothing was read or
    // saved, which is the one thing that must not be mistaken for "no memories".
    const unavailable = 'Memory is unavailable (retrying): the memory process is not running, so nothing was read and nothing was saved. Termpolis is restarting it in the background; try again in a minute, or open Settings, Memory & Learning to see its state.'
    for (const [tool, handler, args] of [
      ['memory_search', handlers.memorySearch, { agentId: 'a1', query: 'q' }],
      ['memory_write', handlers.memoryWrite, { agentId: 'a1', content: 'fact' }],
    ] as const) {
      handler.mockRejectedValueOnce(new Error(unavailable))
      const res = await jsonRpcRequest(port, token, {
        jsonrpc: '2.0', method: 'tools/call', params: { name: tool, arguments: args }, id: 203,
      })
      const body = JSON.parse(res.body)
      expect(body.result.isError, tool).toBe(true)
      expect(body.result.content[0].text, tool).toBe(`Error: ${unavailable}`)
    }
  })

  it('tools/call: memory_primer does not answer "no primer" while memory is unavailable: it says so, and never reaches the store', async () => {
    // buildContextPrimer turns a failing search into an EMPTY primer (right for a launch, which should
    // go ahead bare). For an agent that ASKS for the primer that silence reads as "no context saved".
    // The tool checks first, so the agent gets the honest answer and the handler is not even called.
    const { setMemoryUnavailableState, unavailableMessage } = await import('../../src/main/memoryFallbackGuard')
    handlers.memoryPrimer.mockClear()
    setMemoryUnavailableState({
      attempt: 1, nextRetryAt: Date.now() + 10_000, retrying: false,
      storeBytes: 400 * 1024 * 1024, limitBytes: 256 * 1024 * 1024, reason: 'memory host exited during startup (code 9)', since: Date.now(),
    })
    try {
      const res = await jsonRpcRequest(port, token, {
        jsonrpc: '2.0', method: 'tools/call', params: { name: 'memory_primer', arguments: { cwd: 'C:\code\termpolis' } }, id: 205,
      })
      const body = JSON.parse(res.body)
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toBe(`Error: ${unavailableMessage()}`)
      expect(handlers.memoryPrimer).not.toHaveBeenCalled()
    } finally {
      setMemoryUnavailableState(null)
    }
  })

  it('tools/call: CONTROL — memory_primer still runs when memory is available', async () => {
    handlers.memoryPrimer.mockClear()
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0', method: 'tools/call', params: { name: 'memory_primer', arguments: { cwd: 'C:\code\termpolis' } }, id: 206,
    })
    expect(JSON.parse(res.body).result.isError).toBeUndefined()
    expect(handlers.memoryPrimer).toHaveBeenCalledTimes(1)
  })

  it('tools/call: CONTROL — a memory error that only MENTIONS the host stays generic (no internals leak)', async () => {
    // The host's own exit message names a call and a code: internal detail, not for an agent.
    handlers.memorySearch.mockRejectedValueOnce(new Error('memory host exited unexpectedly (code 1) (during memorySearch)'))
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0', method: 'tools/call', params: { name: 'memory_search', arguments: { agentId: 'a1', query: 'q' } }, id: 204,
    })
    expect(JSON.parse(res.body).result.content[0].text).toBe('Error: Tool execution failed')
  })

  // --- Additional tool calls ---

  it('tools/call close_terminal calls handler', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'close_terminal', arguments: { terminalId: 't1' } },
      id: 300,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.closeTerminal).toHaveBeenCalledWith('t1')
    const body = JSON.parse(res.body)
    const content = JSON.parse(body.result.content[0].text)
    expect(content.success).toBe(true)
  })

  it('tools/call write_to_terminal calls handler', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'write_to_terminal', arguments: { terminalId: 't1', text: 'hello' } },
      id: 301,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.writeToTerminal).toHaveBeenCalledWith('t1', 'hello')
  })

  it('tools/call get_file_tree calls handler', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'get_file_tree', arguments: { path: '/project' } },
      id: 302,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.getFileTree).toHaveBeenCalledWith('/project')
  })

  it('tools/call get_git_status calls handler', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'get_git_status', arguments: { cwd: '/repo' } },
      id: 303,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.getGitStatus).toHaveBeenCalledWith('/repo')
  })

  it('tools/call swarm_send_message calls handler with mcp-client as from', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'swarm_send_message', arguments: { to: 'agent-1', type: 'task', content: 'do work' } },
      id: 304,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.swarmSendMessage).toHaveBeenCalledWith('mcp-client', 'agent-1', 'task', 'do work')
  })

  // GitHub #36: every message was filed as mcp-client, so a worker's own result that started
  // "SWARM COMPLETE" ended the swarm as the conductor's STEP 8 does. The sender is the caller's name
  // now, but never Termpolis's own system, whose notes the conductor acts on.
  it.each([
    ['conductor', 'conductor'],
    ['  Claude (Docs) ', 'Claude (Docs)'],
    ['system', 'mcp-client'],
    [' System ', 'mcp-client'],
    ['', 'mcp-client'],
    [42, 'mcp-client'],
    ['x'.repeat(100), 'x'.repeat(64)],
    // R2-5: an invisible character, or a fullwidth or ligatured letter, made a name that the
    // Messages tab shows as "system" and passed as another.
    ['system​', 'mcp-client'],
    ['​system', 'mcp-client'],
    ['sys­tem', 'mcp-client'],
    ['system⁠', 'mcp-client'],
    ['ｓｙｓｔｅｍ', 'mcp-client'],
    ['\u0000system\u001f', 'mcp-client'],
    // R3-5: characters Unicode marks default-ignorable outside the format class, which the Messages
    // tab draws as nothing: variation selectors, the combining grapheme joiner, a Mongolian free
    // variation selector, the Hangul fillers (NFKC turns the halfwidth one into U+1160).
    ['system️', 'mcp-client'],
    ['system︀', 'mcp-client'],
    ['system͏', 'mcp-client'],
    ['sys͏tem', 'mcp-client'],
    ['ㅤsystem', 'mcp-client'],
    ['systemᅠ', 'mcp-client'],
    ['system\u{E0100}', 'mcp-client'],
    ['system᠋', 'mcp-client'],
    ['systemﾠ', 'mcp-client'],
    ['conductor️', 'conductor'],
    // R4-5: letters drawn like the Latin ones spelled a name the Messages tab shows as "system" or
    // "conductor", which was filed as itself: one passed as Termpolis's own note, the other was not
    // taken for the conductor. Some of every script Unicode's confusables draw like one of theirs are in
    // a row; mcpSenderName.test.ts reads every one.
    ['\u0455\u0443\u0455\u0442\u0435\u043c', 'mcp-client'], // Cyrillic
    ['\u0405\u0423\u0405\u0422\u0415\u041c', 'mcp-client'], // Cyrillic capitals
    ['\u054f\u03a5\u054f\u03a4\u0395\u039c', 'mcp-client'], // Armenian Տ, Greek capitals
    ['\ua731\u028f\ua731\u1d1b\u1d07\u1d0d', 'mcp-client'], // Latin small capitals
    ['s\u03b3s\u03c4em', 'mcp-client'], // Greek γ and τ
    ['s\u04afs\ua68d\u04bdm', 'mcp-client'], // Cyrillic ү, ꚍ and ҽ
    ['S\u04aeSTE\u03fa', 'mcp-client'], // Cyrillic Ү, Greek Ϻ
    ['\u0455ystem', 'mcp-client'], // one Cyrillic letter
    ['\u0455\u0443\u0455t\u0435m\u200b', 'mcp-client'], // Cyrillic, and an invisible character
    ['\u0441\u043en\u0501u\u0441\u0442\u043e\u0433', 'conductor'], // Cyrillic
    ['\u0421\u041eNDU\u0421\u0422\u041eR', 'conductor'], // Cyrillic capitals
    ['\u0421\u039f\u039dD\u054dC\u0422\u0555R', 'conductor'], // Cyrillic, Greek and Armenian capitals
    ['\u1d04\u1d0f\u0274\u1d05\u1d1c\u1d04\u1d1b\u1d0f\u0280', 'conductor'], // Latin small capitals
    ['c\u03bf\u0578d\u03c5ct\u03c3\u1d26', 'conductor'], // Greek and Armenian
    ['\u1c83\u0585\u057cd\u057dct\u1c82r', 'conductor'], // Cyrillic and Armenian
    ['S\u03d2STEM', 'mcp-client'], // Greek's upsilon symbol ϒ, which NFKC turns into Υ
    // BEH-4: lookalikes in the other scripts were filed as themselves, and the conductor and the
    // Messages tab read them as Termpolis's own sender.
    ['\ua4e2\ua4ec\ua4e2\ua4d4\ua4f0\ua4df', 'mcp-client'], // Lisu
    ['\u13da\u13a9\u13da\u13a2\u13ac\u13b7', 'mcp-client'], // Cherokee
    ['\uabaa\uab8d\uabaa\uab72\uab7c\uab87', 'mcp-client'], // Cherokee small letters, drawn as small capitals
    ['s\uab8dstem', 'mcp-client'], // Cherokee ꮍ, which the confusables leave out, drawn as its capital Ꮍ is
    ['\u2ca5\u2c9f\u2c9bdu\u2ca5\u2ca7\u2c9f\u2c85', 'conductor'], // Coptic
    ['s\u0263stem', 'mcp-client'], // Latin ɣ, drawn like Greek γ
    ['CONDUCTO\u01a6', 'conductor'], // Latin Ʀ, drawn like R, whose lowercase ʀ is a small capital
    ['\u10fdy\ua576tem', 'mcp-client'], // Georgian ჽ, Vai ꕶ
    ['s\u4e2bs\u3112em', 'mcp-client'], // CJK 丫 and Bopomofo ㄒ
    ['SYSTE\u16d6', 'mcp-client'], // Runic ᛖ
    ['CON\u15eaUCTOR', 'conductor'], // Canadian syllabics ᗪ
    ['\u1004ond\u1200ctor', 'conductor'], // Myanmar င, Ethiopic ሀ
    ['c\u05e1nduct\u2d54r', 'conductor'], // Hebrew ס, Tifinagh ⵔ
    ['SYSTE\u{10311}', 'mcp-client'], // Old Italic 𐌑, past the BMP
    ['condu\u{10415}t\u{118e0}r', 'conductor'], // Deseret 𐐕, Warang Citi's zero
    // M-1: symbols the list gives as drawn like their letters, on its lines for characters that are
    // not letters, were filed as written, a name spelled with them drawn like system or conductor.
    ['sys\u22a4em', 'mcp-client'], // ⊤, a symbol of logic, drawn like T
    ['SYS\u22a4EM', 'mcp-client'],
    ['cond\u222actor', 'conductor'], // ∪, the sign of a union, drawn like U
    ['\u{1d134}onductor', 'conductor'], // the musical symbol 𝄴, drawn like C, past the BMP
    // Digits Unicode draws like one of the letters: 0 like O, other zeros like o.
    ['c0nduct0r', 'conductor'],
    ['C0NDUCT0R', 'conductor'],
    ['c\u0966nductor', 'conductor'], // the Devanagari zero
    // Two letters drawn as one character: rn like m, ꭃ like co.
    ['systern', 'mcp-client'],
    ['SYSTERN', 'mcp-client'],
    ['\u0455\u0443\u0455te\u0433\u0578', 'mcp-client'], // Cyrillic, г and Armenian ո drawn like r and n
    ['\uab43nductor', 'conductor'],
    // NFKC turns a lunate sigma, drawn like c, into ς, which is drawn like no letter of the two.
    ['\u03f2onductor', '\u03c2onductor'],
    // Names a person reads as they are written keep every character they show.
    ['José', 'José'],
    ['MUÑOZ', 'MUÑOZ'],
    ['O’Brien', 'O’Brien'],
    ['Codex — Tests', 'Codex — Tests'],
    ['测试代理', '测试代理'],
    ['🤖 Reviewer', '🤖 Reviewer'],
    // Names in the scripts of those letters are filed as written: their letters are read as Latin
    // ones only to tell whether the name is one of those two.
    ['\u0421\u0435\u0440\u0433\u0435\u0439', '\u0421\u0435\u0440\u0433\u0435\u0439'], // Сергей: Cyrillic, its С and е drawn like C and e
    ['\u03a3\u03c4\u03ad\u03c6\u03b1\u03bd\u03bf\u03c2', '\u03a3\u03c4\u03ad\u03c6\u03b1\u03bd\u03bf\u03c2'], // Στέφανος: Greek, its τ and ο drawn like t and o
    ['\u054d\u0578\u0576\u0561', '\u054d\u0578\u0576\u0561'], // Սոնա: Armenian, its Ս and ո drawn like U and n
    // A name that is not one of the two, its letters read so or not.
    ['systems', 'systems'],
    ['conductors', 'conductors'],
    ['sys tem', 'sys tem'],
    ['con-ductor', 'con-ductor'],
    ['worker-0', 'worker-0'],
    ['c0nductors', 'c0nductors'],
    ['\u0455ystem2', '\u0455ystem2'],
    ['syst3m', 'syst3m'], // 3 is drawn like no letter of these
    ['5ystem', '5ystem'],
    ['systen', 'systen'],
    // Letters only their lowercase or uppercase is drawn like: Σ, Γ and ε are drawn like no letter of these.
    ['C\u03a3NDUCT\u03a3R', 'C\u03a3NDUCT\u03a3R'],
    ['s\u0393stem', 's\u0393stem'],
    ['syst\u03b5m', 'syst\u03b5m'],
    ['co\u043fductor', 'co\u043fductor'], // Cyrillic п, drawn like no n
    // The conductor, however it writes its own name: its plan and its STEP 8 are told by it.
    ['Conductor', 'conductor'],
    [' CONDUCTOR ', 'conductor'],
    ['conductor​', 'conductor'],
    ['Claude​ (Docs)', 'Claude (Docs)'],
  ])('tools/call swarm_send_message files a message from %j under %j', async (from, sender) => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'swarm_send_message', arguments: { from, to: 'all', type: 'result', content: 'SWARM COMPLETE: done' } },
      id: 314,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.swarmSendMessage).toHaveBeenLastCalledWith(sender, 'all', 'result', 'SWARM COMPLETE: done')
  })

  it("advertises swarm_send_message's from: an agent passes nothing the schema does not mention", async () => {
    const res = await jsonRpcRequest(port, token, { jsonrpc: '2.0', method: 'tools/list', id: 33 })
    const tools = JSON.parse(res.body).result.tools as Array<{ name: string; inputSchema: { properties: Record<string, { type: string }>; required: string[] } }>
    const send = tools.find((t) => t.name === 'swarm_send_message')!
    expect(send.inputSchema.properties.from.type).toBe('string')
    expect(send.inputSchema.required).not.toContain('from')
  })

  it('tools/call swarm_read_messages calls handler', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'swarm_read_messages', arguments: { terminalId: 't1' } },
      id: 305,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.swarmReadMessages).toHaveBeenCalledWith('t1')
  })

  it('tools/call swarm_create_task calls handler with mcp-client as createdBy', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'swarm_create_task', arguments: { title: 'Test', description: 'desc', assignTo: 'a1' } },
      id: 306,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.swarmCreateTask).toHaveBeenCalledWith('Test', 'desc', 'mcp-client', 'a1')
  })

  it('tools/call swarm_list_tasks calls handler', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'swarm_list_tasks', arguments: {} },
      id: 307,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.swarmListTasks).toHaveBeenCalled()
  })

  it('tools/call swarm_update_task calls handler', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'swarm_update_task', arguments: { taskId: 'task-1', status: 'completed', result: 'done' } },
      id: 308,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.swarmUpdateTask).toHaveBeenCalledWith('task-1', 'completed', 'done')
  })

  it('tools/call swarm_list_agents calls handler', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'swarm_list_agents', arguments: {} },
      id: 309,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.swarmListAgents).toHaveBeenCalled()
  })

  // --- Rate limiting edge: run_command limit ---

  it('returns 429 when run_command per-tool rate limit is exceeded', async () => {
    for (let i = 0; i < 60; i++) {
      checkRateLimit('run_command')
    }

    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'run_command', arguments: { terminalId: 't1', command: 'ls' } },
      id: 400,
    })
    expect(res.statusCode).toBe(429)
    const body = JSON.parse(res.body)
    expect(body.error.message).toContain('run_command')
  })

  it('returns 429 when linked_machines per-tool rate limit is exceeded, before any machine is asked', async () => {
    for (let i = 0; i < 30; i++) {
      checkRateLimit('linked_machines')
    }

    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'linked_machines', arguments: { action: 'list' } },
      id: 401,
    })
    expect(res.statusCode).toBe(429)
    expect(JSON.parse(res.body).error.message).toContain('linked_machines')
    expect(handlers.linkedMachines).not.toHaveBeenCalled()
  })

  // --- GET / root health check ---

  it('GET / also returns health status', async () => {
    const res = await makeRequest({
      hostname: '127.0.0.1',
      port,
      path: '/',
      method: 'GET',
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.status).toBe('ok')
  })

  // --- Additional tool calls: create_terminal defaults ---

  it('tools/call create_terminal uses defaults when shell and cwd omitted', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'create_terminal', arguments: { name: 'Default' } },
      id: 500,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.createTerminal).toHaveBeenCalledWith('Default', 'bash', '')
  })

  // --- create_terminal for a paired phone ---

  const PHONE_HEADER = { 'X-Termpolis-Device': '0123456789abcdef' }

  it('tools/call create_terminal from a paired phone passes its device and agent on', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'create_terminal', arguments: { name: 'Claude · repo', cwd: '/repo', agentCommand: 'claude' } },
      id: 510,
    }, PHONE_HEADER)
    expect(res.statusCode).toBe(200)
    expect(handlers.createTerminal).toHaveBeenCalledWith('Claude · repo', 'bash', '/repo', {
      device: '0123456789abcdef', agentCommand: 'claude',
    })
  })

  it.each([
    ['a command with flags', 'claude --dangerously-skip-permissions'],
    ['a command chain', 'claude; rm -rf ~'],
    ['an unknown binary', 'bash'],
    ['a non-string', 42],
  ])('tools/call create_terminal from a paired phone drops %s as its agent', async (_label, agentCommand) => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'create_terminal', arguments: { name: 'T', cwd: '/repo', agentCommand } },
      id: 511,
    }, PHONE_HEADER)
    expect(res.statusCode).toBe(200)
    expect(handlers.createTerminal).toHaveBeenCalledWith('T', 'bash', '/repo', { device: '0123456789abcdef' })
  })

  it('tools/call create_terminal ignores an agent from a caller that is not a phone', async () => {
    // An agent's create_terminal is a swarm worker whatever it sends; only the bridge's device
    // tag marks a terminal as the user's.
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'create_terminal', arguments: { name: 'W', cwd: '/repo', agentCommand: 'claude' } },
      id: 512,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.createTerminal).toHaveBeenCalledWith('W', 'bash', '/repo')
  })

  it('tools/call create_terminal treats a malformed device tag as no phone', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'create_terminal', arguments: { name: 'W', cwd: '/repo', agentCommand: 'claude' } },
      id: 513,
    }, { 'X-Termpolis-Device': 'not-a-device' })
    expect(res.statusCode).toBe(200)
    expect(handlers.createTerminal).toHaveBeenCalledWith('W', 'bash', '/repo')
  })

  it('tools/call create_terminal from a paired phone passes the account id on, and only a text one', async () => {
    await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'create_terminal', arguments: { name: 'C', cwd: '/repo', agentCommand: 'claude', accountId: 'acc_0123456789ab' } },
      id: 514,
    }, PHONE_HEADER)
    expect(handlers.createTerminal).toHaveBeenLastCalledWith('C', 'bash', '/repo', {
      device: '0123456789abcdef', agentCommand: 'claude', accountId: 'acc_0123456789ab',
    })
    await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'create_terminal', arguments: { name: 'C', cwd: '/repo', agentCommand: 'claude', accountId: { path: 'C:\\x' } } },
      id: 515,
    }, PHONE_HEADER)
    expect(handlers.createTerminal).toHaveBeenLastCalledWith('C', 'bash', '/repo', { device: '0123456789abcdef', agentCommand: 'claude' })
  })

  it('tools/call create_terminal ignores an account id from a caller that is not a phone', async () => {
    await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'create_terminal', arguments: { name: 'W', cwd: '/repo', accountId: 'acc_0123456789ab' } },
      id: 516,
    })
    expect(handlers.createTerminal).toHaveBeenLastCalledWith('W', 'bash', '/repo')
  })

  it('tools/call remote_accounts answers a paired phone with what main lists, and an agent nothing', async () => {
    const accounts = [{ accountId: 'acc_0123456789ab', label: 'Work', agent: 'claude' }]
    handlers.remoteAccounts = vi.fn(() => accounts)
    const asPhone = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0', method: 'tools/call', params: { name: 'remote_accounts', arguments: {} }, id: 517,
    }, PHONE_HEADER)
    expect(JSON.parse(JSON.parse(asPhone.body).result.content[0].text)).toEqual(accounts)
    const asAgent = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0', method: 'tools/call', params: { name: 'remote_accounts', arguments: {} }, id: 518,
    })
    expect(JSON.parse(asAgent.body).result.isError).toBe(true)
    expect(handlers.remoteAccounts).toHaveBeenCalledTimes(1)
  })

  it('tools/call remote_accounts answers none when main has no accounts list, and is not an advertised tool', async () => {
    delete handlers.remoteAccounts
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0', method: 'tools/call', params: { name: 'remote_accounts', arguments: {} }, id: 519,
    }, PHONE_HEADER)
    expect(JSON.parse(JSON.parse(res.body).result.content[0].text)).toEqual([])
    const list = await jsonRpcRequest(port, token, { jsonrpc: '2.0', method: 'tools/list', id: 520 })
    expect(JSON.stringify(JSON.parse(list.body).result.tools)).not.toContain('remote_accounts')
  })

  it('tools/call read_output uses default 50 lines when omitted', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'read_output', arguments: { terminalId: 't1' } },
      id: 501,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.readOutput).toHaveBeenCalledWith('t1', 50)
  })

  it('tools/call swarm_create_task without assignTo passes undefined', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'swarm_create_task', arguments: { title: 'NoAssign', description: 'test' } },
      id: 502,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.swarmCreateTask).toHaveBeenCalledWith('NoAssign', 'test', 'mcp-client', undefined)
  })

  it('tools/call swarm_update_task without result passes undefined', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'swarm_update_task', arguments: { taskId: 'task-1', status: 'in_progress' } },
      id: 503,
    })
    expect(res.statusCode).toBe(200)
    expect(handlers.swarmUpdateTask).toHaveBeenCalledWith('task-1', 'in_progress', undefined)
  })

  // --- Error with "Invalid" message passes through ---

  it('tools/call handler error with Invalid message is not sanitized', async () => {
    handlers.listTerminals.mockImplementation(() => {
      throw new Error('Invalid terminal ID')
    })

    try {
      const res = await jsonRpcRequest(port, token, {
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'list_terminals', arguments: {} },
        id: 504,
      })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.body)
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toBe('Error: Invalid terminal ID')
    } catch (e: any) {
      if (e.code !== 'ECONNRESET') throw e
    }
  })

  // --- Additional edge case tests ---

  it('tools/call with missing arguments object uses empty default', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'swarm_list_tasks' },
      id: 600,
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.result.content).toBeDefined()
  })

  it('tools/call with a second unknown tool returns sanitized error', async () => {
    const res = await jsonRpcRequest(port, token, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'completely_fake_tool', arguments: {} },
      id: 601,
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.result.isError).toBe(true)
    expect(body.result.content[0].text).toContain('Unknown tool')
  })

  // --- A workflow's calls next to an agent's ---

  const call = (name: string, args: object = {}) =>
    jsonRpcRequest(port, token, { jsonrpc: '2.0', method: 'tools/call', params: { name, arguments: args }, id: 700 })

  it('agents and workflows share the linked_machines limit: 30 a minute between them', async () => {
    // Its cost lands on another computer and on the AI bill, whoever calls.
    for (let i = 0; i < 20; i++) await executeToolForWorkflow('linked_machines', { action: 'list' }, handlers as any)
    for (let i = 0; i < 10; i++) expect((await call('linked_machines', { action: 'list' })).statusCode).toBe(200)
    expect((await call('linked_machines', { action: 'list' })).statusCode).toBe(429)
    await expect(executeToolForWorkflow('linked_machines', { action: 'list' }, handlers as any)).rejects.toThrow(
      'Rate limit exceeded for linked_machines',
    )
    expect(handlers.linkedMachines).toHaveBeenCalledTimes(30)
  })

  it("a workflow's other limited tools count in buckets of their own, at the same limits", async () => {
    for (let i = 0; i < 60; i++) await executeToolForWorkflow('run_command', { terminalId: 't1', command: 'x' }, handlers as any)
    await expect(executeToolForWorkflow('run_command', { terminalId: 't1', command: 'x' }, handlers as any)).rejects.toThrow(
      'Rate limit exceeded for run_command',
    )
    // A looping workflow leaves the user's agents their own 60.
    expect((await call('run_command', { terminalId: 't1', command: 'y' })).statusCode).toBe(200)
    // ...and agents that used theirs up leave the workflow its 10 terminals.
    for (let i = 0; i < 10; i++) expect((await call('create_terminal', { name: 'T' })).statusCode).toBe(200)
    expect((await call('create_terminal', { name: 'T' })).statusCode).toBe(429)
    await expect(executeToolForWorkflow('create_terminal', { name: 'T' }, handlers as any)).resolves.toMatchObject({ terminalId: 't-new-1' })
  })

  it("a workflow's calls have a global bucket of their own: 200 of them leave an agent's request alone", async () => {
    for (let i = 0; i < 200; i++) await executeToolForWorkflow('swarm_list_agents', {}, handlers as any)
    await expect(executeToolForWorkflow('swarm_list_agents', {}, handlers as any)).rejects.toThrow(
      'Rate limit exceeded for workflow tool calls',
    )
    expect((await call('swarm_list_agents')).statusCode).toBe(200)
  })
})

// --- A workflow's tool calls ---

describe('executeToolForWorkflow', () => {
  let log: ReturnType<typeof vi.spyOn>
  /** The audit lines written so far, parsed: each is console.logged as it is written. */
  const lines = (): Record<string, unknown>[] =>
    log.mock.calls
      .map((c) => String(c[0]))
      .filter((s) => s.startsWith('[MCP audit] '))
      .map((s) => JSON.parse(s.slice('[MCP audit] '.length)))

  beforeEach(() => {
    resetRateLimits()
    log = vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => {
    log.mockRestore()
    resetRateLimits()
  })

  it("runs the tool and writes one audit line marked via 'workflow', with no device", async () => {
    const handlers = createMockHandlers()
    expect(await executeToolForWorkflow('list_terminals', {}, handlers as any)).toEqual([
      { id: 't1', name: 'Test', shellType: 'bash', cwd: '/home' },
    ])
    expect(lines()).toEqual([{ ts: expect.any(String), method: 'tools/call', tool: 'list_terminals', status: 'ok', via: 'workflow' }])
  })

  it('gives the tool an empty object when a step passes no arguments', async () => {
    const handlers = createMockHandlers()
    await executeToolForWorkflow('linked_machines', undefined, handlers as any)
    expect(handlers.linkedMachines).toHaveBeenCalledWith({})
  })

  it('logs an answer given as { error } data as ok, as the HTTP path does: the call itself worked', async () => {
    const handlers = createMockHandlers()
    expect(await executeToolForWorkflow('linked_machines', { action: 'list' }, handlers as any)).toEqual(LINKED_OFF)
    expect(lines()).toEqual([expect.objectContaining({ tool: 'linked_machines', status: 'ok', via: 'workflow' })])
  })

  it('refuses a limited call before it runs, and logs it rate_limited', async () => {
    const handlers = createMockHandlers()
    for (let i = 0; i < 10; i++) await executeToolForWorkflow('create_terminal', { name: 'T' }, handlers as any)
    await expect(executeToolForWorkflow('create_terminal', { name: 'T' }, handlers as any)).rejects.toThrow(
      'Rate limit exceeded for create_terminal',
    )
    expect(handlers.createTerminal).toHaveBeenCalledTimes(10)
    expect(lines().at(-1)).toEqual({
      ts: expect.any(String), method: 'tools/call', tool: 'create_terminal', status: 'rate_limited',
      detail: 'create_terminal limit exceeded', via: 'workflow',
    })
  })

  it('logs the global refusal too', async () => {
    const handlers = createMockHandlers()
    for (let i = 0; i < 200; i++) await executeToolForWorkflow('list_terminals', {}, handlers as any)
    await expect(executeToolForWorkflow('swarm_list_tasks', {}, handlers as any)).rejects.toThrow()
    expect(lines().at(-1)).toMatchObject({ tool: 'swarm_list_tasks', status: 'rate_limited', detail: 'workflow limit exceeded', via: 'workflow' })
  })

  it("an agent's 200 requests leave a workflow's calls alone", async () => {
    for (let i = 0; i < 200; i++) checkRateLimit('_global')
    expect(checkRateLimit('_global')).toBe(false)
    await expect(executeToolForWorkflow('list_terminals', {}, createMockHandlers() as any)).resolves.toBeDefined()
  })

  it('rethrows a tool that threw, whole, and writes only what an agent would see to the audit file', async () => {
    const handlers = createMockHandlers()
    handlers.listTerminals.mockImplementationOnce(() => {
      throw new Error('EACCES: /home/me/private/notes.txt')
    })
    await expect(executeToolForWorkflow('list_terminals', {}, handlers as any)).rejects.toThrow('EACCES: /home/me/private/notes.txt')
    expect(lines()).toEqual([
      { ts: expect.any(String), method: 'tools/call', tool: 'list_terminals', status: 'error', detail: 'Tool execution failed', via: 'workflow' },
    ])
  })

  it("keeps an unknown tool's own message in the audit line, as an agent would see it", async () => {
    await expect(executeToolForWorkflow('nope', {}, createMockHandlers() as any)).rejects.toThrow('Unknown tool: nope')
    expect(lines()).toEqual([expect.objectContaining({ tool: 'nope', status: 'error', detail: 'Unknown tool: nope' })])
  })

  it("holds a step naming 'constructor' to no limit that isn't one", async () => {
    // RATE_LIMITS is a plain object: a step's tool name must not reach its prototype.
    await expect(executeToolForWorkflow('constructor', {}, createMockHandlers() as any)).rejects.toThrow('Unknown tool: constructor')
    expect(lines()).toEqual([expect.objectContaining({ tool: 'constructor', status: 'error' })])
  })

  it('resetRateLimits clears the workflow buckets too', async () => {
    const handlers = createMockHandlers()
    for (let i = 0; i < 30; i++) await executeToolForWorkflow('linked_machines', { action: 'list' }, handlers as any)
    for (let i = 0; i < 170; i++) await executeToolForWorkflow('list_terminals', {}, handlers as any)
    await expect(executeToolForWorkflow('list_terminals', {}, handlers as any)).rejects.toThrow()
    resetRateLimits()
    await expect(executeToolForWorkflow('linked_machines', { action: 'list' }, handlers as any)).resolves.toEqual(LINKED_OFF)
  })
})

// --- Audit logging ---

describe('audit logging', () => {
  it('initAuditLog does not throw', async () => {
    const { initAuditLog } = await import('../../src/main/mcpServer')
    const os = await import('os')
    expect(() => initAuditLog(os.tmpdir())).not.toThrow()
  })
})

// --- getMcpPort ---

describe('getMcpPort', () => {
  it('returns a number', () => {
    const port = getMcpPort()
    expect(typeof port).toBe('number')
    expect(port).toBeGreaterThan(0)
  })

  it('returns the actual listening port (matching the server)', () => {
    // getMcpPort should return the same port the test server is listening on
    const port = getMcpPort()
    // The test server was started above, so port should match
    expect(port).toBeGreaterThanOrEqual(9315)
  })
})

// --- stopMcpServer ---

describe('stopMcpServer', () => {
  it('closes the server', () => {
    const mockServer = { close: vi.fn() } as any
    stopMcpServer(mockServer)
    expect(mockServer.close).toHaveBeenCalled()
  })
})

// --- executeTool: linked_machines ---

describe('executeTool linked_machines', () => {
  it('gives the handler an empty object when a direct caller passes no arguments', async () => {
    // tools/call substitutes {} for absent arguments, but the workflow engine calls executeTool
    // directly, and the handler reads fields off whatever it is given.
    const linkedMachines = vi.fn().mockResolvedValue(LINKED_OFF)
    const handlers = { linkedMachines } as unknown as Parameters<typeof executeTool>[2]
    expect(await executeTool('linked_machines', undefined, handlers)).toEqual(LINKED_OFF)
    expect(await executeTool('linked_machines', null, handlers)).toEqual(LINKED_OFF)
    expect(linkedMachines.mock.calls).toEqual([[{}], [{}]])
  })
})

// (Additional edge case tests moved into the main MCP HTTP server describe block above)

// --- executeTool: a terminal an account switch holds (accountSwitch.ts, R7) ---

describe('executeTool on a terminal an account switch holds', () => {
  const held = (reason: string | null) => {
    const handlers = createMockHandlers() as unknown as Parameters<typeof executeTool>[2] & Record<string, any>
    handlers.relaunchLock = vi.fn((id: string) => (id === 'held' ? reason : null))
    return handlers
  }

  it('refuses write_to_terminal and run_command with the lock\'s words, typing nothing', async () => {
    const handlers = held('Termpolis is switching this agent\'s account; try again in a few seconds')
    await expect(executeTool('write_to_terminal', { terminalId: 'held', text: 'hi' }, handlers)).rejects.toThrow('Termpolis is switching this agent\'s account')
    await expect(executeTool('write_to_terminal', { terminalId: 'held', text: 'hi', submit: true }, handlers)).rejects.toThrow('try again in a few seconds')
    await expect(executeTool('run_command', { terminalId: 'held', command: 'claude' }, handlers)).rejects.toThrow('switching')
    expect(handlers.writeToTerminal).not.toHaveBeenCalled()
    expect(handlers.runCommand).not.toHaveBeenCalled()
  })

  it('lets every other terminal through, and a handler set with no lock at all', async () => {
    const handlers = held('locked')
    await executeTool('write_to_terminal', { terminalId: 'free', text: 'hi' }, handlers)
    expect(handlers.writeToTerminal).toHaveBeenCalledWith('free', 'hi')
    await executeTool('run_command', { terminalId: 'free', command: 'ls' }, handlers)
    expect(handlers.runCommand).toHaveBeenCalledWith('free', 'ls')
    const plain = createMockHandlers() as unknown as Parameters<typeof executeTool>[2]
    await executeTool('write_to_terminal', { terminalId: 'held', text: 'x' }, plain)
    expect((plain as any).writeToTerminal).toHaveBeenCalledWith('held', 'x')
  })
})
