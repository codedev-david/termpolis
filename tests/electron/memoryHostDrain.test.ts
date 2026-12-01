// OF-1b: quitting the app killed the memory host while its last audit and correction lines were still on the thread
// pool, and those lines were lost: the host's own offMainFiles queue dies with the process, and main's quit-time
// flushSync only reaches main's queue. Each test here holds one of the host's appends mid-flight, runs the stop that
// quit runs (stopMemoryHost), and checks what reaches the disk and when the host is killed.
//
// The fake host runs the REAL dispatcher (handleMessage) across structuredClone, as memoryHost.test.ts does. Its kill
// stands for the end of the process: an append it still held never reaches the disk.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

// The memory audit appends through fs/promises on the thread pool (memoryAudit.ts): one gate in front of those appends.
const audit = vi.hoisted(() => ({ gate: null as Promise<void> | null, started: 0, killed: false }))
vi.mock('fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs/promises')>()
  return {
    ...real,
    appendFile: async (...a: Parameters<typeof real.appendFile>): Promise<void> => {
      audit.started++
      if (audit.gate) await audit.gate
      if (audit.killed) return // the host process is gone: what it still held never lands
      return real.appendFile(...a)
    },
  }
})
vi.mock('electron', () => ({
  app: { getPath: () => '/fake' },
  utilityProcess: { fork: () => { throw new Error('utilityProcess.fork must not be called in unit tests') } },
}))
vi.mock('../../src/main/telemetry', () => ({ recordSwarmError: vi.fn() }))

import { handleMessage, _resetHostForTests, type HostRequest, type HostResponse } from '../../src/main/memoryHost'
import * as client from '../../src/main/memoryClient'
import { _resetForTests, _setEmbeddingsAvailable } from '../../src/main/swarmMemory'
import { offMainFiles } from '../../src/main/offMainFiles'

interface FakeHost {
  transport: client.MemoryHostTransport
  posted: HostRequest[]
  killed: () => boolean
}

/** A fake utilityProcess running the real host dispatcher. `ignore` names message kinds it takes and never answers. */
function makeFakeHost(ignore: string[] = []): FakeHost {
  const posted: HostRequest[] = []
  let msgCb: ((m: HostResponse) => void) | null = null
  let dead = false
  const transport: client.MemoryHostTransport = {
    postMessage: (msg: HostRequest) => {
      if (dead) return
      const inbound = structuredClone(msg)
      posted.push(inbound)
      if (ignore.includes(inbound.kind)) return
      void (async () => {
        const res = await handleMessage(inbound)
        if (dead || !res) return
        msgCb?.(structuredClone(res))
      })()
    },
    onMessage: (cb) => { msgCb = cb },
    onExit: () => { /* never exits on its own here */ },
    kill: () => { dead = true; audit.killed = true },
    pid: 4343,
  }
  return { transport, posted, killed: () => dead }
}

let tmp = ''
let releases: Array<() => void> = []
const hold = (): Promise<void> => new Promise<void>((r) => releases.push(r))

/** Whether `p` has settled after a few turns of the event loop. */
const settled = async (p: Promise<unknown>): Promise<boolean> => {
  let done = false
  void p.then(() => { done = true })
  for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r))
  return done
}
const until = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise<void>((r) => setImmediate(r))
  expect(ok()).toBe(true)
}

async function startHost(ignore: string[] = []): Promise<FakeHost> {
  let host: FakeHost | null = null
  client.setMemoryHostSpawner(() => { host = makeFakeHost(ignore); return host.transport })
  expect(await client.startMemoryHost({ userDataPath: tmp, syncDir: null })).toBe('host')
  return host as unknown as FakeHost
}

/** A write whose audit append is held on the thread pool when this resolves. */
async function writeWithHeldAudit(content: string): Promise<void> {
  await offMainFiles.idle()
  audit.gate = hold()
  const before = audit.started
  await client.memoryWrite({ agentId: 'a', kind: 'decision', content })
  await until(() => audit.started > before)
}

const auditText = (): string => {
  const p = path.join(tmp, 'memory-audit.jsonl')
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memhost-drain-'))
  audit.gate = null
  audit.started = 0
  audit.killed = false
  _resetHostForTests()
  client._resetMemoryClientForTests()
  _setEmbeddingsAvailable(false)
})

afterEach(async () => {
  for (const r of releases.splice(0)) r() // a failed test must not leave an append held
  audit.gate = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  client._resetMemoryClientForTests()
  _resetHostForTests()
  audit.killed = false
  await offMainFiles.idle()
  await _resetForTests()
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('quitting waits for the memory host to finish its writes', () => {
  it('the audit line of a write the host still has on the thread pool is on disk once the stop resolves, and the host is killed only after', async () => {
    const host = await startHost()
    await writeWithHeldAudit('keep the audit line of this decision')
    const going = Promise.resolve(client.stopMemoryHost())
    expect(await settled(going)).toBe(false)
    expect(host.killed()).toBe(false) // never before the host says it is done
    releases.shift()!()
    await going
    expect(host.killed()).toBe(true)
    expect(auditText()).toContain('"write"')
  })

  it('a host that never answers is killed once the bound runs out, so a quit cannot hang, and says lines may be lost', async () => {
    const host = await startHost(['drain'])
    await writeWithHeldAudit('a write the hung host never finishes')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    const going = Promise.resolve(client.stopMemoryHost())
    vi.advanceTimersByTime(client.MEMORY_HOST_DRAIN_MS - 1)
    expect(host.killed()).toBe(false)
    vi.advanceTimersByTime(1)
    expect(host.killed()).toBe(true)
    vi.useRealTimers()
    await going
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('may be lost'))
  })
})
