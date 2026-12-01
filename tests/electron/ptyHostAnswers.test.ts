// ptyHost answers (TERMQUERY): on Windows the model that answers a terminal's queries lives in the pty host, beside the
// pty it reads, and writes its answers straight to that pty. Pane or no pane, every query gets one answer; the model
// follows the pty's size in stream order and goes when the pty does.

import { describe, it, expect, vi } from 'vitest'
import { createPtyHostHandler, type HostedPty, type PtyHostHandlerOptions, type PtyHostReply, type PtyHostSpawnOptions } from '../../src/main/ptyHost'
import { createTerminalAnswerer, liveAnswerers, type TerminalAnswererOptions } from '../../src/main/terminalAnswerer'
import { resolvePalette } from '../../src/shared/terminalQueries'

const E = '\x1b'
const OPTS: PtyHostSpawnOptions = { name: 'xterm-256color', cols: 80, rows: 24, cwd: 'C:/', env: {} }

function fakePty(pid: number) {
  const data: Array<(d: string) => void> = []
  const exit: Array<(e: { exitCode: number }) => void> = []
  return {
    pid,
    onData: (cb: (d: string) => void) => { data.push(cb) },
    onExit: (cb: (e: { exitCode: number }) => void) => { exit.push(cb) },
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    emit: (d: string) => { for (const cb of data) cb(d) },
    end: (code = 0) => { for (const cb of exit) cb({ exitCode: code }) },
  }
}

function setup(answers: PtyHostHandlerOptions['answers'] = createTerminalAnswerer) {
  const made: Array<ReturnType<typeof fakePty>> = []
  const spawn = vi.fn(() => {
    const p = fakePty(100 + made.length)
    made.push(p)
    return p as unknown as HostedPty
  })
  const posts: PtyHostReply[] = []
  const host = createPtyHostHandler(spawn, (r) => posts.push(r), { answers })
  return { host, made, posts }
}

const writes = (p: ReturnType<typeof fakePty>): string[] => p.write.mock.calls.map((c) => c[0] as string)

describe('ptyHost: every terminal\'s queries are answered here, with no pane anywhere', () => {
  it('a cursor query from a terminal no pane shows is answered once, straight to its pty, and main is not told it was typed', async () => {
    const { host, made, posts } = setup()
    host.handle({ kind: 'spawn', key: 1, file: 'pwsh.exe', args: [], opts: OPTS })
    made[0].emit(`PS C:\\> ${E}[6n`)
    await host.answersFlushed()
    expect(writes(made[0])).toEqual([`${E}[1;9R`])
    expect(posts.filter((p) => p.kind === 'typed' || p.kind === 'via-main')).toEqual([])
    // main still gets every byte, the query included (its buffer, the pane's replay, the phone)
    expect(posts).toContainEqual({ kind: 'data', key: 1, data: `PS C:\\> ${E}[6n` })
  })

  it('each terminal has its own model: two terminals, two answers, each to its own pty', async () => {
    const { host, made } = setup()
    host.handle({ kind: 'spawn', key: 1, file: 'a', args: [], opts: OPTS })
    host.handle({ kind: 'spawn', key: 2, file: 'b', args: [], opts: OPTS })
    made[0].emit(`abc${E}[6n`)
    made[1].emit(`${E}[c`)
    await host.answersFlushed()
    expect(writes(made[0])).toEqual([`${E}[1;4R`])
    expect(writes(made[1])).toEqual([`${E}[?1;2c`])
  })

  it('output that arrives before the model has loaded waits for it, and is answered once, in order', async () => {
    let load!: (f: (o: TerminalAnswererOptions) => ReturnType<typeof createTerminalAnswerer>) => void
    const { host, made } = setup(new Promise((resolve) => { load = resolve }))
    host.handle({ kind: 'spawn', key: 1, file: 'a', args: [], opts: OPTS })
    made[0].emit(`ab${E}[6n`)
    host.handle({ kind: 'resize', key: 1, cols: 120, rows: 30 })
    made[0].emit(`${E}[1;1H${'x'.repeat(100)}${E}[6n`)
    await host.answersFlushed()
    expect(writes(made[0])).toEqual([])
    load(createTerminalAnswerer)
    await new Promise((r) => setTimeout(r, 0))
    await host.answersFlushed()
    expect(writes(made[0])).toEqual([`${E}[1;3R`, `${E}[1;101R`])
  })

  it('a resize reaches the model after the output before it and before the output after it', async () => {
    const { host, made } = setup()
    host.handle({ kind: 'spawn', key: 1, file: 'a', args: [], opts: OPTS })
    const line = `${E}[1;1H${'x'.repeat(100)}${E}[6n`
    made[0].emit(line)
    host.handle({ kind: 'resize', key: 1, cols: 120, rows: 30 })
    made[0].emit(line)
    await host.answersFlushed()
    expect(writes(made[0])).toEqual([`${E}[2;21R`, `${E}[1;101R`])
    expect(made[0].resize).toHaveBeenCalledWith(120, 30)
  })

  it('colours come from the terminal\'s own theme, given at spawn or later; app mouse control applies to every terminal', async () => {
    const { host, made } = setup()
    host.handle({ kind: 'spawn', key: 1, file: 'a', args: [], opts: OPTS, answers: { palette: resolvePalette({ background: '#112233' }) } })
    host.handle({ kind: 'spawn', key: 2, file: 'b', args: [], opts: OPTS })
    made[0].emit(`${E}]11;?${E}\\`)
    made[1].emit(`${E}]11;?${E}\\`)
    await host.answersFlushed()
    expect(writes(made[0])).toEqual([`${E}]11;rgb:1111/2222/3333${E}\\`])
    expect(writes(made[1])).toEqual([`${E}]11;rgb:0000/0000/0000${E}\\`])

    host.handle({ kind: 'answers', key: 2, palette: resolvePalette({ background: '#445566' }) })
    host.handle({ kind: 'answers', key: 99, palette: resolvePalette(null) }) // no such terminal: nothing
    made[1].emit(`${E}]11;?${E}\\`)
    await host.answersFlushed()
    expect(writes(made[1]).at(-1)).toBe(`${E}]11;rgb:4444/5555/6666${E}\\`)

    host.handle({ kind: 'app-mouse', allow: true })
    host.handle({ kind: 'spawn', key: 3, file: 'c', args: [], opts: OPTS })
    for (const p of made) p.emit(`${E}[?1000h${E}[?1000$p`)
    await host.answersFlushed()
    for (const p of made) expect(writes(p).at(-1)).toBe(`${E}[?1000;1$y`)
  })

  it('the model goes with its pty: 100 spawn/exit cycles leave no model alive, and a spawn that fails makes none', async () => {
    const before = liveAnswerers()
    const { host, made } = setup()
    for (let i = 0; i < 100; i++) {
      host.handle({ kind: 'spawn', key: i + 1, file: 'a', args: [], opts: OPTS })
      made[i].emit(`${E}[6n`)
      if (i % 2) host.handle({ kind: 'kill', key: i + 1 })
      made[i].end(0)
    }
    expect(liveAnswerers()).toBe(before)
    // output after the exit (node-pty can deliver a last chunk late) is not answered
    made[99].emit(`${E}[c`)
    await host.answersFlushed()
    expect(writes(made[99]).filter((w) => w.endsWith('c'))).toEqual([])

    const failing = createPtyHostHandler(() => { throw new Error('nope') }, () => {}, { answers: createTerminalAnswerer })
    failing.handle({ kind: 'spawn', key: 1, file: 'a', args: [], opts: OPTS })
    expect(liveAnswerers()).toBe(before)
  })

  it('a pty that exits before the model loaded never gets one', async () => {
    const before = liveAnswerers()
    let load!: (f: typeof createTerminalAnswerer) => void
    const { host, made } = setup(new Promise((resolve) => { load = resolve }))
    host.handle({ kind: 'spawn', key: 1, file: 'a', args: [], opts: OPTS })
    made[0].emit(`${E}[6n`)
    made[0].end(0)
    load(createTerminalAnswerer)
    await new Promise((r) => setTimeout(r, 0))
    expect(liveAnswerers()).toBe(before)
    expect(writes(made[0])).toEqual([])
  })

  it('a model that cannot be made, or will never load, leaves the terminal working, unanswered', async () => {
    const throwing = setup(() => { throw new Error('headless broke') })
    throwing.host.handle({ kind: 'spawn', key: 1, file: 'a', args: [], opts: OPTS })
    throwing.made[0].emit(`${E}[6n`)
    throwing.host.handle({ kind: 'resize', key: 1, cols: 100, rows: 20 })
    await throwing.host.answersFlushed()
    expect(throwing.posts).toContainEqual({ kind: 'data', key: 1, data: `${E}[6n` })
    expect(throwing.made[0].resize).toHaveBeenCalledWith(100, 20)
    expect(writes(throwing.made[0])).toEqual([])

    const rejected = setup(Promise.reject(new Error('no module')))
    rejected.host.handle({ kind: 'spawn', key: 1, file: 'a', args: [], opts: OPTS })
    rejected.made[0].emit(`${E}[6n`)
    await new Promise((r) => setTimeout(r, 0))
    rejected.made[0].emit(`${E}[6n`)
    await rejected.host.answersFlushed()
    expect(writes(rejected.made[0])).toEqual([])
  })

  it('an answer to a pty that has closed is dropped quietly', async () => {
    const { host, made } = setup()
    host.handle({ kind: 'spawn', key: 1, file: 'a', args: [], opts: OPTS })
    made[0].write.mockImplementation(() => { throw new Error('closed') })
    made[0].emit(`${E}[6n${E}[c`)
    await host.answersFlushed()
    expect(made[0].write).toHaveBeenCalledTimes(2)
  })

  it('without an answerer the host answers nothing (as before TERMQUERY)', async () => {
    const posts: PtyHostReply[] = []
    const p = fakePty(1)
    const host = createPtyHostHandler(() => p as unknown as HostedPty, (r) => posts.push(r))
    host.handle({ kind: 'spawn', key: 1, file: 'a', args: [], opts: OPTS })
    p.emit(`${E}[6n`)
    host.handle({ kind: 'answers', key: 1, palette: resolvePalette(null) })
    host.handle({ kind: 'app-mouse', allow: true })
    await host.answersFlushed()
    expect(p.write).not.toHaveBeenCalled()
    // a resize still reaches the pty, and the exit still takes the pty away: there is no model to tell of either
    host.handle({ kind: 'resize', key: 1, cols: 100, rows: 20 })
    expect(p.resize).toHaveBeenCalledWith(100, 20)
    expect(host.size).toBe(1)
    p.end(0)
    expect(host.size).toBe(0)
    expect(posts).toContainEqual(expect.objectContaining({ kind: 'exit', key: 1 }))
  })
})
