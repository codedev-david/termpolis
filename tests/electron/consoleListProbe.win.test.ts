// SHELLFLAKE P0 probe (not for landing). Can ONE process read a terminal's console more than once with node-pty's
// getConsoleProcessList? The native call starts with FreeConsole and throws when it fails; after its first ask a
// process has no console of its own. The probe records what the second and third asks do. It passes whatever they do,
// as long as the first ask lists the shell (else the probe itself is broken). Result line: "P0-PROBE {json}".
import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'
import { spawn } from 'child_process'
import { dirname, join } from 'path'

interface Pty { pid: number; onData(cb: (d: string) => void): void; onExit(cb: () => void): void; write(s: string): void; kill(): void }
interface ConoutThread { dispose(): void; _worker: { once(event: 'exit', cb: () => void): void } }
const conoutThread = (p: Pty): ConoutThread | undefined =>
  (p as unknown as { _agent?: { _conoutSocketWorker?: ConoutThread } })._agent?._conoutSocketWorker
const require = createRequire(import.meta.url)

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe.runIf(process.platform === 'win32')('P0 probe: one process, several console reads', () => {
  it('records what asks after the first do', async () => {
    const pty = require('node-pty') as { spawn: (file: string, args: string[], opts: Record<string, unknown>) => Pty }
    const libDir = dirname(require.resolve('node-pty'))
    const system = process.env.SystemRoot || 'C:\\Windows'
    const shell = pty.spawn(join(system, 'System32', 'cmd.exe'), ['/Q', '/D'], { name: 'xterm-256color', cols: 120, rows: 30, cwd: process.cwd(), env: { ...process.env } })
    let exited = false
    shell.onData(() => undefined)
    shell.onExit(() => { exited = true })
    await sleep(1500)

    const helper = spawn(process.execPath, [join(__dirname, 'fixtures', 'consoleListProbe.cjs'), libDir], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const lines: Record<string, unknown>[] = []
    let buf = ''
    helper.stdout.on('data', (d: Buffer) => {
      buf += d.toString()
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1) }
    })
    let stderr = ''
    helper.stderr.on('data', (d: Buffer) => { stderr += d.toString() })
    const helperExit = new Promise<number | null>((r) => helper.on('exit', (c) => r(c)))
    const waitLines = async (k: number): Promise<void> => {
      for (const t0 = Date.now(); lines.length < k && Date.now() - t0 < 15_000;) await sleep(20)
    }
    await waitLines(1)
    const asks: Record<string, unknown>[] = []
    for (let k = 1; k <= 3; k++) {
      helper.stdin.write(`${shell.pid}\n`)
      await waitLines(k + 1)
      asks.push(lines[k] ?? { n: k, missing: true })
      await sleep(100)
    }
    helper.stdin.end()
    const code = await Promise.race([helperExit, sleep(5000).then(() => 'no-exit' as const)])
    if (code === 'no-exit') helper.kill()

    const has = (a: Record<string, unknown>): boolean => a.ok === true && Array.isArray(a.list) && (a.list as number[]).includes(shell.pid)
    const later = asks.slice(1)
    const outcome = !has(asks[0]) ? 'INVALID'
      : later.every(has) ? 'A'
      : later.every((a) => a.ok === false && /FreeConsole failed/.test(String(a.err))) ? 'B'
      : 'OTHER'
    console.log('P0-PROBE ' + JSON.stringify({ outcome, shellPid: shell.pid, ready: lines[0], asks, helperExit: code, stderr: stderr.slice(-500) }))

    const thread = conoutThread(shell)
    const ended = thread ? new Promise<void>((r) => thread._worker.once('exit', r)) : Promise.resolve()
    if (!exited) shell.write('exit\r')
    for (const t0 = Date.now(); !exited && Date.now() - t0 < 10_000;) await sleep(50)
    if (!exited) { try { shell.kill() } catch { /* gone */ } } else thread?.dispose()
    await Promise.race([ended, sleep(10_000)])

    expect(outcome, 'the first ask must list the shell, else the probe tells nothing').not.toBe('INVALID')
  }, 60_000)
})
