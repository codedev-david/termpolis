/**
 * OF-25 D1b: the memory host caps V8's wasm compile threads for ITSELF, before its embedding worker can start.
 *
 * Why: the host's embedder runs onnxruntime-web with one ORT thread, so a steady embed uses about one core. The rest of
 * a cold start's cost is V8 compiling and tiering up the wasm module on its own platform threads: measured locally (Node
 * 24, not Electron) at 2.7 to 3.1 cores during session create and up to about 5 for the first small run, settling to one
 * core by the third or fourth embed. With --wasm-num-compilation-tasks=1 the burst stays near two cores and a steady embed
 * costs the same; only the first two or three embeds take longer (about 1.5 to 2.5 s in all). A below-normal priority does
 * not free a core on a busy 4-core machine; this does. (--liftoff-only would hold one core but makes every embed twice as
 * slow: rejected.)
 *
 * The rules are the priority rules: the calling process only, best effort (never throws), set once as the host starts,
 * BEFORE any worker exists (V8 reads the flag when a module is compiled, so a worker that already compiled keeps its
 * threads), and off under the same kill switch, TERMPOLIS_NO_HOST_PRIORITY=1 or a list naming `memory`.
 *
 * COUNTERS: v8.setFlagsFromString counted through an injected fake (vi.mock cannot replace a Node builtin), the order of
 * the fork-only block read from the source, and the real host module imported as a forked child.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join, relative, sep } from 'path'
import ts from 'typescript'
import {
  capWasmCompileThreads, WASM_COMPILE_CAP_FLAG, __setHostPriorityDepsForTests, type HostPriorityDeps,
} from '../../src/main/hostPriority'

const SRC_MAIN = join(__dirname, '..', '..', 'src', 'main')
const FLAG = '--wasm-num-compilation-tasks=1'

function fakeV8(throwIt = false) {
  const calls: string[] = []
  return { calls, v8: { setFlagsFromString: (f: string) => { calls.push(f); if (throwIt) throw new Error('refused') } } }
}
/** The priority half of the deps, faked too, so no test here changes the vitest process's own priority. */
const quietOs = { setPriority: (): void => {}, constants: { priority: { PRIORITY_BELOW_NORMAL: 10, PRIORITY_NORMAL: 0 } } }

afterEach(() => {
  __setHostPriorityDepsForTests(null)
  vi.resetModules()
})

describe('capWasmCompileThreads', () => {
  it('sets exactly one flag, once, and it is the compile-task cap at 1 (not liftoff-only)', () => {
    const { v8, calls } = fakeV8()
    expect(WASM_COMPILE_CAP_FLAG).toBe(FLAG)
    expect(capWasmCompileThreads({ v8, env: {}, host: 'memory' })).toBe('capped')
    expect(calls).toEqual([FLAG])
  })

  it('kill switch: TERMPOLIS_NO_HOST_PRIORITY=1 or true, or a list naming memory: no call', () => {
    for (const v of ['1', 'true', 'memory', 'proc, memory']) {
      const { v8, calls } = fakeV8()
      expect(capWasmCompileThreads({ v8, env: { TERMPOLIS_NO_HOST_PRIORITY: v }, host: 'memory' })).toBe('disabled')
      expect(calls).toEqual([])
    }
  })

  it('control: a list naming another host leaves the memory host capped', () => {
    const { v8, calls } = fakeV8()
    expect(capWasmCompileThreads({ v8, env: { TERMPOLIS_NO_HOST_PRIORITY: 'proc' }, host: 'memory' })).toBe('capped')
    expect(calls).toEqual([FLAG])
  })

  it('best effort: a refusal is swallowed and reported, never thrown', () => {
    const { v8, calls } = fakeV8(true)
    expect(() => capWasmCompileThreads({ v8, env: {}, host: 'memory' })).not.toThrow()
    expect(capWasmCompileThreads({ v8, env: {}, host: 'memory' })).toBe('failed')
    expect(calls).toEqual([FLAG, FLAG])
  })

  it("with no fake it calls the real V8, which takes the flag without throwing (this caps this test worker's own wasm compiles: harmless)", () => {
    expect(capWasmCompileThreads({ env: {}, host: 'memory' })).toBe('capped')
  })

  it('with no arguments it uses the test seam, as the hosts do', () => {
    const { v8, calls } = fakeV8()
    __setHostPriorityDepsForTests({ v8, env: {} })
    expect(capWasmCompileThreads({ host: 'memory' })).toBe('capped')
    expect(calls).toEqual([FLAG])
  })
})

// ── static: where it is called ─────────────────────────────────────────

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx|mts|cts)$/.test(name) && !name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

/** Calls to a function named `name` (bare or as a member), anywhere in the text. */
function callsOf(text: string, name: string): number {
  const sf = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true)
  let n = 0
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const e = node.expression
      if ((ts.isIdentifier(e) && e.text === name) || (ts.isPropertyAccessExpression(e) && e.name.text === name)) n++
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return n
}

function childBlockStatements(text: string): ts.Statement[] {
  const sf = ts.createSourceFile('host.ts', text, ts.ScriptTarget.Latest, true)
  for (const st of sf.statements) {
    if (ts.isIfStatement(st) && ts.isIdentifier(st.expression) && st.expression.text === 'parentPort' && ts.isBlock(st.thenStatement)) {
      return [...st.thenStatement.statements]
    }
  }
  return []
}

/** Index of the cap call in the fork-only block, and of the first statement that wires or starts any worker. */
function order(text: string): { cap: number; firstWorker: number } {
  const stmts = childBlockStatements(text).map((s) => s.getText())
  const cap = stmts.findIndex((s) => s === "capWasmCompileThreads({ host: 'memory' })")
  const firstWorker = stmts.findIndex((s) => /WorkerSpawner|WorkerTransport|new Worker\(/.test(s))
  return { cap, firstWorker }
}

describe('the memory host caps the compile threads once, in its fork-only block, before any worker is wired', () => {
  it('control: a block that wires a worker first is reported as late', () => {
    const o = order("if (parentPort) { setWorkerSpawner(() => createWorkerTransport()); capWasmCompileThreads({ host: 'memory' }) }")
    expect(o.cap).toBeGreaterThan(o.firstWorker)
  })

  it('memoryHost.ts: the cap comes before every worker spawner and appears once in the file', () => {
    const text = readFileSync(join(SRC_MAIN, 'memoryHost.ts'), 'utf8')
    const o = order(text)
    expect(o.firstWorker).toBeGreaterThanOrEqual(0) // control: the block does wire workers
    expect(o.cap).toBeGreaterThanOrEqual(0)
    expect(o.cap).toBeLessThan(o.firstWorker)
    expect(callsOf(text, 'capWasmCompileThreads')).toBe(1)
  })

  it('no other file in src/main caps or sets V8 flags: one setFlagsFromString, in hostPriority.ts; one cap call, in memoryHost.ts', () => {
    // Parsed only where the name occurs at all, so the scan is a text pass over src/main plus a parse of a few files.
    const texts = sourceFiles(SRC_MAIN).map((f) => ({ f: relative(SRC_MAIN, f).split(sep).join('/'), text: readFileSync(f, 'utf8') }))
    const sites = (name: string): string[] => texts.filter((t) => t.text.includes(name) && callsOf(t.text, name) > 0).map((t) => t.f)
    const flagSites = sites('setFlagsFromString')
    const capSites = sites('capWasmCompileThreads')
    expect(flagSites).toEqual(['hostPriority.ts'])
    expect(capSites).toEqual(['memoryHost.ts'])
  })
})

// ── dynamic: the real host module, imported as a forked child ───────────

interface FakePort { on: ReturnType<typeof vi.fn>; postMessage: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn> }

async function freshGraph(deps: HostPriorityDeps): Promise<void> {
  vi.resetModules()
  const fresh = await import('../../src/main/hostPriority')
  fresh.__setHostPriorityDepsForTests(deps)
}

async function importAsChild(deps: HostPriorityDeps): Promise<FakePort> {
  const port: FakePort = { on: vi.fn(), postMessage: vi.fn(), start: vi.fn() }
  const before = { rejection: process.listeners('unhandledRejection'), uncaught: process.listeners('uncaughtException') }
  Object.defineProperty(process, 'parentPort', { value: port, configurable: true, writable: true })
  try {
    await freshGraph(deps)
    await import('../../src/main/memoryHost')
  } finally {
    delete (process as unknown as Record<string, unknown>).parentPort
    for (const l of process.listeners('unhandledRejection')) if (!before.rejection.includes(l)) process.off('unhandledRejection', l)
    for (const l of process.listeners('uncaughtException')) if (!before.uncaught.includes(l)) process.off('uncaughtException', l)
  }
  return port
}

describe('dynamic: the memory host imported as a forked child', () => {
  it('sets the cap once, with the flag', async () => {
    const { v8, calls } = fakeV8()
    const port = await importAsChild({ v8, os: quietOs, env: {} })
    expect(port.on).toHaveBeenCalled() // control: the fork-only block really ran
    expect(calls).toEqual([FLAG])
  }, 60_000)

  it('kill switch: TERMPOLIS_NO_HOST_PRIORITY=1, or =memory, sets nothing', async () => {
    for (const v of ['1', 'memory']) {
      const { v8, calls } = fakeV8()
      const port = await importAsChild({ v8, os: quietOs, env: { TERMPOLIS_NO_HOST_PRIORITY: v } })
      expect(port.on).toHaveBeenCalled()
      expect(calls).toEqual([])
    }
  }, 60_000)

  it('control: imported in the main process (no parentPort) it sets nothing', async () => {
    const { v8, calls } = fakeV8()
    await freshGraph({ v8, os: quietOs, env: {} })
    await import('../../src/main/memoryHost')
    expect(calls).toEqual([])
  }, 60_000)
})
