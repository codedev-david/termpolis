// OF-24 (typing priority): main's `typing` pulse reaches the world host's typing gate (typingGate.ts), and every place
// the host works in a loop takes the gate's turn: the compile (its file reads and stages, through CompileDeps.turn), the
// snapshot's file reads, and each slice of the building-cap post-pass. With no gate handed in, the host makes its own.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GraphSnapshot } from '../../src/main/codeGraph'
import type { CompileDeps, CompileInput } from '../../src/main/world/compile'
import type { TypingGate } from '../../src/main/world/typingGate'
import { createWorldHost, type WorldHostDeps, type WorldHostRequest, type WorldHostResponse } from '../../src/main/world/worldHost'
import type { WorldStore } from '../../src/main/world/worldStore'
import type { WorldDoc } from '../../src/shared/world/types'

function doc(projectKey: string): WorldDoc {
  return {
    version: 1,
    projectKey,
    generatedAt: 1,
    sourceRevision: { head: 'abc', dirty: false },
    districts: [],
    buildings: [],
    edges: [],
    externals: [],
    glossary: {},
    cargo: {},
    processes: {},
    tours: [],
    layout: { seed: 1, positions: {} },
    runtimeNames: {},
    layers: { plan: [] },
  }
}

function memStore(): WorldStore {
  const docs = new Map<string, WorldDoc>()
  return {
    load: async (k) => docs.get(k) ?? null,
    save: async (d) => void docs.set(d.projectKey, d),
    labelCache: { get: async () => null, set: async () => undefined },
  }
}

/** A gate that records each pulse and turn, and lets every turn through. */
function fakeGate(log: string[]): TypingGate {
  return {
    pulse: () => void log.push('pulse'),
    turn: async () => void log.push('turn'),
    stats: () => ({ pulses: 0, waits: 0, waitedMs: 0, workedMs: 0 }),
  }
}

function harness(deps: WorldHostDeps) {
  const out: WorldHostResponse[] = []
  const host: ReturnType<typeof createWorldHost> = createWorldHost((m) => {
    if (m.kind === 'annotations' && m.intent.op === 'list') {
      void Promise.resolve().then(() => host.handle({ kind: 'annotations-result', id: m.id, answer: { ok: true, value: { byItem: {}, migrated: false } } }))
      return
    }
    out.push(m)
  }, { createStore: () => memStore(), runsTimeoutMs: 5, ...deps })
  const send = (m: WorldHostRequest) => host.handle(m)
  return { out, host, send }
}

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'world-typing-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

const HEAD = { head: 'h1', dirty: false }
const snap = (root: string): GraphSnapshot => ({ root, files: ['src/a.ts'], symbols: [], callEdges: [], fileImports: {} })

describe('world host typing pulse (OF-24)', () => {
  it('a typing message pulses the gate, before init as well as after, and answers nothing', async () => {
    const log: string[] = []
    const h = harness({ typingGate: fakeGate(log) })
    await h.send({ kind: 'typing' })
    await h.send({ kind: 'init', userDataPath: dir, labelling: false })
    await h.send({ kind: 'typing' })
    expect(log).toEqual(['pulse', 'pulse'])
    expect(h.out.filter((m) => m.kind !== 'ready')).toEqual([])
  })

  it('the compile is handed the gate\'s turn', async () => {
    const log: string[] = []
    let got: CompileDeps | null = null
    const compile = vi.fn(async (input: CompileInput, deps: CompileDeps) => {
      got = deps
      return doc(input.projectKey)
    })
    const h = harness({ typingGate: fakeGate(log), compile })
    await h.send({ kind: 'init', userDataPath: dir, labelling: false })
    await h.send({ kind: 'call', id: 1, fn: 'compile', args: ['k1', snap('/repo'), HEAD] })
    expect(typeof (got as unknown as CompileDeps).turn).toBe('function')
    await (got as unknown as CompileDeps).turn?.()
    expect(log).toEqual(['turn'])
  })

  it('the snapshot takes a turn before each file it reads', async () => {
    await mkdir(join(dir, 'repo', 'src'), { recursive: true })
    for (const f of ['a', 'b', 'c']) await writeFile(join(dir, 'repo', 'src', `${f}.ts`), `export const ${f} = 1\n`)
    const log: string[] = []
    const read = vi.fn(async (p: string) => {
      log.push(`read ${p.split(/[\\/]/).pop()}`)
      return 'export const x = 1\n'
    })
    const h = harness({ typingGate: fakeGate(log), readSource: read, readFile: read, listFiles: async () => ['src/a.ts', 'src/b.ts', 'src/c.ts'] })
    await h.send({ kind: 'init', userDataPath: join(dir, 'ud'), labelling: false })
    await h.send({ kind: 'call', id: 1, fn: 'snapshotFromFiles', args: [join(dir, 'repo')] })
    const reads = log.filter((l) => l.startsWith('read '))
    expect(reads).toHaveLength(3)
    for (let i = 0; i < log.length; i++) {
      if (!log[i].startsWith('read ')) continue
      const before = log.slice(0, i)
      expect(before.filter((l) => l === 'turn').length).toBeGreaterThan(before.filter((l) => l.startsWith('read ')).length)
    }
  })

  it('with no gate handed in, the host still answers typing and compiles', async () => {
    const compile = vi.fn(async (input: CompileInput, deps: CompileDeps) => {
      await deps.turn?.()
      return doc(input.projectKey)
    })
    const h = harness({ compile })
    await h.send({ kind: 'init', userDataPath: dir, labelling: false })
    await h.send({ kind: 'typing' })
    await h.send({ kind: 'call', id: 1, fn: 'compile', args: ['k1', snap('/repo'), HEAD] })
    expect(h.out.find((m) => m.kind === 'result')).toMatchObject({ ok: true })
  })

  it('hostTrace (e2e diagnostic) hears each call arrive with its fn, and each result posted, a failed one too', async () => {
    const trace: [string, number, string | undefined][] = []
    const h = harness({ hostTrace: (ev, id, fn) => void trace.push([ev, id, fn]) })
    await h.send({ kind: 'typing' }) // not a call
    await h.send({ kind: 'call', id: 1, fn: 'compile', args: [] }) // before init: answers an error
    await h.send({ kind: 'init', userDataPath: dir, labelling: false })
    await h.send({ kind: 'call', id: 2, fn: 'nope', args: [] })
    await h.send({ kind: 'call', id: 3, fn: 'compile', args: ['k1', snap('/repo'), HEAD] })
    expect(trace).toEqual([
      ['in', 1, 'compile'], ['out', 1, undefined],
      ['in', 2, 'nope'], ['out', 2, undefined],
      ['in', 3, 'compile'], ['out', 3, undefined],
    ])
    expect(h.out.filter((m) => m.kind === 'result')).toHaveLength(3)
  })
})
