// The kept console-list helper on a real Windows console (SHELLFLAKE OF-6 root fix, reds R8, R9, R11): real node-pty
// terminals, the shipped script, and the proc host serving asks with it.
import { describe, expect, it, afterEach } from 'vitest'
import { createRequire } from 'module'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { tmpdir } from 'os'
import { handleProcMessage, _resetProcHostForTests } from '../../src/main/procHost'

interface Pty { pid: number; onData(cb: (d: string) => void): void; onExit(cb: () => void): void; write(s: string): void; kill(): void }
interface Agent { _pty: number; _useConptyDll: boolean; _ptyNative: { kill(pty: number, dll: boolean): void }; _conoutSocketWorker?: { dispose(): void; _worker: { once(e: 'exit', cb: () => void): void } } }
const agentOf = (p: Pty): Agent => (p as unknown as { _agent: Agent })._agent
const require = createRequire(import.meta.url)
const SCRIPT = resolve(__dirname, '..', '..', 'src', 'mcp-adapter', 'termpolis-console-list.cjs')
const LAUNCHER = join(__dirname, 'fixtures', 'consoleListKeep.cjs')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
// Ctrl+Break as a key press, in the win32-input-mode form conpty reads (Vk;Sc;Uc;Kd;Cs;Rc): Ctrl down, Break (VK_CANCEL)
// down and up with Ctrl held, Ctrl up.
const CTRL_BREAK = '\x1b[17;29;0;1;8;1_\x1b[3;70;0;1;8;1_\x1b[3;70;0;0;8;1_\x1b[17;29;0;0;0;1_'
// What a Windows process ended by a console control event's default handler exits with.
const STATUS_CONTROL_C_EXIT = 0xc000013a

const opened: Array<{ pty: Pty; closed: () => boolean }> = []
function terminal(file: string, args: string[]): { pty: Pty; closed: () => boolean } {
  const ptyLib = require('node-pty') as { spawn: (f: string, a: string[], o: Record<string, unknown>) => Pty }
  const pty = ptyLib.spawn(file, args, { name: 'xterm-256color', cols: 120, rows: 30, cwd: process.cwd(), env: { ...process.env } })
  let exited = false
  pty.onData(() => undefined)
  pty.onExit(() => { exited = true })
  const t = { pty, closed: () => exited }
  opened.push(t)
  return t
}
async function closeAll(): Promise<void> {
  for (const { pty, closed } of opened.splice(0)) {
    const thread = agentOf(pty)._conoutSocketWorker
    const ended = thread ? new Promise<void>((r) => thread._worker.once('exit', r)) : Promise.resolve()
    // A console closed by hand (R9) ends its first program within seconds: wait for that before node-pty's kill.
    for (const t0 = Date.now(); !closed() && Date.now() - t0 < 10_000;) await sleep(50)
    if (!closed()) { try { pty.kill() } catch { /* gone */ } }
    for (const t0 = Date.now(); !closed() && Date.now() - t0 < 10_000;) await sleep(50)
    thread?.dispose()
    await Promise.race([ended, sleep(10_000)])
  }
}

describe.runIf(process.platform === 'win32')('the kept console-list helper on a real console', () => {
  const libDir = (): string => dirname(require.resolve('node-pty'))
  afterEach(async () => { _resetProcHostForTests(); await closeAll() })

  it('R11: the proc host answers asks for two real terminals in turn, each listing its own shell and not the other', async () => {
    const cmd = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
    const a = terminal(cmd, ['/Q', '/D']).pty
    const b = terminal(cmd, ['/Q', '/D']).pty
    await sleep(1500)
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    const answers: Array<{ shell: number; other: number; ms: number; ok: boolean; stdout: string; error?: unknown }> = []
    const order: Array<[Pty, Pty]> = [[a, b], [b, a], [a, b], [b, a]]
    for (const [k, [p, q]] of order.entries()) {
      const t0 = Date.now()
      const r = await handleProcMessage({ kind: 'exec', id: k + 1, bin: process.execPath, args: [SCRIPT, String(p.pid), libDir()], opts: { env, timeout: 5_000, consoleList: 'ask' } })
      answers.push({ shell: p.pid, other: q.pid, ms: Date.now() - t0, ok: r!.ok, stdout: r!.stdout, error: (r as { error?: unknown }).error })
    }
    // Descriptive: whether one kept helper served every ask (P0 outcome A held across consoles) or R12 switched to spare.
    console.log('OF6-R11 ' + JSON.stringify(answers))
    for (const x of answers) {
      expect(x.ok, JSON.stringify(x)).toBe(true)
      const { self, list } = JSON.parse(x.stdout)
      expect(list).toContain(x.shell)
      expect(list).toContain(self)
      expect(list).not.toContain(x.other)
    }
  }, 60_000)

  /** A terminal whose first program is the launcher fixture, which starts the helper and ctlC/ctlB on its console. */
  async function launched(out: string) {
    const { pty } = terminal(process.execPath, [LAUNCHER, SCRIPT, libDir(), out])
    const events = (): Array<Record<string, any>> => {
      const f = join(out, 'events.jsonl')
      return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
    }
    const waitFor = async (pred: (e: Record<string, any>) => boolean, ms: number, what: string): Promise<Record<string, any>> => {
      for (const t0 = Date.now(); Date.now() - t0 < ms;) {
        const hit = events().find(pred)
        if (hit) return hit
        await sleep(25)
      }
      throw new Error(`no ${what} within ${ms} ms; events: ${JSON.stringify(events())}`)
    }
    const exitOf = (name: string) => events().find((e) => e.exit === name)
    const pids = (await waitFor((e) => !!e.pids, 20_000, 'pids')).pids as Record<string, number>
    expect(pids.launcher).toBe(pty.pid)
    expect((await waitFor((e) => e.helper?.ready === true, 20_000, 'ready line')).helper.self).toBe(pids.helper)
    return { pty, pids, waitFor, exitOf }
  }

  it('R8: on a terminal\'s console it outlives Ctrl+C and Ctrl+Break, which end programs beside it, and then answers', async () => {
    const out = mkdtempSync(join(tmpdir(), 'termpolis-keep-'))
    try {
      const { pty, pids, waitFor, exitOf } = await launched(out)
      // Ctrl+C: ctlC (no listener) goes, which shows the event reached the console's programs; the helper stays.
      pty.write('\x03')
      await waitFor((e) => e.exit === 'ctlC', 5_000, 'ctlC exit after Ctrl+C')
      await sleep(1_000)
      expect(exitOf('helper')).toBeUndefined()
      expect(exitOf('ctlB')).toBeUndefined()
      expect(alive(pids.helper)).toBe(true)
      // Ctrl+Break: ctlB (a Ctrl+C listener only) goes; the helper stays.
      pty.write(CTRL_BREAK)
      await waitFor((e) => e.exit === 'ctlB', 5_000, 'ctlB exit after Ctrl+Break')
      await sleep(1_000)
      expect(exitOf('helper')).toBeUndefined()
      expect(alive(pids.helper)).toBe(true)
      // And it still reads the console.
      writeFileSync(join(out, 'ask-1'), '')
      const line = (await waitFor((e) => e.helper?.seq === 1, 10_000, 'answer 1')).helper
      expect(line.error, JSON.stringify(line)).toBeUndefined()
      expect(line.list).toContain(pty.pid)
      expect(line.list).toContain(pids.helper)
    } finally {
      await closeAll()
      rmSync(out, { recursive: true, force: true })
    }
  }, 90_000)

  it('R9: on a terminal\'s console it goes when that console closes, ended by the close and not by its stdin', async () => {
    const out = mkdtempSync(join(tmpdir(), 'termpolis-keep-'))
    try {
      const { pty, pids, waitFor } = await launched(out)
      // The pseudoconsole itself, not node-pty's kill (which ends each program first). The helper has no listener for
      // a close; the launcher has one, so it outlives the close for a few seconds and still holds the helper's stdin.
      const agent = agentOf(pty)
      agent._ptyNative.kill(agent._pty, agent._useConptyDll)
      const gone = await waitFor((e) => e.exit === 'helper', 5_000, 'helper exit after the console closed')
      console.log('OF6-R9 ' + JSON.stringify(gone))
      expect(gone.code).toBe(STATUS_CONTROL_C_EXIT)
      for (const t0 = Date.now(); alive(pids.helper) && Date.now() - t0 < 2_000;) await sleep(20)
      expect(alive(pids.helper)).toBe(false)
    } finally {
      await closeAll()
      rmSync(out, { recursive: true, force: true })
    }
  }, 90_000)

  it('the script leaves a console close (SIGHUP) to the default handler', () => {
    expect(readFileSync(SCRIPT, 'utf8')).not.toMatch(/SIGHUP['"]\s*,/)
  })
})
