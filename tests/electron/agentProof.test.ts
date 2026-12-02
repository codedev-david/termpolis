// HOLD-C R7 H7-5, R8 H8-1, H8-3, H8-7: proof of who holds a terminal's input. The agent's Termpolis MCP adapter posts the
// TERMPOLIS_TERMINAL_ID it inherited, that spawn's random value (TERMPOLIS_TERMINAL_SPAWN) and its parent's pid (stdio-adapter.cjs
// announceAgent); the app's MCP server takes it from a local key only (POST /mcp/agent); main keeps it as a claim only where the OS shows
// the pid as that terminal's (agentProof.ts announceClaim), and ends it at the next verified prompt, at close, and at any answer that shows
// it gone. The gate counts a pid only where both of its bracketing answers name the same single proven holder (provenHolder).
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import * as http from 'http'
import { spawn } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import type { InputHolder, PsRow } from '../../src/main/shellAlone'

vi.mock('electron', () => ({ app: { getPath: () => '/fake' } }))

const {
  AGENT_CLAIMS_MAX, TERMINAL_SPAWN_ENV, acceptedSeen, announceClaim, baselineReady, clearAgentProof, launchClaim, observeHolder, promptSeen, proofToken,
  proofView, provenHolder, registerSpawn, spawnMatches,
} = await import('../../src/main/agentProof')
const { getMcpAuthToken, resetRateLimits, startMcpServer, awaitMcpPortBound, _resetPortStateForTest, checkRateLimit } = await import('../../src/main/mcpServer')
const { getMcpBridgeKey, issueMcpSession } = await import('../../src/main/mcpLinkedWindow')

const SHELL = 100
const AGENT = 4242
const T0 = 'Sun Nov 29 09:00:00 2026'
const T1 = 'Sun Nov 29 10:04:05 2026'
const T2 = 'Sun Nov 29 11:30:00 2026'

const row = (pid: number, ppid: number, pgid: number, start: string | undefined, comm = 'node'): PsRow =>
  ({ pid, ppid, pgid, tpgid: 0, ...(start !== undefined ? { start } : {}), comm })

/** A Unix answer: the rows on the terminal's tty and its foreground group. */
function unix(fg: number, rows: PsRow[], extra: Partial<InputHolder> = {}): InputHolder {
  return { shell: false, leader: fg, child: rows.some((r) => r.pid === fg && r.ppid === SHELL), fg, rows, ...extra } as InputHolder
}
const shellRow = row(SHELL, 1, SHELL, T0, 'bash')
const agentRow = (start = T1, pid = AGENT): PsRow => row(pid, SHELL, pid, start)

/** A Windows answer: the pids on the console, `own` of them the shell's own. */
const con = (pids: number[], own = 1): InputHolder => (pids.length <= own ? { shell: true, pids, own } : { shell: false, pids, own })

describe('agentProof: a terminal\'s spawn value (H8-3 (a))', () => {
  beforeEach(() => { clearAgentProof('a'); clearAgentProof('b') })

  it(`matches only the value the terminal's shell was spawned with, as ${TERMINAL_SPAWN_ENV}`, () => {
    registerSpawn('a', 'v-a')
    expect(spawnMatches('a', 'v-a')).toBe(true)
    expect(spawnMatches('a', 'v-b')).toBe(false)
    expect(spawnMatches('a', '')).toBe(false)
    expect(spawnMatches('a', 7)).toBe(false)
    expect(spawnMatches('b', 'v-a')).toBe(false)
    expect(TERMINAL_SPAWN_ENV).toBe('TERMPOLIS_TERMINAL_SPAWN')
  })

  it('wrong per-spawn value: a terminal respawned under the same id takes only its new value', () => {
    registerSpawn('a', 'old')
    registerSpawn('a', 'new')
    expect(spawnMatches('a', 'old')).toBe(false)
    expect(spawnMatches('a', 'new')).toBe(true)
  })

  it('a terminal never spawned here matches no value and keeps nothing, and close forgets one', () => {
    proofToken('a')
    promptSeen('a')
    acceptedSeen('a')
    expect(spawnMatches('a', 'x')).toBe(false)
    expect(proofToken('a')).toEqual({ epoch: -1, accepted: false })
    const h = unix(AGENT, [shellRow, agentRow()])
    expect(launchClaim('a', proofToken('a'), h)).toBe(false)
    expect(announceClaim('a', proofToken('a'), h, SHELL, AGENT)).toBe(false)
    expect(proofView('a')).toEqual({ claims: [], baseline: null })
    registerSpawn('a', 'v')
    clearAgentProof('a')
    expect(spawnMatches('a', 'v')).toBe(false)
    expect(proofView('a')).toEqual({ claims: [], baseline: null })
  })
})

describe('agentProof: macOS and Linux claims (H8-1, H8-3 (b)-(d))', () => {
  beforeEach(() => {
    clearAgentProof('a')
    registerSpawn('a', 'v')
  })

  it('keeps an announce of a descendant of the shell, with its start time, and proves it holding the foreground', () => {
    const h = unix(AGENT, [shellRow, agentRow()])
    expect(announceClaim('a', proofToken('a'), h, SHELL, AGENT)).toBe(true)
    expect(proofView('a').claims).toEqual([{ pid: AGENT, start: T1 }])
    expect(provenHolder(h, proofView('a'))).toBe(AGENT)
  })

  it('keeps a grandchild of the shell (a wrapper between them), and refuses a pid that is not the shell\'s', () => {
    const wrapped = unix(200, [shellRow, row(200, SHELL, 200, T1, 'sh'), row(AGENT, 200, 200, T1)])
    expect(announceClaim('a', proofToken('a'), wrapped, SHELL, AGENT)).toBe(true)
    clearAgentProof('a')
    registerSpawn('a', 'v')
    const other = unix(AGENT, [shellRow, row(AGENT, 999, AGENT, T1)])
    expect(announceClaim('a', proofToken('a'), other, SHELL, AGENT)).toBe(false)
    expect(announceClaim('a', proofToken('a'), unix(AGENT, [shellRow]), SHELL, AGENT)).toBe(false)
    expect(announceClaim('a', proofToken('a'), unix(AGENT, [shellRow, agentRow(undefined as unknown as string)].map((r) => (r.pid === AGENT ? row(AGENT, SHELL, AGENT, undefined) : r))), SHELL, AGENT)).toBe(false)
    expect(proofView('a').claims).toEqual([])
  })

  it('refuses the shell itself, a bad pid, no answer, and a terminal not spawned here', () => {
    const h = unix(AGENT, [shellRow, agentRow()])
    expect(announceClaim('a', proofToken('a'), h, SHELL, SHELL)).toBe(false)
    for (const pid of [0, -1, 1.5, Number.NaN, 2 ** 60]) expect(announceClaim('a', proofToken('a'), h, SHELL, pid)).toBe(false)
    expect(announceClaim('a', proofToken('a'), null, SHELL, AGENT)).toBe(false)
    expect(announceClaim('none', { epoch: 0, accepted: false }, h, SHELL, AGENT)).toBe(false)
  })

  it('stale claim after a prompt: an announce asked before a verified prompt is not kept, and a prompt ends every claim', () => {
    const h = unix(AGENT, [shellRow, agentRow()])
    const before = proofToken('a')
    promptSeen('a')
    expect(announceClaim('a', before, h, SHELL, AGENT)).toBe(false)
    expect(announceClaim('a', proofToken('a'), h, SHELL, AGENT)).toBe(true)
    promptSeen('a')
    expect(proofView('a').claims).toEqual([])
    expect(provenHolder(h, proofView('a'))).toBeNull()
  })

  it('pid reuse via forged identity: a later process given the agent\'s pid (another start time) is not it, and ends the claim', () => {
    expect(announceClaim('a', proofToken('a'), unix(AGENT, [shellRow, agentRow(T1)]), SHELL, AGENT)).toBe(true)
    const reused = unix(AGENT, [shellRow, agentRow(T2)])
    expect(provenHolder(reused, proofView('a'))).toBeNull()
    observeHolder('a', proofToken('a'), reused, SHELL)
    expect(proofView('a').claims).toEqual([])
    // The claimed process back with its own start: the claim is gone, so it stays unproven.
    expect(provenHolder(unix(AGENT, [shellRow, agentRow(T1)]), proofView('a'))).toBeNull()
  })

  it('an answer without the claimed pid ends the claim; an answer that shows it keeps it', () => {
    announceClaim('a', proofToken('a'), unix(AGENT, [shellRow, agentRow()]), SHELL, AGENT)
    observeHolder('a', proofToken('a'), unix(AGENT, [shellRow, agentRow()]), SHELL)
    expect(proofView('a').claims).toHaveLength(1)
    observeHolder('a', proofToken('a'), null, SHELL)
    observeHolder('none', proofToken('a'), { shell: true }, SHELL)
    observeHolder('a', proofToken('a'), { shell: true }, SHELL)
    expect(proofView('a').claims).toHaveLength(1)
    observeHolder('a', proofToken('a'), { shell: true, rows: [shellRow] }, SHELL)
    expect(proofView('a').claims).toEqual([])
  })

  it('foreground-ambiguity: another process in the foreground group, neither the agent\'s ancestor nor its descendant, refuses', () => {
    announceClaim('a', proofToken('a'), unix(AGENT, [shellRow, agentRow()]), SHELL, AGENT)
    // A pager in the agent's group (a pipeline `agent | less`): both can read the input.
    const piped = unix(AGENT, [shellRow, agentRow(), row(300, SHELL, AGENT, T1, 'less')])
    expect(provenHolder(piped, proofView('a'))).toBeNull()
    // The agent's own child in its group (a tool it runs) is the agent's.
    const child = unix(AGENT, [shellRow, agentRow(), row(301, AGENT, AGENT, T2, 'git')])
    expect(provenHolder(child, proofView('a'))).toBe(AGENT)
    // Its wrapper parent leading the group: the agent's ancestor.
    const wrapper = unix(200, [shellRow, row(200, SHELL, 200, T1, 'sh'), row(AGENT, 200, 200, T1)])
    expect(provenHolder(wrapper, proofView('a'))).toBe(AGENT)
  })

  it('foreground-ambiguity: the agent backgrounded (another group in the foreground), or two proven pids in the group, refuses', () => {
    announceClaim('a', proofToken('a'), unix(AGENT, [shellRow, agentRow(), row(500, SHELL, 500, T1)]), SHELL, AGENT)
    announceClaim('a', proofToken('a'), unix(AGENT, [shellRow, agentRow(), row(500, SHELL, 500, T1)]), SHELL, 500)
    expect(provenHolder(unix(600, [shellRow, agentRow(), row(500, SHELL, 500, T1), row(600, SHELL, 600, T2, 'vim')]), proofView('a'))).toBeNull()
    const both = unix(AGENT, [shellRow, agentRow(), row(500, SHELL, AGENT, T1)])
    expect(provenHolder(both, proofView('a'))).toBeNull()
    expect(provenHolder({ ...unix(AGENT, [shellRow, agentRow()]), fg: undefined } as InputHolder, proofView('a'))).toBeNull()
  })

  it('no proof, no answer, the shell holding it: no holder', () => {
    const h = unix(AGENT, [shellRow, agentRow()])
    expect(provenHolder(h, proofView('a'))).toBeNull()
    expect(provenHolder(h, null)).toBeNull()
    expect(provenHolder(null, proofView('a'))).toBeNull()
    expect(provenHolder({ shell: true, rows: [shellRow] }, { claims: [{ pid: AGENT, start: T1 }], baseline: null })).toBeNull()
  })

  it(`keeps the last ${AGENT_CLAIMS_MAX} claims, once each, newest last, and hands out a copy`, () => {
    const pids = [11, 12, 13, 14, 15, 12]
    const rows = [shellRow, ...[11, 12, 13, 14, 15].map((p) => row(p, SHELL, p, T1))]
    for (const p of pids) announceClaim('a', proofToken('a'), unix(p, rows), SHELL, p)
    expect(proofView('a').claims.map((c) => c.pid)).toEqual([13, 14, 15, 12])
    proofView('a').claims.push({ pid: 1 })
    expect(proofView('a').claims).toHaveLength(AGENT_CLAIMS_MAX)
  })

  it('launch: the shell\'s child leading the foreground after the launch Enter, before any prompt (H8-2)', () => {
    const h = unix(AGENT, [shellRow, agentRow()])
    expect(launchClaim('a', proofToken('a'), h)).toBe(true)
    expect(proofView('a').claims).toEqual([{ pid: AGENT, start: T1 }])
    clearAgentProof('a')
    registerSpawn('a', 'v')
    const before = proofToken('a')
    promptSeen('a')
    expect(launchClaim('a', before, h)).toBe(false)
    expect(launchClaim('a', proofToken('a'), { ...h, child: false } as InputHolder)).toBe(false)
    expect(launchClaim('a', proofToken('a'), { ...h, leader: undefined } as InputHolder)).toBe(false)
    expect(launchClaim('a', proofToken('a'), { shell: true, rows: [shellRow] })).toBe(false)
    expect(launchClaim('a', proofToken('a'), { shell: false, pids: [SHELL, AGENT], own: 1 })).toBe(false)
    expect(launchClaim('a', proofToken('a'), unix(AGENT, [shellRow, row(AGENT, SHELL, AGENT, undefined)]))).toBe(false)
    expect(launchClaim('a', proofToken('a'), unix(AGENT, [shellRow]))).toBe(false)
    expect(launchClaim('a', proofToken('a'), null)).toBe(false)
    expect(launchClaim('none', proofToken('none'), h)).toBe(false)
    expect(proofView('a').claims).toEqual([])
  })

  it('an answer that says the shell holds the input proves no claim, even a live one in the shell\'s own group', () => {
    announceClaim('a', proofToken('a'), unix(AGENT, [shellRow, agentRow()]), SHELL, AGENT)
    // The agent's row in the shell's group, the shell in the foreground: the OS says the shell, and the shell is never the agent.
    const atShell = unix(SHELL, [shellRow, row(AGENT, SHELL, SHELL, T1)], { shell: true })
    expect(provenHolder(atShell, proofView('a'))).toBeNull()
    expect(provenHolder({ ...atShell, shell: false } as InputHolder, proofView('a'))).toBe(AGENT)
  })

  it('the agent\'s own child leading another group in the foreground: the agent is not in that group, so it is not proven', () => {
    announceClaim('a', proofToken('a'), unix(AGENT, [shellRow, agentRow()]), SHELL, AGENT)
    // A tool the agent started in a group of its own (job control), holding the input: its parent's claim proves nothing there.
    const toolFg = unix(500, [shellRow, agentRow(), row(500, AGENT, 500, T2, 'vim')])
    expect(provenHolder(toolFg, proofView('a'))).toBeNull()
  })

  it('two live claims in the foreground group, the agent and its own child: neither is the one proven pid', () => {
    const rows = [shellRow, agentRow(), row(4300, AGENT, AGENT, T2)]
    expect(announceClaim('a', proofToken('a'), unix(AGENT, rows), SHELL, AGENT)).toBe(true)
    expect(announceClaim('a', proofToken('a'), unix(AGENT, rows), SHELL, 4300)).toBe(true)
    expect(provenHolder(unix(AGENT, rows), proofView('a'))).toBeNull()
  })
})

describe('agentProof: Windows claims against the console baseline (H8-7)', () => {
  /** The shell at a new prompt, alone on its console there, and a line accepted at it: the baseline stands. */
  function atPrompt(alone: InputHolder = con([SHELL])): void {
    promptSeen('w')
    observeHolder('w', proofToken('w'), alone, SHELL)
    acceptedSeen('w')
  }
  beforeEach(() => {
    clearAgentProof('w')
    registerSpawn('w', 'v')
  })

  it('a baseline with the shell alone, then the agent on the console and announced: proven while the console shows it', () => {
    atPrompt()
    expect(proofView('w').baseline).toEqual([SHELL])
    const running = con([SHELL, 300, AGENT])
    expect(announceClaim('w', proofToken('w'), running, SHELL, AGENT)).toBe(true)
    expect(provenHolder(running, proofView('w'))).toBe(AGENT)
    // The agent's MCP child gone since: what is left was there at the announce.
    expect(provenHolder(con([SHELL, AGENT]), proofView('w'))).toBe(AGENT)
  })

  it('no baseline: no line accepted at the prompt, or no answer there, refuses the announce', () => {
    promptSeen('w')
    observeHolder('w', proofToken('w'), con([SHELL]), SHELL)
    expect(proofView('w').baseline).toBeNull()
    expect(announceClaim('w', proofToken('w'), con([SHELL, AGENT]), SHELL, AGENT)).toBe(false)
    promptSeen('w')
    acceptedSeen('w')
    expect(announceClaim('w', proofToken('w'), con([SHELL, AGENT]), SHELL, AGENT)).toBe(false)
    expect(provenHolder(con([SHELL, AGENT]), { claims: [{ pid: AGENT, snapshot: [SHELL, AGENT] }], baseline: null })).toBeNull()
  })

  it('baseline not alone: an answer with more than the shell on the console at the prompt is no baseline', () => {
    atPrompt(con([SHELL, 777]))
    expect(proofView('w').baseline).toBeNull()
    expect(announceClaim('w', proofToken('w'), con([SHELL, 777, AGENT]), SHELL, AGENT)).toBe(false)
    // Without the shell in it, or asked once a line was accepted, or at an earlier prompt: no baseline either.
    atPrompt(con([555]))
    expect(proofView('w').baseline).toBeNull()
    promptSeen('w')
    acceptedSeen('w')
    observeHolder('w', proofToken('w'), con([SHELL]), SHELL)
    expect(proofView('w').baseline).toBeNull()
    const old = proofToken('w')
    promptSeen('w')
    observeHolder('w', old, con([SHELL]), SHELL)
    acceptedSeen('w')
    expect(proofView('w').baseline).toBeNull()
    // The shell's own helper beside it counts as alone where the shell's own count says so.
    atPrompt(con([SHELL, 101], 2))
    expect(proofView('w').baseline).toEqual([SHELL, 101])
  })

  // Windows soak 46323573837 (b87d5baa): a launch typed its agent before the prompt's one console read came back, so the read showed the
  // agent there and no baseline was ever kept: every announce got 409. A launch now waits for this before it types (H8-7 (e)).
  it('baselineReady: true only once the current prompt has its baseline and no line was accepted there yet', () => {
    expect(baselineReady('w')).toBe(false)
    promptSeen('w')
    expect(baselineReady('w')).toBe(false)
    observeHolder('w', proofToken('w'), con([SHELL, 777]), SHELL)
    expect(baselineReady('w')).toBe(false)
    observeHolder('w', proofToken('w'), con([SHELL]), SHELL)
    expect(baselineReady('w')).toBe(true)
    // A line taken there: what it starts is on the console, and the next line needs the next prompt's reading.
    acceptedSeen('w')
    expect(baselineReady('w')).toBe(false)
    promptSeen('w')
    expect(baselineReady('w')).toBe(false)
    expect(baselineReady('no-such-terminal')).toBe(false)
  })

  it('pid joined after announce: a process on the console since the announce, still there, refuses', () => {
    atPrompt()
    announceClaim('w', proofToken('w'), con([SHELL, AGENT]), SHELL, AGENT)
    expect(provenHolder(con([SHELL, AGENT, 888]), proofView('w'))).toBeNull()
    expect(provenHolder(con([SHELL, AGENT]), proofView('w'))).toBe(AGENT)
  })

  it('announced pid missing: an answer without it ends the claim, and the pid back later is not proven', () => {
    atPrompt()
    announceClaim('w', proofToken('w'), con([SHELL, AGENT]), SHELL, AGENT)
    expect(provenHolder(con([SHELL, 300]), proofView('w'))).toBeNull()
    observeHolder('w', proofToken('w'), con([SHELL, 300]), SHELL)
    expect(proofView('w').claims).toEqual([])
    expect(provenHolder(con([SHELL, AGENT]), proofView('w'))).toBeNull()
  })

  it('refuses a pid already in the baseline, one not on the console, and an answer asked before the prompt', () => {
    atPrompt(con([SHELL, 101], 2))
    expect(announceClaim('w', proofToken('w'), con([SHELL, 101, AGENT], 2), SHELL, 101)).toBe(false)
    expect(announceClaim('w', proofToken('w'), con([SHELL, 101, 300], 2), SHELL, AGENT)).toBe(false)
    expect(announceClaim('w', proofToken('w'), { shell: false } as InputHolder, SHELL, AGENT)).toBe(false)
    const before = proofToken('w')
    atPrompt()
    expect(announceClaim('w', before, con([SHELL, AGENT]), SHELL, AGENT)).toBe(false)
  })

  // The blind review of mutant proof-13 (HOLD-C R8): the refusal of the shell's own pid by name stands on its own, not only through a
  // baseline that holds it. terminalManager hands both calls the pty's pid (pinned in terminalManager.test.ts), so there the two agree.
  it("refuses the announce's shell pid by name even where the baseline was weighed against another, and names no holder", () => {
    atPrompt()
    expect(proofView('w').baseline).toEqual([SHELL])
    const answer = con([SHELL, AGENT])
    expect(announceClaim('w', proofToken('w'), answer, AGENT, AGENT)).toBe(false)
    expect(proofView('w').claims).toEqual([])
    expect(provenHolder(answer, proofView('w'))).toBeNull()
  })

  it('a prompt ends the claims and the baseline; two claims on the console at once refuse', () => {
    atPrompt()
    announceClaim('w', proofToken('w'), con([SHELL, AGENT]), SHELL, AGENT)
    announceClaim('w', proofToken('w'), con([SHELL, AGENT, 900]), SHELL, 900)
    expect(provenHolder(con([SHELL, AGENT, 900]), proofView('w'))).toBeNull()
    promptSeen('w')
    expect(proofView('w')).toEqual({ claims: [], baseline: null })
  })

  it('no console answer, or a claim without its snapshot (a Unix one), proves nothing', () => {
    atPrompt()
    expect(provenHolder({ shell: false } as InputHolder, { claims: [{ pid: AGENT, snapshot: [SHELL, AGENT] }], baseline: [SHELL] })).toBeNull()
    expect(provenHolder(con([SHELL, AGENT]), { claims: [{ pid: AGENT, start: T1 }], baseline: [SHELL] })).toBeNull()
    expect(provenHolder(con([SHELL]), { claims: [{ pid: AGENT, snapshot: [SHELL, AGENT] }], baseline: [SHELL] })).toBeNull()
  })

  it('an answer asked at an earlier prompt, no line accepted there, is no baseline for the current one', () => {
    promptSeen('w')
    const old = proofToken('w')
    promptSeen('w')
    observeHolder('w', old, con([SHELL]), SHELL)
    expect(baselineReady('w')).toBe(false)
    observeHolder('w', proofToken('w'), con([SHELL]), SHELL)
    expect(baselineReady('w')).toBe(true)
  })

  it('an answer that says the shell but counts more on the console than the shell\'s own is no baseline: the count decides', () => {
    promptSeen('w')
    observeHolder('w', proofToken('w'), { shell: true, pids: [SHELL, 555], own: 1 }, SHELL)
    expect(baselineReady('w')).toBe(false)
  })

  it('an answer that says the shell holds the console proves no claim, even one whose pids all check out', () => {
    const view = { claims: [{ pid: AGENT, snapshot: [SHELL, AGENT] }], baseline: [SHELL] }
    expect(provenHolder({ shell: true, pids: [SHELL, AGENT], own: 2 }, view)).toBeNull()
    expect(provenHolder({ shell: false, pids: [SHELL, AGENT], own: 1 }, view)).toBe(AGENT)
  })

  it('two claims live on the console, both announces seeing both: neither is the one proven pid, whichever was announced first', () => {
    atPrompt()
    expect(announceClaim('w', proofToken('w'), con([SHELL, AGENT, 900]), SHELL, 900)).toBe(true)
    expect(announceClaim('w', proofToken('w'), con([SHELL, AGENT, 900]), SHELL, AGENT)).toBe(true)
    expect(provenHolder(con([SHELL, AGENT, 900]), proofView('w'))).toBeNull()
  })

  it('a baseline pid away at the announce and back since is the baseline\'s, not a process that joined', () => {
    const view = { claims: [{ pid: AGENT, snapshot: [SHELL, AGENT] }], baseline: [SHELL, 77] }
    expect(provenHolder(con([SHELL, 77, AGENT], 2), view)).toBe(AGENT)
    expect(provenHolder(con([SHELL, 78, AGENT], 2), view)).toBeNull()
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
  const noted: Array<[string, string, number]> = []
  const handlers = {
    noteAgent: async (terminal: string, spawnValue: string, pid: number): Promise<'ok' | 'no-terminal' | 'unproven'> => {
      if (pid === 666) throw new Error('boom')
      if (terminal !== 't1' || spawnValue !== 'v1') return 'no-terminal'
      if (pid === 777) return 'unproven'
      noted.push([terminal, spawnValue, pid])
      return 'ok'
    },
  }
  let server: http.Server
  let port: number
  const key = getMcpAuthToken()
  const note = (terminal: unknown, spawnValue: unknown, pid: unknown): string => JSON.stringify({ terminal, spawn: spawnValue, pid })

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

  it('notes the terminal, spawn value and pid on the file\'s key or an adapter\'s session key', async () => {
    expect(await post(port, key, note('t1', 'v1', 4242))).toEqual({ status: 200, body: '{"ok":true}' })
    expect(await post(port, issueMcpSession(), note('t1', 'v1', 4343))).toMatchObject({ status: 200 })
    expect(noted).toEqual([['t1', 'v1', 4242], ['t1', 'v1', 4343]])
  })

  it('takes nothing from the bridge, which speaks for a phone, or from no key', async () => {
    expect(await post(port, getMcpBridgeKey(), note('t1', 'v1', 1))).toMatchObject({ status: 403 })
    expect(await post(port, 'f'.repeat(64), note('t1', 'v1', 1))).toMatchObject({ status: 401 })
    expect(noted).toEqual([])
  })

  it.each([
    ['no JSON', 'not json'],
    ['no terminal', JSON.stringify({ spawn: 'v1', pid: 5 })],
    ['an empty terminal', note('', 'v1', 5)],
    ['a terminal that is no string', note(3, 'v1', 5)],
    ['no spawn value', JSON.stringify({ terminal: 't1', pid: 5 })],
    ['an empty spawn value', note('t1', '', 5)],
    ['a spawn value that is no string', note('t1', 5, 5)],
    ['a pid as a string', note('t1', 'v1', '5')],
    ['pid 0', note('t1', 'v1', 0)],
    ['a fractional pid', note('t1', 'v1', 1.5)],
    ['an unsafe pid', note('t1', 'v1', 2 ** 60)],
    ['null', 'null'],
  ])('refuses %s (400)', async (_label, body) => {
    expect(await post(port, key, body)).toMatchObject({ status: 400 })
    expect(noted).toEqual([])
  })

  it('wrong per-spawn value: 404, as for a terminal the app has not got', async () => {
    expect(await post(port, key, note('gone', 'v1', 9))).toMatchObject({ status: 404 })
    expect(await post(port, key, note('t1', 'forged', 9))).toMatchObject({ status: 404 })
    expect(noted).toEqual([])
  })

  it('answers 409 where the OS does not show the pid as the terminal\'s, and 500 where the note failed', async () => {
    expect(await post(port, key, note('t1', 'v1', 777))).toMatchObject({ status: 409 })
    expect(await post(port, key, note('t1', 'v1', 666))).toMatchObject({ status: 500 })
    expect(noted).toEqual([])
  })

  it('refuses a note over 1 MiB (413), and one past the global limit (429)', async () => {
    const big = await post(port, key, JSON.stringify({ terminal: 't1', spawn: 'v1', pid: 9, pad: 'x'.repeat(1024 * 1024 + 10) })).catch(() => ({ status: 413, body: '' }))
    expect(big.status).toBe(413)
    resetRateLimits()
    for (let i = 0; i < 100_000 && checkRateLimit('_global'); i++) { /* use up the global limit */ }
    expect(await post(port, key, note('t1', 'v1', 9))).toMatchObject({ status: 429 })
    expect(noted).toEqual([])
  })

  // HOLD-C R8 backfill (mcpServer.ts :2017): a request whose end still comes after the 413 (a socket that delivered it before the
  // destroy took) gets no second answer, and its body, whole and well formed, is never noted.
  it('a note over 1 MiB whose end still comes: one 413, the request destroyed, nothing noted, no second answer', async () => {
    const hs: Record<string, Array<(a?: unknown) => void>> = {}
    const req = {
      method: 'POST', url: '/mcp/agent', headers: { authorization: `Bearer ${key}` },
      on(ev: string, h: (a?: unknown) => void) { (hs[ev] ||= []).push(h); return req },
      destroy: vi.fn(),
    }
    const heads: number[] = []
    const res = { setHeader: () => {}, writeHead: (status: number) => { heads.push(status); return res }, end: () => {} }
    ;(server as unknown as { emit(ev: string, a: unknown, b: unknown): boolean }).emit('request', req, res)
    await new Promise((r) => setTimeout(r, 0))
    const emit = (ev: string, a?: unknown): void => { for (const h of hs[ev] ?? []) h(a) }
    emit('data', JSON.stringify({ terminal: 't1', spawn: 'v1', pid: 9, pad: 'x'.repeat(1024 * 1024 + 10) }))
    emit('data', 'more')
    emit('end')
    await new Promise((r) => setTimeout(r, 0))
    expect(heads).toEqual([413])
    expect(req.destroy).toHaveBeenCalledTimes(1)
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
      expect(await post(port, getMcpAuthToken(), JSON.stringify({ terminal: 't1', spawn: 'v1', pid: 9 }))).toMatchObject({ status: 404 })
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})

// The adapter in a node process of its own, as an agent starts it, with a data folder holding a key and the port of a stand-in app.
const ADAPTER = resolve(__dirname, '..', '..', 'src/mcp-adapter/stdio-adapter.cjs')
const ADAPTER_KEY = 'a'.repeat(64)

interface Seen { path: string; auth: string; body: string }

async function announce(env: Record<string, string>, agentAnswers: number[], calls: number, settleMs = 0): Promise<{ results: boolean[]; seen: Seen[] }> {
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
  // `settleMs`: the adapter is kept up that long after its calls (a ref'd timer), for the retries it schedules on its own.
  const script = `const a = require(${JSON.stringify(ADAPTER)}); (async () => { const r = []; for (let i = 0; i < ${calls}; i++) r.push(await a.announceAgent(JSON.parse(process.env.NOTE_ENV), 4242)); await new Promise((s) => setTimeout(s, ${settleMs})); process.stdout.write(JSON.stringify(r)) })()`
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

const IN_TERMINAL = { TERMPOLIS_TERMINAL_ID: 'term-7', TERMPOLIS_TERMINAL_SPAWN: 'spawn-7' }

describe('stdio-adapter announceAgent: the adapter tells the app which terminal its agent runs in', () => {
  it('posts the terminal and spawn value it inherited and its parent\'s pid, on its key, once', async () => {
    const { results, seen } = await announce(IN_TERMINAL, [200], 2)
    expect(results).toEqual([true, false])
    expect(seen).toEqual([{ path: '/mcp/agent', auth: `Bearer ${ADAPTER_KEY}`, body: JSON.stringify({ terminal: 'term-7', spawn: 'spawn-7', pid: 4242 }) }])
  }, 20_000)

  it('sends nothing outside a Termpolis terminal, or without the spawn value', async () => {
    expect(await announce({}, [], 1)).toEqual({ results: [false], seen: [] })
    expect(await announce({ TERMPOLIS_TERMINAL_ID: 'term-7' }, [], 1)).toEqual({ results: [false], seen: [] })
  }, 20_000)

  it('tries again after a failure, and not after the app said it has no such terminal', async () => {
    expect((await announce(IN_TERMINAL, [500, 200], 3)).results).toEqual([false, true, false])
    const gone = await announce(IN_TERMINAL, [404], 2)
    expect(gone.results).toEqual([false, false])
    expect(gone.seen).toHaveLength(1)
  }, 20_000)

  it('asks again on its own after a 409 (the OS did not bear it out yet), a second later, until it is kept', async () => {
    const { results, seen } = await announce(IN_TERMINAL, [409, 409, 200], 1, 4500)
    expect(results).toEqual([false])
    expect(seen).toHaveLength(3)
  }, 30_000)
})
