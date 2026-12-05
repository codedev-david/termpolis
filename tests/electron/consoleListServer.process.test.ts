// The kept console-list helper as real processes (SHELLFLAKE OF-6 root fix): the shipped script in serve mode, and the
// proc host serving asks with it. node-pty's native call is replaced by a fake lib folder, so this runs on every OS;
// a real console is in consoleListServer.win.test.ts.
import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import { spawn, type ChildProcess } from 'child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'fs'
import { join, resolve } from 'path'
import { tmpdir } from 'os'
import { handleProcMessage, runExec, _resetProcHostForTests } from '../../src/main/procHost'
import { CONSOLE_LIST_SERVE_ENV, CONSOLE_LIST_DEFAULT_MODE, CONSOLE_LIST_CRASH_LIMIT, CONSOLE_LIST_BACKOFF_MS } from '../../src/main/consoleListServer'

const SCRIPT = resolve(__dirname, '..', '..', 'src', 'mcp-adapter', 'termpolis-console-list.cjs')
const root = mkdtempSync(join(tmpdir(), 'termpolis-cls-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let n = 0
/** A fake node-pty lib folder whose native call is `body` (a function of pid). */
function fakeLib(body: string, atLoad = ''): string {
  const lib = join(root, `lib${n++}`)
  mkdirSync(lib)
  writeFileSync(join(lib, 'utils.js'), `${atLoad}\nexports.loadNativeModule = (name) => { if (name !== 'conpty_console_list') throw new Error('asked for ' + name); return { dir: '', module: { getConsoleProcessList: ${body} } } }\n`)
  return lib
}

/** The script in serve mode, as the server starts it; its stdout read line by line. */
function serve(lib: string) {
  const child = spawn(process.execPath, [SCRIPT, lib], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', [CONSOLE_LIST_SERVE_ENV]: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  const lines: any[] = []
  let buf = ''
  child.stdout!.on('data', (d: Buffer) => {
    buf += d.toString()
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1) }
  })
  const exited = new Promise<number | null>((r) => child.on('exit', (c) => r(c)))
  const waitLines = async (k: number) => { for (const t0 = Date.now(); lines.length < k && Date.now() - t0 < 20_000;) await sleep(10); return lines }
  return { child, lines, exited, waitLines }
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const spawned: ChildProcess[] = []
afterEach(() => { for (const c of spawned.splice(0)) { try { c.kill('SIGKILL') } catch { /* gone */ } } })

describe('the script in serve mode', () => {
  it('says it is ready with its pid, answers "<seq> <pid>" lines in order, and keeps going after a native throw (R7)', async () => {
    const s = serve(fakeLib('(pid) => { if (pid === 1) throw new Error("AttachConsole failed"); return [pid, process.pid] }'))
    spawned.push(s.child)
    await s.waitLines(1)
    expect(s.lines[0]).toEqual({ ready: true, self: s.child.pid })
    s.child.stdin!.write('7 1\n8 4242\r\n')
    s.child.stdin!.write('junk\n9 ')
    s.child.stdin!.write('55\n')
    await s.waitLines(4)
    expect(s.lines.slice(1)).toEqual([
      { seq: 7, error: 'AttachConsole failed' },
      { seq: 8, self: s.child.pid, list: [4242, s.child.pid] },
      { seq: 9, self: s.child.pid, list: [55, s.child.pid] },
    ])
    s.child.stdin!.end()
    expect(await s.exited).toBe(0)
  })

  it('R7: its Ctrl+C and Ctrl+Break listeners are in place before node-pty is loaded', async () => {
    const lib = fakeLib('() => [globalThis.__counts.int, globalThis.__counts.brk]', "globalThis.__counts = { int: process.listenerCount('SIGINT'), brk: process.listenerCount('SIGBREAK') }")
    const s = serve(lib)
    spawned.push(s.child)
    await s.waitLines(1)
    s.child.stdin!.write('1 5\n')
    await s.waitLines(2)
    expect(s.lines[1].list).toEqual([1, 1])
    s.child.stdin!.end()
    await s.exited
  })

  it('R6: exits 0 when its stdin ends, which is how it goes with the proc host', async () => {
    // The fake node-pty leaves a timer running, as anything loaded could leave a handle: the helper must still go
    // when its stdin ends, not wait for Node to run out of things to do.
    const s = serve(fakeLib('(pid) => [pid]', 'setInterval(() => undefined, 1000)'))
    spawned.push(s.child)
    await s.waitLines(1)
    s.child.stdin!.end()
    expect(await Promise.race([s.exited, sleep(3_000).then(() => 'still running')])).toBe(0)
  })

  it('an error on its stdin ends it with 0, as its end does', async () => {
    // A broken pipe shows as an 'error' on stdin rather than an 'end'. The fake node-pty raises one once the script has
    // set up its handlers (a timer runs after the script's own first pass).
    const s = serve(fakeLib('(pid) => [pid]', "setTimeout(() => process.stdin.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })), 200)"))
    spawned.push(s.child)
    await s.waitLines(1)
    expect(s.lines[0]).toEqual({ ready: true, self: s.child.pid })
    expect(await Promise.race([s.exited, sleep(3_000).then(() => 'still running')])).toBe(0)
  })

  it('a read that throws something not an Error is answered with it as text, null too, and it keeps going', async () => {
    const s = serve(fakeLib('(pid) => { if (pid === 2) throw "no console"; if (pid === 3) throw null; return [pid] }'))
    spawned.push(s.child)
    await s.waitLines(1)
    s.child.stdin!.write('1 2\n2 3\n3 4\n')
    await s.waitLines(4)
    expect(s.lines.slice(1)).toEqual([
      { seq: 1, error: 'no console' },
      { seq: 2, error: 'null' },
      { seq: 3, self: s.child.pid, list: [4] },
    ])
    s.child.stdin!.end()
    expect(await s.exited).toBe(0)
  })

  it('exits 1, printing nothing, when node-pty cannot be loaded', async () => {
    const s = serve(join(root, 'no-such-lib'))
    spawned.push(s.child)
    expect(await s.exited).toBe(1)
    expect(s.lines).toEqual([])
  })

  it('the one-shot form is unchanged beside it (no serve switch: argv pid, lib)', async () => {
    const lib = fakeLib('(pid) => [pid, 9]')
    const r = await runExec(process.execPath, [SCRIPT, '3', lib], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', [CONSOLE_LIST_SERVE_ENV]: '' } })
    expect(r.error).toBeUndefined()
    expect(JSON.parse(r.stdout).list).toEqual([3, 9])
  })

  it('R10: a hard kill of the process that started it ends it within 2 s (stdin closes)', async () => {
    const lib = fakeLib('(pid) => [pid]')
    const parentJs = join(root, `parent${n++}.cjs`)
    writeFileSync(parentJs, `
      const { spawn } = require('child_process')
      const c = spawn(process.execPath, [${JSON.stringify(SCRIPT)}, ${JSON.stringify(lib)}], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ${CONSOLE_LIST_SERVE_ENV}: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
      c.stdout.once('data', () => process.stdout.write(c.pid + '\\n'))
      setInterval(() => undefined, 1000)
    `)
    const parent = spawn(process.execPath, [parentJs], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    spawned.push(parent)
    const helperPid = await new Promise<number>((r) => parent.stdout!.once('data', (d: Buffer) => r(Number(String(d).trim()))))
    expect(alive(helperPid)).toBe(true)
    parent.kill('SIGKILL')
    const t0 = Date.now()
    while (alive(helperPid) && Date.now() - t0 < 2_000) await sleep(20)
    expect(alive(helperPid)).toBe(false)
  })
})

describe('the proc host serves consoleList asks with its kept helper', () => {
  beforeEach(() => { _resetProcHostForTests() })
  afterEach(() => { _resetProcHostForTests() })
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }

  it('a later ask is answered by a helper already running before it was made (warm), in runExec\'s result shape', async () => {
    // The fake read also says how long the process answering has been up.
    const lib = fakeLib('(pid) => [pid, process.pid, Math.round(process.uptime() * 1000)]')
    const ask = (id: number, pid: number) => handleProcMessage({ kind: 'exec', id, bin: process.execPath, args: [SCRIPT, String(pid), lib], opts: { env, timeout: 20_000, consoleList: 'ask' } })
    const GAP = 3_000
    const r1 = await ask(1, 11)
    await sleep(GAP)
    const r2 = await ask(2, 22)
    expect(r1).toMatchObject({ kind: 'result', id: 1, ok: true, stderr: '' })
    expect(r2).toMatchObject({ kind: 'result', id: 2, ok: true, stderr: '' })
    const o1 = JSON.parse(r1!.stdout)
    const o2 = JSON.parse(r2!.stdout)
    expect(o1.list.slice(0, 2)).toEqual([11, o1.self])
    expect(o2.list.slice(0, 2)).toEqual([22, o2.self])
    // Kept (persistent) or started at once after the first answer (spare): up for about the gap at least. A helper
    // started for the ask (one-shot) has been up only as long as its own start.
    expect(o2.list[2], JSON.stringify(o2)).toBeGreaterThanOrEqual(GAP - 500)
    if (CONSOLE_LIST_DEFAULT_MODE === 'persistent') expect(o2.self).toBe(o1.self)
  })

  it('a prime answers at once with no output and starts the helper the next ask uses', async () => {
    // The fake read also says how long the process answering has been up.
    const lib = fakeLib('(pid) => [pid, process.pid, Math.round(process.uptime() * 1000)]')
    const GAP = 3_000
    const t0 = Date.now()
    const p = await handleProcMessage({ kind: 'exec', id: 3, bin: process.execPath, args: [SCRIPT, '0', lib], opts: { env, timeout: 20_000, consoleList: 'prime' } })
    expect(p).toEqual({ kind: 'result', id: 3, ok: true, stdout: '', stderr: '' })
    expect(Date.now() - t0).toBeLessThan(1_000)
    await sleep(GAP)
    const r = await handleProcMessage({ kind: 'exec', id: 4, bin: process.execPath, args: [SCRIPT, '44', lib], opts: { env, timeout: 20_000, consoleList: 'ask' } })
    const o = JSON.parse(r!.stdout)
    expect(o.list.slice(0, 2)).toEqual([44, o.self])
    // Started by the prime, so up for about the gap at least; a helper started by the ask is only as old as its start.
    expect(o.list[2], JSON.stringify(o)).toBeGreaterThanOrEqual(GAP - 500)
  })

  it('a failed read is a failed result, as the one-shot\'s was', async () => {
    const lib = fakeLib('() => { throw new Error("AttachConsole failed") }')
    const r = await handleProcMessage({ kind: 'exec', id: 5, bin: process.execPath, args: [SCRIPT, '1', lib], opts: { env, timeout: 20_000, consoleList: 'ask' } })
    expect(r).toMatchObject({ kind: 'result', id: 5, ok: false, stdout: '', error: { message: 'AttachConsole failed' } })
  })

  it('outside the host (procClient\'s in-process fallback calls runExec): a prime runs nothing, an ask runs the helper once', async () => {
    const lib = fakeLib('(pid) => [pid, process.pid]')
    expect(await runExec(process.execPath, [SCRIPT, '0', lib], { env, consoleList: 'prime' })).toEqual({ stdout: '', stderr: '' })
    const r1 = await runExec(process.execPath, [SCRIPT, '6', lib], { env, consoleList: 'ask' })
    const r2 = await runExec(process.execPath, [SCRIPT, '6', lib], { env, consoleList: 'ask' })
    expect(JSON.parse(r1.stdout).list[0]).toBe(6)
    expect(JSON.parse(r2.stdout).self).not.toBe(JSON.parse(r1.stdout).self)
  })

  it('a kept helper that cannot start: after 3 failures the proc host\'s own one-shot answers each ask', async () => {
    // node-pty loads in a one-shot run but not in a kept one, so a kept helper exits before it is ready.
    const lib = fakeLib('(pid) => [pid, process.pid]', `if (process.env.${CONSOLE_LIST_SERVE_ENV} === '1') throw new Error('no kept read here')`)
    const ask = (id: number, pid: number) => handleProcMessage({ kind: 'exec', id, bin: process.execPath, args: [SCRIPT, String(pid), lib], opts: { env, timeout: 20_000, consoleList: 'ask' } })
    for (let i = 0; i < CONSOLE_LIST_CRASH_LIMIT; i++) {
      // Past each backoff (250 ms, then 1 s), so each of these asks starts a kept helper.
      if (i > 0) await sleep(CONSOLE_LIST_BACKOFF_MS[i - 1] + 100)
      const r = await ask(10 + i, 1)
      expect(r).toMatchObject({ ok: false, error: { message: 'console-list helper exited before it was ready' } })
    }
    const r = await ask(20, 99)
    expect(r).toMatchObject({ kind: 'result', id: 20, ok: true, stderr: '' })
    expect(JSON.parse(r!.stdout).list[0]).toBe(99)
  })

  it('a reset lets the helper go: it exits on its own', async () => {
    const lib = fakeLib('(pid) => [pid, process.pid]')
    const r = await handleProcMessage({ kind: 'exec', id: 7, bin: process.execPath, args: [SCRIPT, '7', lib], opts: { env, timeout: 20_000, consoleList: 'ask' } })
    const self = JSON.parse(r!.stdout).self
    expect(alive(self)).toBe(true)
    _resetProcHostForTests()
    const t0 = Date.now()
    while (alive(self) && Date.now() - t0 < 5_000) await sleep(20)
    expect(alive(self)).toBe(false)
  })

  it('the script names the serve switch the server sets', () => {
    expect(readFileSync(SCRIPT, 'utf8')).toContain(`process.env.${CONSOLE_LIST_SERVE_ENV} === '1'`)
  })
})
