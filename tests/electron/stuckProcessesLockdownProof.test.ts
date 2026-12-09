// Settings ▸ Processes in Constrained Language Mode, locked down by Windows itself (1.63.3).
//
// On a WDAC or AppLocker PC every PowerShell starts in Constrained Language Mode, which refuses the runspace, the
// stopwatch and [pscustomobject]; v1.63.2's pass built its rows with [pscustomobject] and listed nothing there. The
// scan must run its cmdlets-only pass instead and list the same processes as FullLanguage.
//
// The mode is the system's own lockdown: the test sets the machine's __PSLockdownPolicy to 4, the way Windows starts
// every PowerShell on a locked-down PC, and takes it away again (reg delete) as soon as the locked PowerShell has
// said its mode, again in `finally`, and once more after the file. The next test then checks that a fresh
// PowerShell is back in FullLanguage. (A diagnostic run found the in-session switch,
// $ExecutionContext.SessionState.LanguageMode, refuses exactly the same calls; this uses the real one.)
//
// While the policy is set, ANY PowerShell that starts is locked down, so this file never shares a vitest process
// with other tests: test.yml runs it alone, in its own step after the rest of the Windows suite, which excludes it.
// lockdownProofGate decides where it may run: only a GitHub-hosted Windows runner whose step opted in. On such a
// runner without the opt-in it fails loudly in Tests; anywhere else (a developer's PC above all) it skips. test.yml
// also deletes the policy in a step of its own that runs whatever happened here.
//
// R3: a locked-down console stays on its code page, and on a double-byte one (Japanese CP932) a character's second
// byte can be a backslash, which broke the JSON. So locked-down PowerShell prints ASCII only, a `?` for anything else:
// a process whose name is not ASCII is listed as such here, once on the runner's own code page and once under CP932.
//
// 1.64.5: the scan asks only for Termpolis itself (with its parents) and for agent processes (claude, codex, gemini
// and MCP by name or command line) and their families, so the process here carries "claude" in its command line, and
// each list has a few processes, not the whole machine. And every scan ends within its 60-second ceiling.
//
// R4: each list must be whole: it ends with its own count of rows and WMI errors (END_MARKER), every row read. The
// name also holds K (U+212A) and İ (U+0130), which a case-insensitive -replace let through as ASCII letters. The start
// time is `Get-Date -Format o`, an invariant ASCII string. And the policy counts as gone only when reg query says, in
// its own words, that there is no such value (regPolicyState).

import { execFile, spawn } from 'node:child_process'
import { copyFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, describe, it, expect } from 'vitest'
import { BASIC_LIST_MARKER, END_MARKER, parseWindowsList, windowsScanScript } from '../../src/main/stuckProcesses'
import { LOCKDOWN_OPT_IN, lockdownProofGate, lockdownSkipNote, regPolicyState } from './lockdownProofGate'

const gate = lockdownProofGate(process.env, process.platform)
const skipNote = lockdownSkipNote(process.env, process.platform)

const PS = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const POLICY_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
const MODE = 'TERMPOLIS-MODE '
const MODE_LINE = /TERMPOLIS-MODE (\w+)\r?\n/
const SAY_MODE = `'${MODE}' + $ExecutionContext.SessionState.LanguageMode; `
/** The scan's own switch of FullLanguage output to UTF-8 (windowsScanScript). */
const UTF8_LINE = 'try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}; '
/** cmd.exe's longest command line: the CP932 run passes the whole script through it. */
const CMD_MAX = 8191

const reg = (args: string[]) => promisify(execFile)('reg.exe', args, { windowsHide: true })
/** Is the lockdown policy set? 'absent' only on reg's own "not found"; any other failure is 'unknown'. */
const policyState = () =>
  reg(['query', POLICY_KEY, '/v', '__PSLockdownPolicy']).then(
    (r) => regPolicyState({ failed: false, stdout: String(r.stdout), stderr: String(r.stderr) }),
    (e: { message?: string; stdout?: unknown; stderr?: unknown }) =>
      regPolicyState({ failed: true, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? e.message ?? '') }),
  )
/**
 * Take the lockdown policy away, and make sure it is gone. A value that is already gone is fine; any error from the
 * delete is logged, and a value still there afterwards, or a query that cannot say, fails the test.
 */
async function unlock(): Promise<void> {
  try {
    await reg(['delete', POLICY_KEY, '/v', '__PSLockdownPolicy', '/f'])
  } catch (e) {
    console.error(`[windows-proof] reg delete of the lockdown policy failed (fine when it was already gone): ${(e as Error).message.trim()}`)
  }
  const state = await policyState()
  if (state !== 'absent') throw new Error(`[windows-proof] the lockdown policy is not confirmed gone after reg delete (${state})`)
}

/** Every non-blank line after ROW_LIST_MARKER is a JSON row or, last, the count: a `?` never broke an escape. */
function everyLineReads(stdout: string): void {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim())
  const at = lines.indexOf('TERMPOLIS-ROWS')
  expect(at).toBeGreaterThanOrEqual(0)
  const rest = lines.slice(at + 1).filter((l) => l)
  expect(rest[rest.length - 1].startsWith(`${END_MARKER} `)).toBe(true)
  for (const l of rest.slice(0, -1)) expect(() => JSON.parse(l), l).not.toThrow()
  expect(() => JSON.parse(rest[rest.length - 1].slice(END_MARKER.length + 1))).not.toThrow()
}

type Scanned = { mode: string; head: string; stdout: string; ms: number }

/**
 * Run `script` the way the scan does, with its language mode printed (in FullLanguage, after the scan's UTF-8 line),
 * and say how long it took. With `lock`, Windows' own lockdown policy is on while that PowerShell starts and is taken
 * away once it has said its mode. With `codePage`, PowerShell starts from a cmd.exe that switched the console to that
 * code page first (and printed it, in `head`), as a PC set up for that language would.
 */
async function scanScript(script: string, lock: boolean, codePage?: number): Promise<Scanned> {
  // Locked down, the mode is printed first. In FullLanguage it is printed only after the scan's own UTF-8 line:
  // Windows PowerShell 5.1 keeps a redirected stdout in the encoding of its first write, so a mode printed before that
  // line left every name in the console's code page (a hosted runner wrote é as 0x82 and 表 as ?), which the scan
  // itself never does, since it writes nothing before that line (stuckProcesses.test.ts pins that).
  expect(script.split(UTF8_LINE).length).toBe(2)
  const command = `if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { ${SAY_MODE}}; ` +
    script.replace(UTF8_LINE, UTF8_LINE + SAY_MODE)
  let bin = PS
  let args = ['-NoProfile', '-NonInteractive', '-Command', command]
  let verbatim = false
  if (codePage) {
    // The script holds no double quote, and its % (the WQL wildcards of the 1.64.5 scoped query) never encloses the name of
    // a variable that is set, so cmd cannot expand one: it is one quoted argument to powershell.exe inside the cmd line.
    const line = `/d /s /c "chcp ${codePage} >nul & chcp & powershell.exe -NoProfile -NonInteractive -Command "${command}""`
    expect(command).not.toContain('"')
    for (const m of command.matchAll(/%([^%]*)%/g)) expect(process.env[m[1]], `cmd would expand %${m[1]}%`).toBeUndefined()
    expect(line.length).toBeLessThan(CMD_MAX)
    bin = 'cmd.exe'
    args = [line]
    verbatim = true
  }
  if (lock) await reg(['add', POLICY_KEY, '/v', '__PSLockdownPolicy', '/t', 'REG_SZ', '/d', '4', '/f'])
  const started = Date.now()
  try {
    return await new Promise<Scanned>((resolve, reject) => {
      const child = spawn(bin, args, { windowsHide: true, windowsVerbatimArguments: verbatim })
      let out = ''
      let unlocking: Promise<void> | undefined
      const timer = setTimeout(() => child.kill(), 300_000)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (d: string) => {
        out += d
        if (lock && !unlocking && MODE_LINE.test(out)) {
          unlocking = unlock()
          unlocking.catch(() => {})
        }
      })
      child.on('error', reject)
      child.on('close', () => {
        clearTimeout(timer)
        const m = MODE_LINE.exec(out)
        const at = m ? m.index + m[0].length : 0
        const done = { mode: m?.[1] ?? 'none', head: m ? out.slice(0, m.index) : '', stdout: out.slice(at), ms: Date.now() - started }
        Promise.resolve(unlocking).then(() => resolve(done), reject)
      })
    })
  } finally {
    if (lock) await unlock()
  }
}

describe.runIf(gate === 'run')('Settings ▸ Processes under Windows lockdown on a real runner (1.63.3)', () => {
  afterAll(unlock)

  it('in Constrained Language Mode, locked down by Windows itself, the scan lists the same processes as FullLanguage', async () => {
    // A process whose name and command line are not ASCII (a copy of node under a Japanese, an accented, a dotted
    // capital I and a Kelvin sign name): FullLanguage writes UTF-8 and keeps both exactly; locked-down PowerShell
    // writes a `?` for each such character.
    const exe = path.join(os.tmpdir(), `termpolis-proof-\u8868-\u00e9-\u0130-\u212a-${process.pid}.exe`)
    // "claude" in its command line puts it in the scoped scan (1.64.5).
    const tag = 'termpolis-proof-claude-caf\u00e9-\u00fc-\u4e2d'
    copyFileSync(process.execPath, exe)
    const child = spawn(exe, ['-e', 'setTimeout(() => {}, 300000)', tag], { windowsHide: true, stdio: 'ignore' })
    // Names are compared lowercased (windowsRecord), and the Kelvin sign lowercases to an ASCII k.
    const name = `termpolis-proof-\u8868-\u00e9-\u0130-\u212a-${process.pid}`.toLowerCase()
    const asAscii = `termpolis-proof-?-?-?-?-${process.pid}`
    try {
      await new Promise((r) => setTimeout(r, 1_000))
      const full = await scanScript(windowsScanScript(0, process.pid), false)
      const fullStart = Date.now() - full.ms
      expect(full.mode).toBe('FullLanguage')
      expect(full.stdout.trimStart().startsWith(BASIC_LIST_MARKER)).toBe(false)
      const fullList = parseWindowsList(full.stdout)
      const fullProcs = fullList.procs
      expect(fullList.dropped).toBe(0)
      expect(fullList.complete).toBe(true)
      expect(fullProcs.find((p) => p.pid === child.pid)).toMatchObject({ name, cmd: expect.stringContaining(tag) })

      const clm = await scanScript(windowsScanScript(0, process.pid), true)
      expect(clm.mode).toBe('ConstrainedLanguage')
      expect(clm.stdout.trimStart().startsWith(BASIC_LIST_MARKER)).toBe(false)
      const list = parseWindowsList(clm.stdout)
      const procs = list.procs
      console.log(`[windows-proof] Constrained Language Mode (__PSLockdownPolicy 4): full list of ${procs.length} processes in ${(clm.ms / 1000).toFixed(1)} s, ${list.dropped} unread; FullLanguage ${fullProcs.length} in ${(full.ms / 1000).toFixed(1)} s`)
      expect(list.dropped).toBe(0)
      expect(list.complete).toBe(true)
      everyLineReads(clm.stdout)
      // Every byte locked-down PowerShell wrote is printable ASCII (or a line break), whatever the code page.
      expect(clm.stdout).toMatch(/^[\x20-\x7E\r\n]*$/)
      // The scoped list (1.64.5): this worker and the agent-tagged process at least, never the whole machine.
      expect(procs.length).toBeGreaterThanOrEqual(2)
      expect(clm.ms).toBeLessThan(60_000)
      expect(full.ms).toBeLessThan(60_000)
      // A full list: this very vitest worker is in it with its command line, its parent, its start and its CPU.
      const self = procs.find((p) => p.pid === process.pid)
      const fullSelf = fullProcs.find((p) => p.pid === process.pid)
      expect(self?.cmd).toMatch(/node/i)
      expect(self?.ppid).toBeGreaterThan(0)
      expect(self?.ppid).toBe(fullSelf?.ppid)
      // The start time from `Get-Date -Format o` (an ISO string) against FullLanguage's milliseconds: well inside the
      // 2 s a kill allows (CREATED_TOLERANCE).
      expect(self?.created).toBeGreaterThan(0)
      const apart = Math.abs((self?.created ?? 0) - (fullSelf?.created ?? 0))
      console.log(`[windows-proof] start time in Constrained Language Mode vs FullLanguage: ${apart} ms apart`)
      expect(apart).toBeLessThanOrEqual(2_000)
      expect(self?.cpuSec).toBeGreaterThan(0)
      // The non-ASCII process is listed, under its own pid, with a `?` for each character outside ASCII.
      const mine = procs.find((p) => p.pid === child.pid)
      console.log(`[windows-proof] the non-ASCII process in Constrained Language Mode: ${JSON.stringify({ name: mine?.name, cmd: mine?.cmd.slice(-70) })}`)
      expect(mine?.name).toBe(asAscii)
      expect(mine?.cmd).toContain('termpolis-proof-claude-caf?-?-?')
      expect(mine?.cmd).not.toMatch(/termpolis-proof-\?-\?-[ik]/i)
      expect(mine?.cmd).toContain(`${asAscii}.exe`)
      // The same processes. Tolerance: a process may exit between the two scans (at most 5% of the first list), and
      // one may start (only those started after the first scan began). Anything older that the second scan lists
      // was running during the first and must be in it: no tolerance there.
      const fullIds = new Set(fullProcs.map((p) => p.pid))
      const ids = new Set(procs.map((p) => p.pid))
      const gone = [...fullIds].filter((id) => !ids.has(id))
      const missed = procs.filter((p) => !fullIds.has(p.pid) && p.created > 0 && p.created < fullStart - 2_000).map((p) => p.pid)
      console.log(`[windows-proof] Constrained Language Mode vs FullLanguage: ${gone.length} exited between, ${ids.size - (fullIds.size - gone.length)} started between, ${missed.length} older missed`)
      expect(missed).toEqual([])
      expect(gone.length).toBeLessThanOrEqual(Math.max(3, Math.ceil(fullIds.size * 0.05)))

      // Japanese CP932, where the second byte of the name's first character is a backslash: still every row, the
      // same `?` name.
      const cp932 = await scanScript(windowsScanScript(0, process.pid), true, 932)
      expect(cp932.head).toMatch(/\b932\b/)
      expect(cp932.mode).toBe('ConstrainedLanguage')
      const jp = parseWindowsList(cp932.stdout)
      console.log(`[windows-proof] Constrained Language Mode on code page 932 (${cp932.head.trim()}): ${jp.procs.length} processes in ${(cp932.ms / 1000).toFixed(1)} s, ${jp.dropped} unread`)
      expect(jp.dropped).toBe(0)
      expect(jp.complete).toBe(true)
      everyLineReads(cp932.stdout)
      expect(jp.procs.length).toBeGreaterThanOrEqual(2)
      expect(cp932.ms).toBeLessThan(60_000)
      expect(cp932.stdout).toMatch(/^[\x20-\x7E\r\n]*$/)
      expect(jp.procs.find((p) => p.pid === child.pid)?.name).toBe(asAscii)
      expect(jp.procs.find((p) => p.pid === process.pid)?.ppid).toBe(fullSelf?.ppid)
    } finally {
      child.kill()
      await unlock()
      await new Promise((r) => setTimeout(r, 500))
      rmSync(exe, { force: true, maxRetries: 10, retryDelay: 200 })
    }
  }, 600_000)

  it('leaves the machine as it found it: the policy is gone and a fresh PowerShell starts in FullLanguage', async () => {
    expect(await policyState()).toBe('absent')
    const { stdout } = await promisify(execFile)(PS, ['-NoProfile', '-NonInteractive', '-Command', '$ExecutionContext.SessionState.LanguageMode'], { windowsHide: true })
    expect(stdout.trim()).toBe('FullLanguage')
  }, 60_000)
})

describe.runIf(gate === 'refuse')('Settings ▸ Processes under Windows lockdown, on a runner that did not opt in', () => {
  it('is run only by the step that runs it alone', () => {
    throw new Error(
      `stuckProcessesLockdownProof locks down every PowerShell on this machine while it runs, so it must run in a vitest process of its own: ` +
        `exclude it from this run and run it alone with ${LOCKDOWN_OPT_IN}=1, as test.yml does.`,
    )
  })
})

describe.runIf(gate === 'skip')('Settings ▸ Processes under Windows lockdown, elsewhere', () => {
  // The note is the test's own name and a log line, so the report says the proof was skipped, never that it passed.
  it(`does not lock down this machine (${skipNote})`, () => {
    console.log(`[windows-proof] ${skipNote}`)
    expect(gate).toBe('skip')
    expect(skipNote).toMatch(/^lockdown proof skipped: /)
  })
})
