// The Job Object addon stays on the endpoint-security line (PRC2 rounds 1 and 1b). It runs inside Termpolis.exe
// on machines watched by endpoint detection, so it must never do what process-dumping and injection tools do:
// list processes or a job's members, read or write another process's memory, or start a thread in one.
//   1. an ALLOW-list over every C/H source under native/winjob (recursively, and every source binding.gyp lists),
//      any OS, no build needed. A deny list of names can be dodged (a class by number, a name built by `##` or
//      split across strings, a call through a pointer), so instead:
//        - every identifier is on a closed list, and the Win32 calls on it are a fixed few, each only ever
//          called directly by name (never taken as a value, so never aliased);
//        - nothing is called through a pointer, a member, an index or a parenthesised expression;
//        - the preprocessor lines are exactly the six the file needs (no macro can build or rename anything),
//          with no `##`, no line splice, no digraph or trigraph, no escapes and no adjacent string literals;
//        - each job information class is the one named constant its call needs, never a number or a cast;
//        - OpenProcess asks for exactly PROCESS_SET_QUOTA | PROCESS_TERMINATE;
//      and the deny list below still runs over the raw text (comments included) and over winJob.ts.
//   2. the built module's import table (Windows CI, where test.yml and the Unit run build it first): pinned to
//      the exact kernel32 and node.exe (delay-loaded N-API) lists the reviewed build produced.
// endpointActivityGuard test 5 (round 2) takes this over for the packaged app.
import { describe, it, expect, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, relative, resolve, sep } from 'path'

vi.mock('electron', () => ({ app: undefined }))

import { RUN_CANCELLED_EXIT_CODE } from '../../src/main/winJob'
import { winjobNativeTestsRequired } from './_winjobGate'

const ROOT = resolve(__dirname, '..', '..')
const NATIVE = join(ROOT, 'native', 'winjob')
const ADDON = join(NATIVE, 'build', 'Release', 'termpolis_winjob.node')

// Names that must never appear in the source. A prefix entry (ending in *) bans every name that starts with it.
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

// Names the source may not even mention: run-time lookup of a call by name. The built module still imports
// them (see KERNEL32 below), from the static C runtime and the delay-load helper, so they are banned in the
// source only, never in the import table.
const SOURCE_ONLY = ['GetProcAddress', 'LoadLibrary*', 'GetModuleHandle*']

// --- the source: an allow-list ---

// Every extension a C compiler or the Windows toolchain would take as source, a header or an input file.
const C_SOURCE = /\.(c|h|cc|cpp|cxx|hpp|hh|hxx|inl|ipp|s|asm|def|rc|idl)$/i

/** Every file under `root`, recursively, except the build output (`<root>/build`). A link is listed, never followed. */
function walk(root: string): string[] {
  const out: string[] = []
  const visit = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) {
        if (!(dir === root && e.name === 'build')) visit(p)
      } else {
        out.push(p)
      }
    }
  }
  visit(root)
  return out.sort()
}

const rel = (root: string, file: string): string => relative(root, file).split(sep).join('/')
const readText = (file: string): string => readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

// The Win32 calls the addon may make. Each is only ever called directly by name, never taken as a value.
const WIN32_CALLS = [
  'AssignProcessToJobObject', 'CloseHandle', 'CreateJobObjectW', 'GetLastError', 'GetProcessHeap', 'HeapAlloc',
  'HeapFree', 'OpenProcess', 'QueryInformationJobObject', 'SetInformationJobObject', 'TerminateJobObject', 'ZeroMemory',
]
// The Win32 types, constants and struct members it may name.
const WIN32_NAMES = [
  'ActiveProcesses', 'BasicLimitInformation', 'DWORD', 'ERROR_INVALID_FUNCTION', 'ERROR_INVALID_HANDLE',
  'ERROR_INVALID_PARAMETER', 'ERROR_NOT_ENOUGH_MEMORY', 'FALSE', 'HANDLE', 'HEAP_ZERO_MEMORY',
  'JOBOBJECT_BASIC_ACCOUNTING_INFORMATION', 'JOBOBJECT_EXTENDED_LIMIT_INFORMATION',
  'JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION', 'JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE',
  'JobObjectBasicAccountingInformation', 'JobObjectExtendedLimitInformation', 'LimitFlags', 'NULL',
  'PROCESS_SET_QUOTA', 'PROCESS_TERMINATE',
]
const NAPI_CALLS = [
  'napi_check_object_type_tag', 'napi_create_double', 'napi_create_error', 'napi_create_external',
  'napi_create_string_utf8', 'napi_create_uint32', 'napi_define_properties', 'napi_get_cb_info', 'napi_get_undefined',
  'napi_get_value_double', 'napi_get_value_external', 'napi_set_named_property', 'napi_throw', 'napi_throw_error',
  'napi_throw_type_error', 'napi_type_tag_object', 'napi_typeof',
]
const NAPI_NAMES = [
  'NAPI_AUTO_LENGTH', 'NAPI_MODULE_INIT', 'napi_callback_info', 'napi_enumerable', 'napi_env', 'napi_external',
  'napi_number', 'napi_ok', 'napi_property_descriptor', 'napi_type_tag', 'napi_value', 'napi_valuetype',
]
const C_WORDS = ['bool', 'char', 'const', 'double', 'else', 'false', 'if', 'return', 'size_t', 'sizeof', 'static', 'struct', 'typedef', 'uint32_t', 'void']
// The file's own functions, and its own types, constants, variables and parameters.
const LOCAL_FUNCTIONS = ['close_job', 'finalize_job', 'throw_win32', 'unwrap_job', 'number_of', 'js_create_job', 'js_assign', 'js_terminate', 'js_active_count', 'js_close']
const LOCAL_NAMES = [
  'RunJob', 'WINJOB_ARG_ERROR', 'kRunCancelledExitCode', 'kRunJobTag', 'accounting', 'argc', 'args', 'code', 'data',
  'env', 'error', 'exports', 'external', 'handle', 'hint', 'info', 'job', 'js_code', 'js_message', 'limits', 'message',
  'number', 'pid', 'pid_value', 'process', 'props', 'result', 'tagged', 'type', 'undefined', 'value', 'win_error',
]
const VOCABULARY = new Set([...WIN32_CALLS, ...WIN32_NAMES, ...NAPI_CALLS, ...NAPI_NAMES, ...C_WORDS, ...LOCAL_FUNCTIONS, ...LOCAL_NAMES])
const CALLABLE = new Set([...WIN32_CALLS, ...NAPI_CALLS, ...LOCAL_FUNCTIONS, 'NAPI_MODULE_INIT', 'if', 'return', 'sizeof'])

// The preprocessor lines, exactly and in this order (string literals blanked to ""). No macro can build or rename a call.
const DIRECTIVES = ['#ifndef NAPI_VERSION', '#define NAPI_VERSION 8', '#endif', '#include <windows.h>', '#include <node_api.h>', '#define WINJOB_ARG_ERROR ""']

// The one information class each job call may pass: a named constant, never a number or a cast.
const INFO_CLASS: Record<string, string> = {
  SetInformationJobObject: 'JobObjectExtendedLimitInformation',
  QueryInformationJobObject: 'JobObjectBasicAccountingInformation',
}

/** The text with comments blanked (newlines kept) and string literals blanked to "", plus what could not be read. */
function lex(text: string): { code: string; problems: string[] } {
  const problems: string[] = []
  let code = ''
  let i = 0
  while (i < text.length) {
    if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2)
      if (end < 0) {
        problems.push('a comment that never ends')
        break
      }
      code += text.slice(i, end + 2).replace(/[^\n]/g, ' ')
      i = end + 2
    } else if (text.startsWith('//', i)) {
      const nl = text.indexOf('\n', i)
      const end = nl < 0 ? text.length : nl
      code += ' '.repeat(end - i)
      i = end
    } else if (text[i] === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== '"' && text[j] !== '\n') j++
      if (text[j] !== '"') {
        problems.push(`a string literal that runs past its line: ${text.slice(i, j)}`)
        break
      }
      code += '""'
      i = j + 1
    } else if (text[i] === "'") {
      problems.push(`a character literal: ${text.slice(i, i + 4)}`)
      code += ' '
      i++
    } else {
      code += text[i]
      i++
    }
  }
  return { code, problems }
}

/** The top-level arguments of every call to `name` in `code`, whitespace collapsed. */
function callsOf(code: string, name: string): string[][] {
  const out: string[][] = []
  for (const m of code.matchAll(new RegExp(`(?<![\\w])${name}\\s*\\(`, 'g'))) {
    const args: string[] = []
    let depth = 0
    let cur = ''
    for (let i = (m.index ?? 0) + m[0].length; i < code.length; i++) {
      const ch = code[i]
      if (ch === ')' && depth === 0) {
        args.push(cur)
        break
      }
      if (ch === ',' && depth === 0) {
        args.push(cur)
        cur = ''
        continue
      }
      if (ch === '(') depth++
      if (ch === ')') depth--
      cur += ch
    }
    out.push(args.map((a) => a.replace(/\s+/g, ' ').trim()))
  }
  return out
}

/** Everything that puts a C source outside the allow-list; [] when nothing does. */
function auditC(raw: string): string[] {
  const text = raw.replace(/\r\n/g, '\n')
  const { code: lexed, problems } = lex(text)
  // Characters that let a line mean something other than it reads: a backslash (an escape, or a line splice that
  // would turn the next line into part of a comment or a directive), a trigraph and the digraphs.
  if (text.includes('\\')) problems.push('a backslash (an escape or a line splice)')
  if (text.includes('??')) problems.push('a trigraph (??)')
  for (const line of lexed.split('\n')) if (/%:|<%|%>|<:|:>/.test(line)) problems.push(`a digraph: ${line.trim()}`)

  const directives: string[] = []
  const code = lexed
    .split('\n')
    .map((line) => {
      if (!/^\s*#/.test(line)) return line
      directives.push(line.trim().replace(/\s+/g, ' '))
      return ''
    })
    .join('\n')
  if (JSON.stringify(directives) !== JSON.stringify(DIRECTIVES)) problems.push(`preprocessor lines other than the fixed six: ${JSON.stringify(directives)}`)

  const lineRules: Array<[RegExp, string]> = [
    [/#/, 'a # outside the fixed preprocessor lines (## pasting or # stringizing)'],
    [/""\s*""/, 'adjacent string literals (a string split in two)'],
    [/\)\s*\(/, 'a call through a parenthesised expression or a cast'],
    [/\]\s*\(/, 'a call through an array element'],
    [/\(\s*\*/, 'a function-pointer declarator'],
  ]
  for (const line of code.split('\n')) for (const [re, what] of lineRules) if (re.test(line)) problems.push(`${what}: ${line.trim()}`)

  for (const m of code.matchAll(/(?<![\w])[A-Za-z_]\w*/g)) {
    const name = m[0]
    const at = m.index ?? 0
    if (!VOCABULARY.has(name)) {
      problems.push(`a name off the allow-list: ${name}`)
      continue
    }
    let b = at - 1
    while (b >= 0 && /\s/.test(code[b])) b--
    let a = at + name.length
    while (a < code.length && /\s/.test(code[a])) a++
    const before = b >= 0 ? code[b] : ''
    const after = code[a] ?? ''
    if (WIN32_CALLS.includes(name) && (after !== '(' || before === '.' || before === '>' || before === '&')) {
      problems.push(`${name} used other than as a direct call (offset ${at})`)
    }
    if (after === '(' && (!CALLABLE.has(name) || before === '.' || before === '>')) {
      problems.push(`a call to something that is not an allowed function: ${name} (offset ${at})`)
    }
  }

  for (const [call, cls] of Object.entries(INFO_CLASS)) {
    const calls = callsOf(code, call)
    if (calls.length !== 1 || calls[0][1] !== cls) problems.push(`${call} must be called once, with ${cls} as its class: ${JSON.stringify(calls)}`)
  }
  const opens = callsOf(code, 'OpenProcess')
  if (JSON.stringify(opens.map((c) => c.slice(0, 2).concat(String(c.length)))) !== JSON.stringify([['PROCESS_SET_QUOTA | PROCESS_TERMINATE', 'FALSE', '3']])) {
    problems.push(`OpenProcess must be called once, with exactly PROCESS_SET_QUOTA | PROCESS_TERMINATE and FALSE: ${JSON.stringify(opens)}`)
  }
  const creates = callsOf(code, 'CreateJobObjectW')
  if (JSON.stringify(creates) !== JSON.stringify([['NULL', 'NULL']])) problems.push(`CreateJobObjectW must be called once, as (NULL, NULL): ${JSON.stringify(creates)}`)
  const assigns = callsOf(code, 'AssignProcessToJobObject')
  if (assigns.length !== 1) problems.push(`AssignProcessToJobObject must be called once: ${JSON.stringify(assigns)}`)
  const terminates = callsOf(code, 'TerminateJobObject')
  if (terminates.length !== 1 || terminates[0][1] !== 'kRunCancelledExitCode') {
    problems.push(`TerminateJobObject must be called once, with kRunCancelledExitCode: ${JSON.stringify(terminates)}`)
  }
  return problems
}

describe('the addon source (an allow-list)', () => {
  it('is exactly binding.gyp and winjob.c (every file under native/winjob but the build output)', () => {
    expect(walk(NATIVE).map((f) => rel(NATIVE, f))).toEqual(['binding.gyp', 'winjob.c'])
  })

  it('every C or H source under native/winjob, at any depth, is inside the allow-list', () => {
    const sources = walk(NATIVE).filter((f) => C_SOURCE.test(f))
    expect(sources.length).toBeGreaterThan(0)
    for (const file of sources) expect(auditC(readText(file)), rel(NATIVE, file)).toEqual([])
  })

  it('the walk finds a source at any depth and skips only the top-level build folder (self-check)', () => {
    const root = mkdtempSync(join(tmpdir(), 'winjob-walk-'))
    try {
      mkdirSync(join(root, 'sub', 'build'), { recursive: true })
      mkdirSync(join(root, 'build', 'Release'), { recursive: true })
      writeFileSync(join(root, 'a.c'), '')
      writeFileSync(join(root, 'sub', 'x.h'), '')
      writeFileSync(join(root, 'sub', 'build', 'y.inl'), '')
      writeFileSync(join(root, 'build', 'Release', 'z.c'), '')
      expect(walk(root).map((f) => rel(root, f))).toEqual(['a.c', 'sub/build/y.inl', 'sub/x.h'])
      expect(walk(root).filter((f) => C_SOURCE.test(f))).toHaveLength(3)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('binding.gyp builds winjob.c alone, with the fixed defines and nothing else (no flags, libraries or includes)', () => {
    const gypText = readText(join(NATIVE, 'binding.gyp'))
    const gyp = JSON.parse(gypText.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n'))
    expect(gyp).toStrictEqual({
      targets: [
        {
          target_name: 'termpolis_winjob',
          defines: ['NAPI_VERSION=8', 'WIN32_LEAN_AND_MEAN', 'UNICODE', '_UNICODE'],
          conditions: [["OS=='win'", { sources: ['winjob.c'] }, { type: 'none' }]],
        },
      ],
    })
    const scanned = walk(NATIVE).filter((f) => C_SOURCE.test(f))
    for (const source of gyp.targets[0].conditions[0][1].sources as string[]) {
      const file = resolve(NATIVE, source)
      expect(rel(NATIVE, file).startsWith('..')).toBe(false)
      expect(scanned).toContain(file)
    }
  })

  it('ends a run with the "cancelled by Termpolis" code that winJob.ts names', () => {
    const c = readText(join(NATIVE, 'winjob.c'))
    const m = c.match(/^static const DWORD kRunCancelledExitCode = (0x[0-9A-Fa-f]+);$/m)
    expect(m, 'winjob.c declares kRunCancelledExitCode').not.toBeNull()
    expect(Number(m?.[1])).toBe(RUN_CANCELLED_EXIT_CODE)
  })

  it('names nothing on the deny list, in the addon or in winJob.ts, and no look-up of a call by name in the addon', () => {
    const hits: string[] = []
    for (const file of [...walk(NATIVE), join(ROOT, 'src', 'main', 'winJob.ts')]) {
      const text = readFileSync(file, 'utf8')
      for (const entry of [...FORBIDDEN, ...SOURCE_ONLY]) for (const m of matches(text, entry)) hits.push(`${file}: ${m}`)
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

// Each way round a name check the reviews listed (and the ones next to them) must put winjob.c outside the
// allow-list. A case counts only when it adds a problem the real file does not have.
describe('the allow-list catches each way round it (self-check)', () => {
  const real = readText(join(NATIVE, 'winjob.c'))
  const base = new Set(auditC(real))
  const mutate = (find: string, replace: string): string => {
    const at = real.indexOf(find)
    expect(at, `"${find}" must be in winjob.c`).toBeGreaterThanOrEqual(0)
    expect(real.indexOf(find, at + 1), `"${find}" must be in winjob.c only once`).toBe(-1)
    return real.slice(0, at) + replace + real.slice(at + find.length)
  }
  const DEFINE = '#define WINJOB_ARG_ERROR "ERR_WINJOB_ARG"'
  const TAG = 'static const napi_type_tag kRunJobTag'
  const IN_CLOSE = 'napi_get_undefined(env, &undefined);'
  const SET_CLASS = 'JobObjectExtendedLimitInformation, &limits'
  const QUERY_CLASS = 'JobObjectBasicAccountingInformation, &accounting'
  const cases: Array<[string, string, string]> = [
    ['the limit class by number', SET_CLASS, '9, &limits'],
    ['class 3 (the member list) by number', QUERY_CLASS, '3, &accounting'],
    ['class 3 by a cast', QUERY_CLASS, '(JOBOBJECTINFOCLASS)3, &accounting'],
    ['class 3 by arithmetic on the allowed constant', QUERY_CLASS, 'JobObjectBasicAccountingInformation - 2, &accounting'],
    ['a name split across two strings', '{ "createJob", NULL', '{ "Create" "Toolhelp32Snapshot", NULL'],
    ['## token pasting in a macro', DEFINE, `${DEFINE}\n#define WJ_CAT(a, b) a##b`],
    ['## in code', IN_CLOSE, `job ## code; ${IN_CLOSE}`],
    ['a function-pointer alias of a Win32 call', TAG, `static void* const kQuery = (void*)QueryInformationJobObject;\n${TAG}`],
    ['a function-pointer type', TAG, `typedef DWORD (*QueryFn)(HANDLE, DWORD);\n${TAG}`],
    ['the address of a Win32 call', IN_CLOSE, `number_of(env, (double)(size_t)&OpenProcess); ${IN_CLOSE}`],
    ['a Win32 call kept in a variable', IN_CLOSE, `data = OpenProcess; ${IN_CLOSE}`],
    ['a call looked up by name', IN_CLOSE, `GetProcAddress(GetModuleHandleW(NULL), "OpenProcess"); ${IN_CLOSE}`],
    ['a macro alias', DEFINE, `${DEFINE}\n#define QUERY QueryInformationJobObject`],
    ['a call to a function off the list', IN_CLOSE, `system(""); ${IN_CLOSE}`],
    ['a wide string with an escape', '{ "close", NULL', '{ L"clo\\x73e", NULL'],
    ['a call through a parenthesised expression', IN_CLOSE, `(job->handle)(job); ${IN_CLOSE}`],
    ['a call through an array element', IN_CLOSE, `args[0](job); ${IN_CLOSE}`],
    ['a call through a member', IN_CLOSE, `job->handle(job); ${IN_CLOSE}`],
    ['a line splice', DEFINE, '#define WINJOB_ARG_ERROR \\\n  "ERR_WINJOB_ARG"'],
    ['a digraph directive', DEFINE, `${DEFINE}\n%:define QUERY QueryInformationJobObject`],
    ['a trigraph directive', DEFINE, `${DEFINE}\n??=define QUERY QueryInformationJobObject`],
    ['a digraph subscript', IN_CLOSE, `args<:0:>(job); ${IN_CLOSE}`],
    ['a character literal', IN_CLOSE, `number_of(env, 'A'); ${IN_CLOSE}`],
    ['an extra process right', 'PROCESS_SET_QUOTA | PROCESS_TERMINATE', 'PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_VM_READ'],
    ['a second include', '#include <node_api.h>', '#include <node_api.h>\n#include <tlhelp32.h>'],
    ['a second job query', IN_CLOSE, `QueryInformationJobObject(job->handle, JobObjectBasicAccountingInformation, NULL, 0, NULL); ${IN_CLOSE}`],
    ['a second process open', IN_CLOSE, `OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, FALSE, 4); ${IN_CLOSE}`],
    ['a comment that never ends', IN_CLOSE, `/* ${IN_CLOSE}`],
  ]

  it.each(cases)('%s', (_what, find, replace) => {
    const added = auditC(mutate(find, replace)).filter((p) => !base.has(p))
    expect(added.length).toBeGreaterThan(0)
  })
})

describe('the native-test gate (P3)', () => {
  it('requires the native tests on Windows under GitHub Actions, whatever CI is set to', () => {
    for (const ci of [undefined, 'true', 'false', '0', '']) {
      const env: NodeJS.ProcessEnv = { GITHUB_ACTIONS: 'true' }
      if (ci !== undefined) env.CI = ci
      expect(winjobNativeTestsRequired('win32', env), `CI=${String(ci)}`).toBe(true)
    }
  })

  it('does not require them off Windows, or on Windows outside GitHub Actions', () => {
    expect(winjobNativeTestsRequired('linux', { GITHUB_ACTIONS: 'true', CI: 'true' })).toBe(false)
    expect(winjobNativeTestsRequired('darwin', { GITHUB_ACTIONS: 'true', CI: 'true' })).toBe(false)
    expect(winjobNativeTestsRequired('win32', { CI: 'true' })).toBe(false)
    expect(winjobNativeTestsRequired('win32', { GITHUB_ACTIONS: 'false', CI: 'true' })).toBe(false)
    expect(winjobNativeTestsRequired('win32', {})).toBe(false)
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

// The import table of the reviewed build (windows-latest, MSVC, node-gyp, static C runtime), sorted. Past the
// job calls in winjob.c, kernel32 here is what the static C runtime's start-up and exception handling and the
// delay-load helper (which resolves the N-API calls from the host) need. That is why GetProcAddress,
// LoadLibraryEx* and GetModuleHandle* are here while the source may not name them: the source never calls them,
// and this list pins the rest. A new toolchain or a new call changes the list and fails the test until someone
// reviews the change and re-pins it from the [winjob imports] line the test prints.
const KERNEL32 = [
  'AssignProcessToJobObject', 'CloseHandle', 'CreateFileW', 'CreateJobObjectW', 'DeleteCriticalSection',
  'EncodePointer', 'EnterCriticalSection', 'ExitProcess', 'FindClose', 'FindFirstFileExW', 'FindNextFileW',
  'FlsAlloc', 'FlsFree', 'FlsGetValue', 'FlsSetValue', 'FlushFileBuffers', 'FreeEnvironmentStringsW', 'FreeLibrary',
  'GetACP', 'GetCPInfo', 'GetCommandLineA', 'GetCommandLineW', 'GetConsoleMode', 'GetConsoleOutputCP',
  'GetCurrentProcess', 'GetCurrentProcessId', 'GetCurrentThreadId', 'GetEnvironmentStringsW', 'GetFileType',
  'GetLastError', 'GetModuleFileNameW', 'GetModuleHandleExW', 'GetModuleHandleW', 'GetOEMCP', 'GetProcAddress',
  'GetProcessHeap', 'GetStartupInfoW', 'GetStdHandle', 'GetStringTypeW', 'GetSystemInfo', 'GetSystemTimeAsFileTime',
  'HeapAlloc', 'HeapFree', 'HeapReAlloc', 'HeapSize', 'InitializeCriticalSectionEx', 'InitializeSListHead',
  'InterlockedFlushSList', 'IsDebuggerPresent', 'IsProcessorFeaturePresent', 'IsValidCodePage', 'LCMapStringW',
  'LeaveCriticalSection', 'LoadLibraryExA', 'LoadLibraryExW', 'MultiByteToWideChar', 'OpenProcess',
  'QueryInformationJobObject', 'QueryPerformanceCounter', 'RaiseException', 'RtlCaptureContext',
  'RtlLookupFunctionEntry', 'RtlPcToFileHeader', 'RtlUnwindEx', 'RtlVirtualUnwind', 'SetFilePointerEx',
  'SetInformationJobObject', 'SetLastError', 'SetStdHandle', 'SetUnhandledExceptionFilter', 'TerminateJobObject',
  'TerminateProcess', 'UnhandledExceptionFilter', 'VirtualProtect', 'VirtualQuery', 'WideCharToMultiByte',
  'WriteConsoleW', 'WriteFile',
]
// Delay-loaded from the host (node.exe is the name N-API modules link; Electron resolves it to itself).
const NODE_NAPI = [
  'napi_check_object_type_tag', 'napi_create_double', 'napi_create_error', 'napi_create_external',
  'napi_create_string_utf8', 'napi_create_uint32', 'napi_define_properties', 'napi_get_cb_info',
  'napi_get_undefined', 'napi_get_value_double', 'napi_get_value_external', 'napi_set_named_property', 'napi_throw',
  'napi_throw_error', 'napi_throw_type_error', 'napi_type_tag_object', 'napi_typeof',
]

function importDiff(actual: string[], expected: string[]): string {
  const added = actual.filter((n) => !expected.includes(n))
  const missing = expected.filter((n) => !actual.includes(n))
  return `added ${JSON.stringify(added)}, missing ${JSON.stringify(missing)}`
}

// Built in CI only (no node-gyp build on the laptop). Under GitHub Actions on Windows a missing build FAILS,
// whatever CI is set to (see _winjobGate.ts); everywhere else this skips.
describe.skipIf(!winjobNativeTestsRequired())('the built addon (import table, Windows CI)', () => {
  it('is built (test.yml and the Unit run build native/winjob before the tests)', () => {
    expect(existsSync(ADDON), `${ADDON} is missing: the Windows unit job must run node-gyp rebuild -C native/winjob first`).toBe(true)
  })

  it('imports exactly the reviewed kernel32 list and N-API from the host, and nothing on the deny list', () => {
    const { dlls, delayed } = readImports(ADDON)
    console.log(`[winjob imports] ${JSON.stringify({ dlls, delayed })}`)
    expect(Object.keys(dlls)).toEqual(['KERNEL32.dll'])
    expect(Object.keys(delayed)).toEqual(['node.exe'])
    const kernel32 = [...dlls['KERNEL32.dll']].sort()
    expect(kernel32, `kernel32 imports changed (${importDiff(kernel32, KERNEL32)}): review, then re-pin KERNEL32`).toEqual(KERNEL32)
    const napi = [...delayed['node.exe']].sort()
    expect(napi, `N-API imports changed (${importDiff(napi, NODE_NAPI)}): review, then re-pin NODE_NAPI`).toEqual(NODE_NAPI)
    const all = [...Object.values(dlls).flat(), ...Object.values(delayed).flat()]
    const hits = all.filter((n) => FORBIDDEN.some((entry) => matches(n, entry).length > 0))
    expect(hits).toEqual([])
  })
})
