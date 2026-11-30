// The Job Object addon stays on the endpoint-security line (PRC2 round 1). It runs inside Termpolis.exe on
// machines watched by endpoint detection, so it must never do what process-dumping and injection tools do:
// list processes or a job's members, read or write another process's memory, or start a thread in one.
//   1. by name, over every source file of the addon and over winJob.ts (any OS, no build needed);
//   2. through the built module's import table (Windows CI, where test.yml and the Unit run build it first):
//      kernel32 is the only DLL it links, N-API comes from the host (node.exe, delay-loaded), and no import
//      on the deny list is there.
// endpointActivityGuard test 5 (round 2) takes this over for the packaged app.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'fs'
import { join, resolve } from 'path'

const ROOT = resolve(__dirname, '..', '..')
const NATIVE = join(ROOT, 'native', 'winjob')
const ADDON = join(NATIVE, 'build', 'Release', 'termpolis_winjob.node')

// Names that must never appear. A prefix entry (ending in *) bans every name that starts with it.
const FORBIDDEN = [
  'CreateToolhelp32Snapshot',
  'Process32*',
  'Thread32*',
  'Module32*',
  'EnumProcesses',
  'K32EnumProcesses',
  'NtQuerySystemInformation',
  'ZwQuerySystemInformation',
  'JobObjectBasicProcessIdList',
  'PROCESS_VM_*',
  'PROCESS_ALL_ACCESS',
  'PROCESS_CREATE_THREAD',
  'PROCESS_DUP_HANDLE',
  'CreateRemoteThread*',
  'ReadProcessMemory',
  'WriteProcessMemory',
  'VirtualAllocEx',
  'VirtualProtectEx',
  'tlhelp32',
  'psapi',
  'winternl',
]

function matches(text: string, entry: string): string[] {
  const re = entry.endsWith('*')
    ? new RegExp(`${entry.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\w*`, 'gi')
    : new RegExp(`\\b${entry}\\b`, 'gi')
  return text.match(re) ?? []
}

function sourceFiles(): string[] {
  return readdirSync(NATIVE, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(NATIVE, e.name))
}

describe('the addon source (by name)', () => {
  it('has the sources the build needs', () => {
    expect(existsSync(join(NATIVE, 'winjob.c'))).toBe(true)
    expect(existsSync(join(NATIVE, 'binding.gyp'))).toBe(true)
    expect(readFileSync(join(NATIVE, 'binding.gyp'), 'utf8')).toMatch(/"target_name":\s*"termpolis_winjob"/)
  })

  it('names nothing on the deny list, in the addon or in winJob.ts', () => {
    const hits: string[] = []
    for (const file of [...sourceFiles(), join(ROOT, 'src', 'main', 'winJob.ts')]) {
      const text = readFileSync(file, 'utf8')
      for (const entry of FORBIDDEN) for (const m of matches(text, entry)) hits.push(`${file}: ${m}`)
    }
    expect(hits).toEqual([])
  })

  it('the deny-list matcher finds what it is meant to (self-check)', () => {
    expect(matches('x = PROCESS_VM_READ | PROCESS_VM_WRITE', 'PROCESS_VM_*')).toEqual(['PROCESS_VM_READ', 'PROCESS_VM_WRITE'])
    expect(matches('Process32FirstW(h)', 'Process32*')).toEqual(['Process32FirstW'])
    expect(matches('CreateRemoteThreadEx', 'CreateRemoteThread*')).toEqual(['CreateRemoteThreadEx'])
    expect(matches('#include <TlHelp32.h>', 'tlhelp32')).toEqual(['TlHelp32'])
    expect(matches('EnumProcessesX', 'EnumProcesses')).toEqual([])
  })

  it('includes windows.h and node_api.h and nothing else', () => {
    const c = readFileSync(join(NATIVE, 'winjob.c'), 'utf8')
    expect([...c.matchAll(/^\s*#\s*include\s*[<"]([^>"]+)[>"]/gm)].map((m) => m[1].toLowerCase())).toEqual(['windows.h', 'node_api.h'])
  })

  it('opens a process with exactly PROCESS_SET_QUOTA | PROCESS_TERMINATE, and only once', () => {
    const c = readFileSync(join(NATIVE, 'winjob.c'), 'utf8')
    const opens = [...c.matchAll(/OpenProcess\s*\(([^,]+),/g)].map((m) => m[1].replace(/\s+/g, ' ').trim())
    expect(opens).toEqual(['PROCESS_SET_QUOTA | PROCESS_TERMINATE'])
    expect(c).not.toMatch(/OpenThread|DuplicateHandle|PROCESS_QUERY/)
  })

  it('sets KILL_ON_JOB_CLOSE and DIE_ON_UNHANDLED_EXCEPTION and no breakaway limit', () => {
    const c = readFileSync(join(NATIVE, 'winjob.c'), 'utf8')
    const flags = [...c.matchAll(/JOB_OBJECT_LIMIT_\w+/g)].map((m) => m[0])
    expect([...new Set(flags)].sort()).toEqual(['JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION', 'JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE'])
    expect(c).not.toMatch(/BREAKAWAY/)
    // The job is unnamed and its handle not inheritable.
    expect(c).toMatch(/CreateJobObjectW\(NULL, NULL\)/)
  })
})

// --- PE import table (the built addon) ---

interface Imports { dlls: Record<string, string[]>; delayed: Record<string, string[]> }

function readImports(file: string): Imports {
  const b = readFileSync(file)
  const pe = b.readUInt32LE(0x3c)
  if (b.readUInt32LE(pe) !== 0x4550) throw new Error('not a PE file')
  const coff = pe + 4
  const sections = b.readUInt16LE(coff + 2)
  const optSize = b.readUInt16LE(coff + 16)
  const opt = coff + 20
  if (b.readUInt16LE(opt) !== 0x20b) throw new Error('not PE32+ (x64)')
  const dir = (i: number): { rva: number; size: number } => ({ rva: b.readUInt32LE(opt + 112 + i * 8), size: b.readUInt32LE(opt + 116 + i * 8) })
  const table = opt + optSize
  const off = (rva: number): number => {
    for (let s = 0; s < sections; s++) {
      const h = table + s * 40
      const va = b.readUInt32LE(h + 12)
      const span = Math.max(b.readUInt32LE(h + 8), b.readUInt32LE(h + 16))
      if (rva >= va && rva < va + span) return rva - va + b.readUInt32LE(h + 20)
    }
    throw new Error(`rva ${rva} in no section`)
  }
  const cstr = (rva: number): string => { const o = off(rva); return b.toString('latin1', o, b.indexOf(0, o)) }
  const names = (thunkRva: number): string[] => {
    const out: string[] = []
    for (let o = off(thunkRva); ; o += 8) {
      const t = b.readBigUInt64LE(o)
      if (t === 0n) break
      out.push(t & (1n << 63n) ? `#${Number(t & 0xffffn)}` : cstr(Number(t & 0x7fffffffn) + 2))
    }
    return out
  }
  const res: Imports = { dlls: {}, delayed: {} }
  const imp = dir(1)
  if (imp.rva) {
    for (let o = off(imp.rva); ; o += 20) {
      const nameRva = b.readUInt32LE(o + 12)
      if (nameRva === 0) break
      const oft = b.readUInt32LE(o)
      res.dlls[cstr(nameRva)] = names(oft || b.readUInt32LE(o + 16))
    }
  }
  const delay = dir(13)
  if (delay.rva) {
    for (let o = off(delay.rva); ; o += 32) {
      const nameRva = b.readUInt32LE(o + 4)
      if (nameRva === 0) break
      res.delayed[cstr(nameRva)] = names(b.readUInt32LE(o + 16))
    }
  }
  return res
}

// Built in CI only (no node-gyp build on the laptop): on Windows CI a missing build FAILS, elsewhere this skips.
const onWindowsCi = process.platform === 'win32' && process.env.CI === 'true'

describe.skipIf(!onWindowsCi)('the built addon (import table, Windows CI)', () => {
  it('is built (test.yml and the Unit run build native/winjob before the tests)', () => {
    expect(existsSync(ADDON), `${ADDON} is missing: the Windows unit job must run node-gyp rebuild -C native/winjob first`).toBe(true)
  })

  it('links kernel32 only, takes N-API from the host, and imports nothing on the deny list', () => {
    const { dlls, delayed } = readImports(ADDON)
    console.log(`[winjob imports] ${JSON.stringify({ dlls, delayed })}`)
    expect(Object.keys(dlls).map((d) => d.toLowerCase())).toEqual(['kernel32.dll'])
    expect(Object.keys(delayed).map((d) => d.toLowerCase())).toEqual(['node.exe'])
    expect(delayed[Object.keys(delayed)[0]].every((n) => n.startsWith('napi_'))).toBe(true)
    const kernel32 = dlls[Object.keys(dlls)[0]]
    for (const needed of ['CreateJobObjectW', 'SetInformationJobObject', 'AssignProcessToJobObject', 'TerminateJobObject', 'QueryInformationJobObject', 'OpenProcess', 'CloseHandle']) {
      expect(kernel32).toContain(needed)
    }
    const all = [...Object.values(dlls).flat(), ...Object.values(delayed).flat()]
    const hits = all.filter((n) => FORBIDDEN.some((entry) => matches(n, entry).length > 0))
    expect(hits).toEqual([])
  })
})
