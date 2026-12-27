// TERMQUERY: a terminal whose pty lives in main (every terminal on Linux and macOS) has its queries answered by its
// model in the answer host, with no pane anywhere. node-pty is mocked; the answer host is the real handler with real
// models, behind an in-process structured-clone wire (what utilityProcess gives). Load-bearing:
//   * a query is answered to the pty with no renderer at all, once;
//   * the theme colours the renderer sent (before or after the spawn) are what a colour query gets;
//   * a resize reaches the model behind the output before it and ahead of the pty's resize;
//   * exit, kill and respawn dispose the model: 100 cycles leave no sink here and no model in the host.
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'

interface MockPty {
  onData: ReturnType<typeof vi.fn>
  onExit: ReturnType<typeof vi.fn>
  write: ReturnType<typeof vi.fn>
  resize: ReturnType<typeof vi.fn>
  kill: ReturnType<typeof vi.fn>
  pid: number
  feed(data: string): void
  exit(code: number): void
}

const h = vi.hoisted(() => {
  const base = process.env.RUNNER_TEMP || process.env.TEMP || process.env.TMPDIR || '/tmp'
  return {
    USER_DATA: `${base}${base.includes('\\') ? '\\' : '/'}termpolis-test-answers-tm-${process.pid}`,
    ptys: [] as unknown[],
    log: [] as string[],
  }
})

vi.mock('node-pty', () => ({
  spawn: vi.fn(() => {
    let dataCb: ((d: string) => void) | null = null
    let exitCb: ((e: { exitCode: number }) => void) | null = null
    const p = {
      onData: vi.fn((cb: (d: string) => void) => { dataCb = cb; return { dispose() {} } }),
      onExit: vi.fn((cb: (e: { exitCode: number }) => void) => { exitCb = cb; return { dispose() {} } }),
      write: vi.fn(),
      resize: vi.fn((cols: number, rows: number) => { h.log.push(`pty.resize ${cols}x${rows}`) }),
      kill: vi.fn(),
      pid: 40000 + h.ptys.length,
      feed: (d: string) => dataCb?.(d),
      exit: (code: number) => exitCb?.({ exitCode: code }),
    }
    h.ptys.push(p)
    return p
  }),
}))
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: (name: string) => (name === 'userData' ? h.USER_DATA : '') } }))
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal() as any
  return { ...actual, existsSync: vi.fn(() => true), writeFileSync: vi.fn(), renameSync: vi.fn() }
})
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal() as any
  return { ...actual, homedir: () => '/home/testuser' }
})
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal() as any
  return { ...actual, execSync: vi.fn(() => Buffer.from('')) }
})
vi.mock('../../src/main/shellAlone', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/shellAlone')>()),
  shellAlone: vi.fn(async () => true),
  // The console reading a Windows prompt is weighed by (terminalBaselineReady): the shell alone, its pid the pty's.
  inputHolder: vi.fn(async (pid: number) => ({ shell: true, pids: [pid], own: 1 })),
}))

const tm = await import('../../src/main/terminalManager')
const client = await import('../../src/main/answerHostClient')
const { createAnswerHostHandler } = await import('../../src/main/answerHost')
const { createTerminalAnswerer, liveAnswerers } = await import('../../src/main/terminalAnswerer')
const { resolvePalette } = await import('../../src/shared/terminalQueries')
const { isTerminalAnswer } = await import('../../src/shared/terminalAnswers')
const { lastForeignWrite } = await import('../../src/main/shellLine')
const nodePty = await import('node-pty')
import type { AnswerHostReply, AnswerHostRequest } from '../../src/main/answerHost'

const E = '\x1b'

afterAll(async () => {
  const { rmSync } = await vi.importActual<typeof import('fs')>('fs')
  rmSync(h.USER_DATA, { recursive: true, force: true })
})

let killSpy: ReturnType<typeof vi.spyOn> | null = null
let host: ReturnType<typeof createAnswerHostHandler>
let posted: AnswerHostRequest[]
let baseline = 0
/** Says 'ready' for the host wired last; with `hold`, only this does. */
let sayReady: () => void = () => {}

/** The host behind an in-process wire. It says 'ready' a turn after it starts, or with `hold` only when the test does;
 *  the log records each request when it reaches the host, so a request queued before 'ready' is logged when it goes. */
function wireHost(hold = false): void {
  posted = []
  let onMsg: ((m: AnswerHostReply) => void) | null = null
  host = createAnswerHostHandler(createTerminalAnswerer, (r) => onMsg?.(structuredClone(r)))
  client.setAnswerHostSpawner(() => ({
    postMessage: (m: AnswerHostRequest) => {
      posted.push(m)
      if (m.kind === 'resize') h.log.push(`model resize ${m.cols}x${m.rows}`)
      if (m.kind === 'data') h.log.push(`model data ${m.items.map(([, d]) => d).join('')}`)
      host.handle(structuredClone(m))
    },
    onMessage: (cb) => {
      onMsg = cb
      sayReady = () => cb({ kind: 'ready' })
      if (!hold) setTimeout(sayReady, 0)
    },
    onExit: () => {},
    kill: () => {},
  }))
}

beforeEach(() => {
  baseline = liveAnswerers()
  client._resetAnswerHostClientForTests()
  wireHost()
  h.ptys.length = 0
  h.log.length = 0
  killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
})

afterEach(() => {
  tm.killAll()
  client._resetAnswerHostClientForTests()
  killSpy?.mockRestore()
  killSpy = null
})

const pty = (i = h.ptys.length - 1) => h.ptys[i] as MockPty
const writes = (p: MockPty): string[] => p.write.mock.calls.map((c) => c[0] as string)
/** The answer host's work done: the batch out (its timer run), its models through what they were fed, their answers back. */
const settled = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, client.FLUSH_MS + 1))
    await new Promise((r) => setImmediate(r))
    await host.flushed()
  }
}

async function open(id: string): Promise<MockPty> {
  await tm.spawnTerminal(id, '/bin/bash', '/tmp', () => {})
  return pty()
}

describe('a terminal in main: its model answers, no pane needed', () => {
  it('answers a query in the output to the pty, once, with no renderer anywhere', async () => {
    const p = await open('a1')
    p.feed(`abc${E}[6n`)
    p.feed(`${E}[c`)
    await vi.waitFor(async () => { await settled(); expect(writes(p)).toEqual([`${E}[1;4R`, `${E}[?1;2c`]) })
    await settled()
    expect(writes(p)).toEqual([`${E}[1;4R`, `${E}[?1;2c`])
  })

  it('a colour query gets the terminal\'s theme: one sent before the spawn, then one sent after', async () => {
    tm.setTerminalPalette('c1', resolvePalette({ background: '#112233' }))
    const p = await open('c1')
    p.feed(`${E}]11;?${E}\\`)
    await vi.waitFor(async () => { await settled(); expect(writes(p)).toEqual([`${E}]11;rgb:1111/2222/3333${E}\\`]) })
    tm.setTerminalPalette('c1', resolvePalette({ background: '#445566' }))
    p.feed(`${E}]11;?${E}\\`)
    await vi.waitFor(async () => { await settled(); expect(writes(p).at(-1)).toBe(`${E}]11;rgb:4444/5555/6666${E}\\`) })
    expect(writes(p)).toHaveLength(2)
    tm.setTerminalPalette('c1', null) // forgotten for a later terminal; this one keeps what it has
  })

  it('a resize reaches the model behind the output before it and ahead of the pty resize', async () => {
    const p = await open('r1')
    // The host is up (it says 'ready' a turn after it starts): what follows is posted as it happens. A resize before
    // 'ready' is the next test.
    await settled()
    const line = `${E}[1;1H${'x'.repeat(100)}${E}[6n`
    p.feed(line)
    tm.resizeTerminal('r1', 120, 30)
    p.feed(line)
    await vi.waitFor(async () => { await settled(); expect(writes(p)).toHaveLength(2) })
    // At 80 columns the 100 x's wrap to row 2 col 21; at 120 they fit on row 1.
    expect(writes(p)).toEqual([`${E}[2;21R`, `${E}[1;101R`])
    expect(h.log.filter((l) => !l.startsWith('model data') || l.includes('[6n'))).toEqual([
      `model data ${line}`,
      'model resize 120x30',
      'pty.resize 120x30',
      `model data ${line}`,
    ])
  })

  it('a resize before the host is up waits, in order, with the output around it: each answer uses the size it was asked at', async () => {
    // A terminal opened and resized at once, before the host has started (or while a restarted one comes up): nothing
    // reaches a model until 'ready', so the pty is resized first, and the queue keeps output, resize, output in order.
    client._resetAnswerHostClientForTests()
    wireHost(true)
    const p = await open('r0')
    const line = `${E}[1;1H${'x'.repeat(100)}${E}[6n`
    p.feed(line)
    tm.resizeTerminal('r0', 120, 30)
    p.feed(line)
    await settled()
    expect(posted).toEqual([])
    expect(writes(p)).toEqual([])
    expect(h.log).toEqual(['pty.resize 120x30'])
    sayReady()
    await vi.waitFor(async () => { await settled(); expect(writes(p)).toHaveLength(2) })
    // At 80 columns the 100 x's wrap to row 2 col 21; at 120 they fit on row 1.
    expect(writes(p)).toEqual([`${E}[2;21R`, `${E}[1;101R`])
    expect(h.log).toEqual(['pty.resize 120x30', `model data ${line}`, 'model resize 120x30', `model data ${line}`])
    expect(posted.map((m) => m.kind)).toEqual(['open', 'data', 'resize', 'data'])
  })

  it('the mouse setting reaches the models', async () => {
    const p = await open('m1')
    tm.setAppMouseControl(true)
    p.feed(`${E}[?1000h${E}[?1000$p`)
    await vi.waitFor(async () => { await settled(); expect(writes(p)).toEqual([`${E}[?1000;1$y`]) })
    tm.setAppMouseControl(false)
    // A tracker set while programs had the mouse stays set, as in the pane's xterm; once they may not, setting it again
    // is swallowed, so the program reads it as reset.
    p.feed(`${E}[?1000l${E}[?1000h${E}[?1000$p`)
    await vi.waitFor(async () => { await settled(); expect(writes(p).at(-1)).toBe(`${E}[?1000;2$y`) })
    expect(posted.filter((m) => m.kind === 'app-mouse')).toEqual([{ kind: 'app-mouse', allow: true }, { kind: 'app-mouse', allow: false }])
  })

  it('exit, kill and respawn dispose the model: 100 cycles of each leave no sink and no model', async () => {
    for (let i = 0; i < 100; i++) {
      const p = await open('cyc')
      p.feed(`${i}${E}[6n`)
      p.exit(0)
    }
    for (let i = 0; i < 100; i++) {
      const old = await open('cyc')
      const next = await open('cyc') // a respawn over a live one: the old pty keeps its model until it exits
      next.feed(`${E}[c`)
      old.exit(0)
      tm.killTerminal('cyc')
    }
    await settled()
    expect(client.answerSinkCount()).toBe(0)
    expect(host.size).toBe(0)
    expect(liveAnswerers()).toBe(baseline)
    // None answered twice.
    for (let i = 0; i < h.ptys.length; i++) expect(writes(pty(i)).length).toBeLessThanOrEqual(1)
  })

  it('a pty that is gone when its answer comes back is not an error', async () => {
    const p = await open('g1')
    p.write.mockImplementation(() => { throw new Error('closed') })
    p.feed(`${E}[6n`)
    await settled()
    expect(p.write).toHaveBeenCalledTimes(1)
  })
})

// HOLD-C's baseline (v1.63.4 draft protection): on Windows a launch types at a verified prompt only where nothing was written to the
// shell's line since that prompt (terminalBaselineReady), and a switch types only where the line's last write ended it (shellLine.ts).
// An answer to a query is no line input: the model writes it straight to the pty, never through writeToTerminal or noteTerminalWritten,
// so it neither makes a prompt stale nor stands for a draft. Before TERMQUERY the pane's xterm answered through main's counted write
// (index.ts terminal:write); the pane now swallows the queries its model answers (TerminalPane.tsx, swallowQueries).
describe('Windows: the model\'s answer is no write to the shell\'s line', () => {
  let was: PropertyDescriptor | undefined
  beforeEach(() => {
    was = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true, writable: true })
  })
  afterEach(() => {
    if (was) Object.defineProperty(process, 'platform', was)
  })
  const mark = (nonce: string): string => `${E}]7378;${nonce};H\x07`
  const CPR = /^\x1b\[\d+;\d+R$/
  async function pwsh(id: string): Promise<{ p: MockPty; nonce: string }> {
    await tm.spawnTerminal(id, 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'C:\\tmp', () => {})
    const nonce = (vi.mocked(nodePty.spawn).mock.calls.at(-1)![2]!.env as Record<string, string>).TERMPOLIS_PROMPT_NONCE
    expect(nonce).toMatch(/^[0-9a-f]{32}$/)
    return { p: pty(), nonce }
  }

  it('Enter, then a prompt drawn with a cursor query, then the model\'s answer: the baseline is ready and the switch may type', async () => {
    const { p, nonce } = await pwsh('wq1')
    p.feed(`PS> ${mark(nonce)}`)
    expect(await tm.terminalBaselineReady('wq1', 2000)).toBe('ready')
    tm.writeToTerminal('wq1', '\r')
    expect(await tm.terminalBaselineReady('wq1', 150)).toBe('timeout')
    // PSReadLine asks where the cursor is as it draws its prompt: the query comes after the prompt's mark.
    p.feed(`\r\nPS> ${mark(nonce)}${E}[6n`)
    await vi.waitFor(async () => { await settled(); expect(writes(p)).toHaveLength(2) })
    await settled()
    expect(writes(p)[0]).toBe('\r')
    expect(writes(p)[1]).toMatch(CPR)
    expect(writes(p)).toHaveLength(2)
    // Counted, the answer would make that prompt stale: the launch would wait out its cap and type nothing.
    expect(await tm.terminalBaselineReady('wq1', 2000)).toBe('ready')
    expect(lastForeignWrite('wq1')).toMatchObject({ enter: true })
  })

  it('a draft with no Enter, then a query and the model\'s answer: the baseline stays not ready and the draft is never typed over', async () => {
    const { p, nonce } = await pwsh('wq2')
    p.feed(`PS> ${mark(nonce)}`)
    expect(await tm.terminalBaselineReady('wq2', 2000)).toBe('ready')
    tm.writeToTerminal('wq2', 'git sta')
    p.feed(`git sta${E}[6n`)
    await vi.waitFor(async () => { await settled(); expect(writes(p)).toHaveLength(2) })
    await settled()
    expect(writes(p)[0]).toBe('git sta')
    expect(writes(p)[1]).toMatch(CPR)
    expect(writes(p).slice(1).every((w) => isTerminalAnswer(w))).toBe(true)
    expect(writes(p)).toHaveLength(2)
    expect(await tm.terminalBaselineReady('wq2', 300)).toBe('timeout')
    expect(lastForeignWrite('wq2')).toMatchObject({ enter: false })
  })
})


// TERMQUERY recovery: with the answer host gone and not coming back, main answers in its place (answerHostClient.ts).
describe('the answer host dies and its respawn throws: the pty is still answered', () => {
  it('DA1 fed after the host exits reaches the pty as ESC[?1;2c within 250 ms, once', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    client._resetAnswerHostClientForTests()
    let exitHost: (code: number) => void = () => {}
    let spawns = 0
    const locals: Array<ReturnType<typeof createAnswerHostHandler>> = []
    client.setAnswerHostSpawner(() => {
      spawns++
      if (spawns > 1) throw new Error('no fork')
      return {
        postMessage: (m: AnswerHostRequest) => { host.handle(structuredClone(m)) },
        onMessage: (cb) => {
          host = createAnswerHostHandler(createTerminalAnswerer, (r) => cb(structuredClone(r)))
          setTimeout(() => cb({ kind: 'ready' }), 0)
        },
        onExit: (cb) => { exitHost = cb },
        kill: () => {},
      }
    }, {
      fallback: (post: (r: AnswerHostReply) => void) => {
        const l = createAnswerHostHandler(createTerminalAnswerer, post)
        locals.push(l)
        return l
      },
    } as Parameters<typeof client.setAnswerHostSpawner>[1])
    const p = await open('rd1')
    p.feed('hello')
    await settled()
    exitHost(9)
    expect(spawns).toBe(2)
    const t0 = performance.now()
    p.feed(`${E}[c`)
    await vi.waitFor(() => { expect(writes(p)).toContain(`${E}[?1;2c`) }, { timeout: 250, interval: 2 })
    expect(performance.now() - t0).toBeLessThan(250)
    await settled()
    await Promise.all(locals.map((l) => l.flushed()))
    expect(writes(p)).toEqual([`${E}[?1;2c`])
  })
})

describe('a terminal in main that floods', () => {
  const pausable = (p: MockPty) => Object.assign(p, { pause: vi.fn(), resume: vi.fn() })

  it('is read a little later while its model is far behind, and at full speed again once the model has caught up', async () => {
    const p = pausable(await open('flood1'))
    await settled()
    const piece = 'x'.repeat(64 * 1024)
    // All in one turn: the model has had no turn to read any of it.
    for (let i = 0; i < 8; i++) p.feed(piece)
    expect(p.pause).not.toHaveBeenCalled() // 512 K behind: allowed
    p.feed(piece)
    expect(p.pause).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(p.resume).toHaveBeenCalledTimes(1)) // by itself
    await vi.waitFor(async () => {
      await settled()
      const before = p.pause.mock.calls.length
      p.feed('y')
      expect(p.pause.mock.calls.length).toBe(before)
    })
  })

  it('is read a little later while its pane is behind', async () => {
    const { terminalDataRouting } = await import('../../src/main/terminalDataRouting')
    const p = pausable(await open('flood2'))
    p.feed('a')
    expect(p.pause).not.toHaveBeenCalled()
    terminalDataRouting.noteBehind({ id: 'flood2', behind: true })
    p.feed('b')
    expect(p.pause).toHaveBeenCalledTimes(1)
    terminalDataRouting.noteBehind({ id: 'flood2', behind: false })
    p.feed('c')
    expect(p.pause).toHaveBeenCalledTimes(1)
  })
})
