// The Job Object addon stays on the endpoint-security line (PRC2 rounds 1 and 1b). It runs inside Termpolis.exe
// on machines watched by endpoint detection, so it must never do what process-dumping and injection tools do:
// list processes or a job's members, read or write another process's memory, or start a thread in one.
//   1. an ALLOW-list over every C/H source under native/winjob (recursively, and every source binding.gyp lists),
//      any OS, no build needed. A deny list of names can be dodged (a class by number, a name built by `##` or
//      split across strings, a call through a pointer), so instead, over the source's TOKENS as the compiler
//      reads them (line splices joined, every comment one space even across lines, adjacent strings merged):
//        - every identifier is on a closed list;
//        - every function on it (Win32, N-API, C and the file's own) appears only as a direct call, its name
//          then "(", apart from the six value uses named in VALUE_USES (the five methods and the finalizer
//          handed to N-API), counted exactly; never its address or a member;
//        - nothing is called through a pointer: a call needs a function's name straight before "(", nothing
//          may follow ")" or "]" with "(", there is no "(*" declarator, the one typedef is the RunJob struct
//          token for token, and no type on the list is callable;
//        - nothing declares a Win32, N-API or C name (so no local shadows the information-class constants), also
//          after a comma that follows a brace initializer; a "{" after ")" opens only a function or if body, so no
//          compound literal can hide a declarator; there is no label or bit-field (every ":" closes a "?" in its
//          statement), so no label can hide one either;
//        - each of the file's own functions is defined once, at file scope, by its pinned signature, and its name is
//          declared nowhere else (a parameter of function type is a function pointer, C17 6.7.6.3p8);
//        - every use of a protected name (each Win32, N-API and shadowable C name, and the file's own functions,
//          type and constants) is pinned by its token context, 3 tokens either side (USES): a use no review pinned is
//          refused, and so is a pinned use that is gone. The declaration checks above recognise forms; this one does
//          not need to, so a declaration they cannot parse (after "struct <tag>" or a struct body, with no type at
//          all, ...) is still refused, and an edit to winjob.c must update USES in the same commit (R4a fix 3, R1);
//        - the N-API callback slots are pinned: the one property list token for token (the five methods, each in
//          its method slot, every other slot NULL), named only there and in the one napi_define_properties call,
//          and napi_create_external called once with finalize_job as its finalizer and NULL as its hint, so no
//          slot holds a pointer computed from anything else;
//        - the preprocessor lines are exactly the six the file needs (no macro can build or rename anything),
//          with no `##`, no line splice, no digraph or trigraph, no escapes, and no merged string that spells a
//          name on the deny list;
//        - binding.gyp is exactly the reviewed object: no include folders, defines past the fixed four, forced
//          includes or flags but /we4047 and /we4024 (node-gyp's own node and Windows SDK header folders are the
//          toolchain's). The two flags make MSVC refuse a pointer used as a number, such as a
//          `struct data *napi_ok = NULL;` shadow compared with a status or a pointer passed as an exit code; a
//          pointer passed as an information class needs no flag, since that already fails as C2440;
//        - every number is a plain integer (hex or decimal, an optional u/l/ll suffix) or a plain decimal such as
//          1.0, so no pp-number like `0x0e+CloseHandle` can hide a name from the audit (MSVC reads it as 0x0e +);
//        - each job information class is the one named constant its call needs, never a number or a cast;
//        - OpenProcess asks for exactly PROCESS_SET_QUOTA | PROCESS_TERMINATE;
//      and the deny list below still runs over the raw text (comments included) and over winJob.ts.
//      What a token allow-list cannot rule out: a write out of bounds (an index past an array, a pointer stepped off
//      its object) is undefined behaviour that could land anywhere, a callback slot included. That is for review,
//      as is the build environment: MSVC's INCLUDE and the other compiler variables come from the CI image, which is
//      trusted at that level, so the headers they find are out of scope here (PRC2 R4 ruling).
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
// Every function the file may name. Each may appear only as a direct call (the name, then "("), apart from VALUE_USES.
const FUNCTIONS = new Set([...WIN32_CALLS, ...NAPI_CALLS, ...LOCAL_FUNCTIONS])
// The only functions used as values, and how often: the five methods in the property list and the finalizer handed
// to napi_create_external. N-API calls them; nothing in the file can.
const VALUE_USES: Record<string, number> = { finalize_job: 1, js_active_count: 1, js_assign: 1, js_close: 1, js_create_job: 1, js_terminate: 1 }
// What may come straight before "(": a function, the module macro, or a keyword that takes parentheses.
const CALLABLE = new Set([...FUNCTIONS, 'NAPI_MODULE_INIT', 'if', 'return', 'sizeof'])
// The type names. A name right after one of these, or after static, const or struct (past any *), is being declared.
const TYPES = new Set([
  'DWORD', 'HANDLE', 'JOBOBJECT_BASIC_ACCOUNTING_INFORMATION', 'JOBOBJECT_EXTENDED_LIMIT_INFORMATION', 'RunJob', 'bool', 'char',
  'double', 'napi_callback_info', 'napi_env', 'napi_property_descriptor', 'napi_type_tag', 'napi_value', 'napi_valuetype',
  'size_t', 'uint32_t', 'void',
])
const DECLARES = new Set([...TYPES, 'static', 'const', 'struct'])
// What the file may declare: its own functions, types, constants, variables and parameters, never a Win32, N-API or
// C name (that would shadow it, as a local JobObjectBasicAccountingInformation = 3 would shadow the enum). A local
// function's name is declared only by its own definition (DEFINITIONS below), never in any other scope or form.
const DECLARABLE = new Set([...LOCAL_FUNCTIONS, ...LOCAL_NAMES])
// The one typedef, token for token. No other type can be made, so no name can be given a function or pointer type.
const TYPEDEF = 'typedef struct RunJob { HANDLE handle ; } RunJob ;'
// Each local function's one definition, token for token from "static" to its body's "{" (B-1). Its name is declared
// nowhere else: not as a parameter (a parameter of function type is a function pointer, C17 6.7.6.3p8, so calling
// it would reach any address), a K&R parameter, a local, a struct member or a prototype. The pin ends in ")" then
// "{", which opens a function body only at file scope (inside a block it may open only an if body); the audit asserts
// that too, requiring the match at brace depth 0, since a nested function is a compiler extension (GCC).
const METHOD = (fn: string): string => `static napi_value ${fn} ( napi_env env , napi_callback_info info ) {`
const DEFINITIONS: Record<string, string> = {
  close_job: 'static void close_job ( RunJob * job ) {',
  finalize_job: 'static void finalize_job ( napi_env env , void * data , void * hint ) {',
  throw_win32: 'static napi_value throw_win32 ( napi_env env , const char * code , const char * message , DWORD win_error ) {',
  unwrap_job: 'static RunJob * unwrap_job ( napi_env env , size_t argc , napi_value * args ) {',
  number_of: 'static napi_value number_of ( napi_env env , double value ) {',
  ...Object.fromEntries(['js_create_job', 'js_assign', 'js_terminate', 'js_active_count', 'js_close'].map((fn) => [fn, METHOD(fn)])),
}

// The preprocessor lines, exactly and in this order (string literals blanked to ""). No macro can build or rename a
// call, and the only headers are windows.h and node_api.h (the file calls nothing from the C standard library).
const DIRECTIVES = [
  '#ifndef NAPI_VERSION', '#define NAPI_VERSION 8', '#endif', '#include <windows.h>', '#include <node_api.h>',
  '#define WINJOB_ARG_ERROR ""',
]

// The one information class each job call may pass: a named constant, never a number or a cast.
const INFO_CLASS: Record<string, string> = {
  SetInformationJobObject: 'JobObjectExtendedLimitInformation',
  QueryInformationJobObject: 'JobObjectBasicAccountingInformation',
}

interface Token { kind: 'name' | 'number' | 'string' | 'punct'; text: string }

// R4a fix 3 (R1): the names whose every use is pinned. Every Win32 and N-API name, the C names a header defines
// (so a local could shadow them), and the file's own functions, type and constants. Not the C keywords (nothing can
// declare one) nor the locals and parameters (each is declared in its own function, by design).
const PROTECTED = new Set([...WIN32_CALLS, ...WIN32_NAMES, ...NAPI_CALLS, ...NAPI_NAMES, ...LOCAL_FUNCTIONS,
  'RunJob', 'WINJOB_ARG_ERROR', 'kRunCancelledExitCode', 'kRunJobTag', 'bool', 'false', 'size_t', 'uint32_t'])
// How many tokens either side of a use its pin holds.
const WINDOW = 3

/** Each use of a protected name, in file order, as "name: <up to 3 tokens> @ <up to 3 tokens>" (strings shown as ""). */
function usesOf(tokens: Token[]): string[] {
  const shown = tokens.map(spell)
  const uses: string[] = []
  tokens.forEach((t, k) => {
    if (t.kind !== 'name' || !PROTECTED.has(t.text)) return
    const around = [...shown.slice(Math.max(0, k - WINDOW), k), '@', ...shown.slice(k + 1, k + 1 + WINDOW)]
    uses.push(`${t.text}: ${around.join(' ')}`)
  })
  return uses
}

// Every use of a protected name in winjob.c as reviewed, in file order: usesOf over its tokens, so comments and
// line breaks are not part of it. An edit to winjob.c that adds, drops or moves a use updates this list with it.
const USES = `
RunJob: typedef struct @ { HANDLE handle
HANDLE: struct RunJob { @ handle ; }
RunJob: handle ; } @ ; static const
napi_type_tag: ; static const @ kRunJobTag = {
kRunJobTag: static const napi_type_tag @ = { 0x7465726d706f6c69ULL
DWORD: ; static const @ kRunCancelledExitCode = 0x20005450
kRunCancelledExitCode: static const DWORD @ = 0x20005450 ;
close_job: ; static void @ ( RunJob *
RunJob: void close_job ( @ * job )
NULL: -> handle != @ ) { CloseHandle
CloseHandle: NULL ) { @ ( job ->
NULL: -> handle = @ ; } }
finalize_job: } static void @ ( napi_env env
napi_env: void finalize_job ( @ env , void
RunJob: hint ) { @ * job =
RunJob: job = ( @ * ) data
NULL: ( job == @ ) return ;
close_job: ) return ; @ ( job )
HeapFree: job ) ; @ ( GetProcessHeap (
GetProcessHeap: ; HeapFree ( @ ( ) ,
napi_value: ; } static @ throw_win32 ( napi_env
throw_win32: } static napi_value @ ( napi_env env
napi_env: napi_value throw_win32 ( @ env , const
DWORD: * message , @ win_error ) {
napi_value: win_error ) { @ js_code , js_message
napi_create_string_utf8: ; if ( @ ( env ,
NAPI_AUTO_LENGTH: , code , @ , & js_code
napi_ok: js_code ) == @ && napi_create_string_utf8 (
napi_create_string_utf8: == napi_ok && @ ( env ,
NAPI_AUTO_LENGTH: , message , @ , & js_message
napi_ok: js_message ) == @ && napi_create_error (
napi_create_error: == napi_ok && @ ( env ,
napi_ok: error ) == @ ) { if
napi_create_uint32: { if ( @ ( env ,
uint32_t: env , ( @ ) win_error ,
napi_ok: number ) == @ ) { napi_set_named_property
napi_set_named_property: napi_ok ) { @ ( env ,
napi_throw: ) ; } @ ( env ,
napi_throw_error: } else { @ ( env ,
NULL: ; } return @ ; } static
RunJob: ; } static @ * unwrap_job (
unwrap_job: static RunJob * @ ( napi_env env
napi_env: * unwrap_job ( @ env , size_t
size_t: napi_env env , @ argc , napi_value
napi_value: size_t argc , @ * args )
napi_valuetype: args ) { @ type ; bool
bool: napi_valuetype type ; @ tagged = false
false: bool tagged = @ ; void *
NULL: * data = @ ; if (
napi_typeof: < 1 || @ ( env ,
napi_ok: type ) != @ || type !=
napi_external: || type != @ || napi_check_object_type_tag (
napi_check_object_type_tag: != napi_external || @ ( env ,
kRunJobTag: ] , & @ , & tagged
napi_ok: tagged ) != @ || ! tagged
napi_get_value_external: ! tagged || @ ( env ,
napi_ok: data ) != @ || data ==
NULL: || data == @ ) { napi_throw_type_error
napi_throw_type_error: NULL ) { @ ( env ,
WINJOB_ARG_ERROR: ( env , @ , "" )
NULL: ) ; return @ ; } return
RunJob: } return ( @ * ) data
napi_value: ; } static @ number_of ( napi_env
number_of: } static napi_value @ ( napi_env env
napi_env: napi_value number_of ( @ env , double
napi_value: value ) { @ result = NULL
NULL: napi_value result = @ ; napi_create_double (
napi_create_double: = NULL ; @ ( env ,
napi_value: ; } static @ js_create_job ( napi_env
js_create_job: } static napi_value @ ( napi_env env
napi_env: napi_value js_create_job ( @ env , napi_callback_info
napi_callback_info: napi_env env , @ info ) {
JOBOBJECT_EXTENDED_LIMIT_INFORMATION: info ) { @ limits ; RunJob
RunJob: JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits ; @ * job ;
napi_value: * job ; @ external ; HANDLE
HANDLE: napi_value external ; @ handle ; DWORD
DWORD: HANDLE handle ; @ error ; (
CreateJobObjectW: ; handle = @ ( NULL ,
NULL: = CreateJobObjectW ( @ , NULL )
NULL: ( NULL , @ ) ; if
NULL: ( handle == @ ) return throw_win32
throw_win32: NULL ) return @ ( env ,
GetLastError: , "" , @ ( ) )
ZeroMemory: ) ) ; @ ( & limits
BasicLimitInformation: ; limits . @ . LimitFlags =
LimitFlags: . BasicLimitInformation . @ = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE |
JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: . LimitFlags = @ | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION ;
JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION: = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | @ ; if (
SetInformationJobObject: if ( ! @ ( handle ,
JobObjectExtendedLimitInformation: ( handle , @ , & limits
GetLastError: { error = @ ( ) ;
CloseHandle: ( ) ; @ ( handle )
throw_win32: ) ; return @ ( env ,
RunJob: job = ( @ * ) HeapAlloc
HeapAlloc: RunJob * ) @ ( GetProcessHeap (
GetProcessHeap: ) HeapAlloc ( @ ( ) ,
HEAP_ZERO_MEMORY: ( ) , @ , sizeof (
RunJob: , sizeof ( @ ) ) ;
NULL: ( job == @ ) { CloseHandle
CloseHandle: NULL ) { @ ( handle )
throw_win32: ) ; return @ ( env ,
ERROR_NOT_ENOUGH_MEMORY: , "" , @ ) ; }
napi_create_external: ; if ( @ ( env ,
finalize_job: , job , @ , NULL ,
NULL: , finalize_job , @ , & external
napi_ok: external ) != @ ) { finalize_job
finalize_job: napi_ok ) { @ ( env ,
NULL: , job , @ ) ; return
throw_win32: ) ; return @ ( env ,
ERROR_INVALID_FUNCTION: , "" , @ ) ; }
napi_type_tag_object: } if ( @ ( env ,
kRunJobTag: external , & @ ) != napi_ok
napi_ok: kRunJobTag ) != @ ) { close_job
close_job: napi_ok ) { @ ( job )
throw_win32: ) ; return @ ( env ,
ERROR_INVALID_FUNCTION: , "" , @ ) ; }
napi_value: ; } static @ js_assign ( napi_env
js_assign: } static napi_value @ ( napi_env env
napi_env: napi_value js_assign ( @ env , napi_callback_info
napi_callback_info: napi_env env , @ info ) {
size_t: info ) { @ argc = 2
napi_value: = 2 ; @ args [ 2
napi_valuetype: 2 ] ; @ type ; double
DWORD: double pid_value ; @ pid ; RunJob
RunJob: DWORD pid ; @ * job ;
HANDLE: * job ; @ process ; DWORD
DWORD: HANDLE process ; @ result ; if
napi_get_cb_info: ; if ( @ ( env ,
NULL: , args , @ , NULL )
NULL: , NULL , @ ) != napi_ok
napi_ok: NULL ) != @ ) return NULL
NULL: napi_ok ) return @ ; job =
unwrap_job: ; job = @ ( env ,
NULL: ( job == @ ) return NULL
NULL: NULL ) return @ ; if (
napi_typeof: < 2 || @ ( env ,
napi_ok: type ) != @ || type !=
napi_number: || type != @ || napi_get_value_double (
napi_get_value_double: != napi_number || @ ( env ,
napi_ok: pid_value ) != @ ) { napi_throw_type_error
napi_throw_type_error: napi_ok ) { @ ( env ,
WINJOB_ARG_ERROR: ( env , @ , "" )
NULL: ) ; return @ ; } if
number_of: ) ) return @ ( env ,
ERROR_INVALID_PARAMETER: ( env , @ ) ; pid
DWORD: pid = ( @ ) pid_value ;
number_of: pid_value ) return @ ( env ,
ERROR_INVALID_PARAMETER: ( env , @ ) ; if
NULL: -> handle == @ ) return number_of
number_of: NULL ) return @ ( env ,
ERROR_INVALID_HANDLE: ( env , @ ) ; process
OpenProcess: ; process = @ ( PROCESS_SET_QUOTA |
PROCESS_SET_QUOTA: = OpenProcess ( @ | PROCESS_TERMINATE ,
PROCESS_TERMINATE: ( PROCESS_SET_QUOTA | @ , FALSE ,
FALSE: | PROCESS_TERMINATE , @ , pid )
NULL: ( process == @ ) return number_of
number_of: NULL ) return @ ( env ,
GetLastError: ( env , @ ( ) )
AssignProcessToJobObject: ; result = @ ( job ->
GetLastError: ? 0 : @ ( ) ;
CloseHandle: ( ) ; @ ( process )
number_of: ) ; return @ ( env ,
napi_value: ; } static @ js_terminate ( napi_env
js_terminate: } static napi_value @ ( napi_env env
napi_env: napi_value js_terminate ( @ env , napi_callback_info
napi_callback_info: napi_env env , @ info ) {
size_t: info ) { @ argc = 1
napi_value: = 1 ; @ args [ 1
RunJob: 1 ] ; @ * job ;
napi_get_cb_info: ; if ( @ ( env ,
NULL: , args , @ , NULL )
NULL: , NULL , @ ) != napi_ok
napi_ok: NULL ) != @ ) return NULL
NULL: napi_ok ) return @ ; job =
unwrap_job: ; job = @ ( env ,
NULL: ( job == @ ) return NULL
NULL: NULL ) return @ ; if (
NULL: -> handle == @ ) return number_of
number_of: NULL ) return @ ( env ,
ERROR_INVALID_HANDLE: ( env , @ ) ; return
number_of: ) ; return @ ( env ,
TerminateJobObject: ( env , @ ( job ->
kRunCancelledExitCode: -> handle , @ ) ? 0
GetLastError: ? 0 : @ ( ) )
napi_value: ; } static @ js_active_count ( napi_env
js_active_count: } static napi_value @ ( napi_env env
napi_env: napi_value js_active_count ( @ env , napi_callback_info
napi_callback_info: napi_env env , @ info ) {
size_t: info ) { @ argc = 1
napi_value: = 1 ; @ args [ 1
RunJob: 1 ] ; @ * job ;
JOBOBJECT_BASIC_ACCOUNTING_INFORMATION: * job ; @ accounting ; if
napi_get_cb_info: ; if ( @ ( env ,
NULL: , args , @ , NULL )
NULL: , NULL , @ ) != napi_ok
napi_ok: NULL ) != @ ) return NULL
NULL: napi_ok ) return @ ; job =
unwrap_job: ; job = @ ( env ,
NULL: ( job == @ ) return NULL
NULL: NULL ) return @ ; if (
NULL: -> handle == @ ) return number_of
number_of: NULL ) return @ ( env ,
ZeroMemory: 1 ) ; @ ( & accounting
QueryInformationJobObject: if ( ! @ ( job ->
JobObjectBasicAccountingInformation: -> handle , @ , & accounting
NULL: accounting ) , @ ) ) {
number_of: ) { return @ ( env ,
number_of: ; } return @ ( env ,
ActiveProcesses: ) accounting . @ ) ; }
napi_value: ; } static @ js_close ( napi_env
js_close: } static napi_value @ ( napi_env env
napi_env: napi_value js_close ( @ env , napi_callback_info
napi_callback_info: napi_env env , @ info ) {
size_t: info ) { @ argc = 1
napi_value: = 1 ; @ args [ 1
napi_value: 1 ] ; @ undefined = NULL
NULL: napi_value undefined = @ ; RunJob *
RunJob: = NULL ; @ * job ;
napi_get_cb_info: ; if ( @ ( env ,
NULL: , args , @ , NULL )
NULL: , NULL , @ ) != napi_ok
napi_ok: NULL ) != @ ) return NULL
NULL: napi_ok ) return @ ; job =
unwrap_job: ; job = @ ( env ,
NULL: ( job == @ ) return NULL
NULL: NULL ) return @ ; close_job (
close_job: return NULL ; @ ( job )
napi_get_undefined: job ) ; @ ( env ,
NAPI_MODULE_INIT: undefined ; } @ ( ) {
napi_property_descriptor: ( ) { @ props [ ]
NULL: { "" , @ , js_create_job ,
js_create_job: , NULL , @ , NULL ,
NULL: , js_create_job , @ , NULL ,
NULL: , NULL , @ , NULL ,
NULL: , NULL , @ , napi_enumerable ,
napi_enumerable: , NULL , @ , NULL }
NULL: , napi_enumerable , @ } , {
NULL: { "" , @ , js_assign ,
js_assign: , NULL , @ , NULL ,
NULL: , js_assign , @ , NULL ,
NULL: , NULL , @ , NULL ,
NULL: , NULL , @ , napi_enumerable ,
napi_enumerable: , NULL , @ , NULL }
NULL: , napi_enumerable , @ } , {
NULL: { "" , @ , js_terminate ,
js_terminate: , NULL , @ , NULL ,
NULL: , js_terminate , @ , NULL ,
NULL: , NULL , @ , NULL ,
NULL: , NULL , @ , napi_enumerable ,
napi_enumerable: , NULL , @ , NULL }
NULL: , napi_enumerable , @ } , {
NULL: { "" , @ , js_active_count ,
js_active_count: , NULL , @ , NULL ,
NULL: , js_active_count , @ , NULL ,
NULL: , NULL , @ , NULL ,
NULL: , NULL , @ , napi_enumerable ,
napi_enumerable: , NULL , @ , NULL }
NULL: , napi_enumerable , @ } , {
NULL: { "" , @ , js_close ,
js_close: , NULL , @ , NULL ,
NULL: , js_close , @ , NULL ,
NULL: , NULL , @ , NULL ,
NULL: , NULL , @ , napi_enumerable ,
napi_enumerable: , NULL , @ , NULL }
NULL: , napi_enumerable , @ } , }
napi_define_properties: ; if ( @ ( env ,
napi_ok: props ) != @ ) return NULL
NULL: napi_ok ) return @ ; return exports
`.trim().split('\n').map((line) => line.trim())

// C's punctuators of more than one character, longest first (maximal munch), digraphs included so they are seen.
const PUNCT = ['...', '<<=', '>>=', '->', '++', '--', '<<', '>>', '<=', '>=', '==', '!=', '&&', '||', '+=', '-=', '*=', '/=', '%=',
  '&=', '|=', '^=', '##', '<:', ':>', '<%', '%>', '%:']
const DIGRAPHS = new Set(['<:', ':>', '<%', '%>', '%:'])
const SINGLE = new Set('{}[]()<>;:,.?!~+-*/%^&|=#')

/**
 * A C source as the compiler reads it: lines joined at a backslash-newline first (translation phase 2), then
 * comments as one space each (even across lines), then tokens, with adjacent string literals merged into one (phase
 * 6). Directive lines are kept apart as text (strings shown as ""), so no token comes from them. Anything that could
 * make the source mean other than it reads is a problem: a backslash, a trigraph, a digraph, a character literal, a
 * # or ## outside a directive, a character outside C's basic set, a string or comment that never ends.
 */
function lex(raw: string): { tokens: Token[]; directives: string[]; problems: string[] } {
  const problems: string[] = []
  const unspliced = raw.replace(/\r\n/g, '\n')
  if (unspliced.includes('\\')) problems.push('a backslash (an escape or a line splice)')
  if (unspliced.includes('??')) problems.push('a trigraph (??)')
  const text = unspliced.replace(/\\\n/g, '')
  const read: Token[] = []
  const directives: string[] = []
  let directive: string | null = null
  let lineStart = true
  const emit = (t: Token, shown: string): void => {
    if (directive !== null) directive += shown
    else read.push(t)
  }
  const NAME = /[A-Za-z_]\w*/y
  const NUMBER = /(?:[0-9]|\.[0-9])(?:[eEpP][+-]|[\w.])*/y
  const PLAIN_INTEGER = /^(?:0[xX][0-9A-Fa-f]+|[0-9]+)(?:[uU]?(?:ll|LL|[lL])?|(?:ll|LL|[lL])[uU])$/
  const PLAIN_DECIMAL = /^[0-9]+\.[0-9]+$/
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\n') {
      if (directive !== null) directives.push(directive.trim().replace(/\s+/g, ' '))
      directive = null
      lineStart = true
      i++
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v' || ch === '\r') {
      if (directive !== null) directive += ' '
      i++
      continue
    }
    if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2)
      if (end < 0) {
        problems.push('a comment that never ends')
        break
      }
      if (directive !== null) directive += ' '
      i = end + 2
      continue
    }
    if (text.startsWith('//', i)) {
      const nl = text.indexOf('\n', i)
      i = nl < 0 ? text.length : nl
      continue
    }
    if (ch === '#' && lineStart && directive === null) {
      directive = '#'
      lineStart = false
      i++
      continue
    }
    lineStart = false
    if (ch === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== '"' && text[j] !== '\n') j++
      if (text[j] !== '"') {
        problems.push(`a string literal that runs past its line: ${text.slice(i, j)}`)
        break
      }
      emit({ kind: 'string', text: text.slice(i + 1, j) }, '""')
      i = j + 1
      continue
    }
    if (ch === "'") {
      problems.push(`a character literal: ${text.slice(i, i + 4)}`)
      i++
      continue
    }
    NAME.lastIndex = i
    const name = NAME.exec(text)
    if (name) {
      emit({ kind: 'name', text: name[0] }, name[0])
      i += name[0].length
      continue
    }
    NUMBER.lastIndex = i
    const number = NUMBER.exec(text)
    if (number) {
      // NUMBER follows C's pp-number grammar, so `0x0e+CloseHandle` is one token here, but MSVC reads it as
      // `0x0e + CloseHandle` (R4a fix 4): only the plain forms winjob.c uses are allowed.
      if (!PLAIN_INTEGER.test(number[0]) && !PLAIN_DECIMAL.test(number[0])) {
        problems.push(`a number that is not a plain integer or decimal literal: ${number[0]}`)
      }
      emit({ kind: 'number', text: number[0] }, number[0])
      i += number[0].length
      continue
    }
    const p = PUNCT.find((q) => text.startsWith(q, i)) ?? ch
    if (p.length === 1 && !SINGLE.has(p)) problems.push(`a character outside C's basic source set: ${JSON.stringify(p)}`)
    if (DIGRAPHS.has(p)) problems.push(`a digraph: ${p}`)
    if (directive === null && (p === '#' || p === '##')) problems.push(`a ${p} outside the fixed preprocessor lines (## pasting or # stringizing)`)
    emit({ kind: 'punct', text: p }, p)
    i += p.length
  }
  if (directive !== null) directives.push(directive.trim().replace(/\s+/g, ' '))
  const tokens: Token[] = []
  for (const t of read) {
    const last = tokens[tokens.length - 1]
    if (t.kind === 'string' && last?.kind === 'string') {
      problems.push(`adjacent string literals (a string split in two): "${last.text}" "${t.text}"`)
      last.text += t.text
    } else {
      tokens.push({ ...t })
    }
  }
  return { tokens, directives, problems }
}

/** A token as the checks spell it: a string is "". */
const spell = (t: Token): string => (t.kind === 'string' ? '""' : t.text)

/** The top-level arguments of every call to `name`, each as its tokens joined by single spaces. */
function callsOf(tokens: Token[], name: string): string[][] {
  const out: string[][] = []
  for (let k = 0; k < tokens.length; k++) {
    if (tokens[k].kind !== 'name' || tokens[k].text !== name || tokens[k + 1]?.text !== '(') continue
    const args: string[] = []
    let cur: string[] = []
    let depth = 0
    for (let j = k + 2; j < tokens.length; j++) {
      const t = spell(tokens[j])
      if (t === ')' && depth === 0) {
        args.push(cur.join(' '))
        break
      }
      if (t === ',' && depth === 0) {
        args.push(cur.join(' '))
        cur = []
        continue
      }
      if (t === '(') depth++
      if (t === ')') depth--
      cur.push(t)
    }
    out.push(args)
  }
  return out
}

/** The index of the opening bracket (`open`) that the closing one (`close`, at `at`) ends, or -1. */
function opening(tokens: Token[], at: number, open: string, close: string): number {
  let depth = 0
  for (let j = at; j >= 0; j--) {
    if (tokens[j].kind !== 'punct') continue
    if (tokens[j].text === close) depth++
    else if (tokens[j].text === open && --depth === 0) return j
  }
  return -1
}
const openingBrace = (tokens: Token[], at: number): number => opening(tokens, at, '{', '}')
const openingParen = (tokens: Token[], at: number): number => opening(tokens, at, '(', ')')

// The N-API callback slots, token for token (strings shown with their text): the five methods in the method slot of
// the one property list, every other slot NULL, and the finalizer in napi_create_external's finalizer slot. With
// VALUE_USES at one each, these are the only places a method or the finalizer appears, and no slot holds a pointer
// computed from anything else. `props` is named only here and in the one napi_define_properties call (4 times), so
// nothing can alias the list or write an element of it.
const PROPS_PIN = 'napi_property_descriptor props [ ] = { ' +
  [['createJob', 'js_create_job'], ['assign', 'js_assign'], ['terminate', 'js_terminate'], ['activeCount', 'js_active_count'], ['close', 'js_close']]
    .map(([name, fn]) => `{ "${name}" , NULL , ${fn} , NULL , NULL , NULL , napi_enumerable , NULL } , `).join('') + '} ;'
const EXTERNAL_PIN = [['env', 'job', 'finalize_job', 'NULL', '& external']]
const DEFINE_PIN = [['env', 'exports', 'sizeof ( props ) / sizeof ( props [ 0 ] )', 'props']]

/** Whether the comma at `k` separates declarators: the statement it is in, outside any brackets, starts with a type.
 *  A brace initializer (`= { ... }`, nested or not) is inside the statement, so the walk steps over it; any other
 *  "}" ends a block, and the statement starts after it. */
function commaDeclares(tokens: Token[], k: number): boolean {
  let depth = 0
  let j = k - 1
  for (; j >= 0; j--) {
    const t = spell(tokens[j])
    if (t === ')' || t === ']') depth++
    else if (t === '(' || t === '[') {
      if (depth === 0) return false
      depth--
    } else if (t === '}') {
      const open = openingBrace(tokens, j)
      if (open > 0 && tokens[open - 1].text === '=') j = open
      else if (depth === 0) break
    } else if (depth === 0 && (t === ';' || t === '{')) break
  }
  let s = j + 1
  while (s < k && (tokens[s].text === 'static' || tokens[s].text === 'const')) s++
  return s < k && tokens[s].kind === 'name' && TYPES.has(tokens[s].text)
}

/**
 * Everything that puts a C source outside the allow-list; [] when nothing does. `pinned` is the use pin (USES, the
 * reviewed file's); only the self-check of the other rules passes its own.
 */
function auditC(raw: string, pinned: string[] = USES): string[] {
  const { tokens, directives, problems } = lex(raw)
  if (JSON.stringify(directives) !== JSON.stringify(DIRECTIVES)) problems.push(`preprocessor lines other than the fixed six: ${JSON.stringify(directives)}`)

  // A string, once merged, may not spell a name on the deny list (a name looked up or built at run time).
  for (const t of tokens) {
    if (t.kind !== 'string') continue
    for (const entry of [...FORBIDDEN, ...SOURCE_ONLY]) for (const m of matches(t.text, entry)) problems.push(`a name on the deny list in a string: ${m}`)
  }

  const valueUses: Record<string, number> = {}
  const declaredAt: Record<string, number[]> = {}
  const depthAt: number[] = []
  let typedefs = 0
  let braces = 0
  let questions = 0
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]
    const prev = spell(tokens[k - 1] ?? { kind: 'punct', text: '' })
    const next = spell(tokens[k + 1] ?? { kind: 'punct', text: '' })
    depthAt[k] = braces
    if (t.kind === 'punct') {
      // No attribute: "[[" opens a C23 attribute, which could carry a compiler's own meaning ("::" inside one is
      // refused by the ":" rule below as well). winjob.c never indexes with an index.
      if (t.text === '[' && next === '[') problems.push(`a "[[", an attribute (token ${k})`)
      if (t.text === '(' && (prev === ')' || prev === ']')) problems.push(`a call through ${prev === ')' ? 'a parenthesised expression or a cast' : 'an array element'} (token ${k})`)
      if (t.text === '(' && next === '*') problems.push(`a function-pointer declarator (token ${k})`)
      // A "{" after ")" opens a function body (one of the file's own, at file scope) or an if body, nothing else:
      // a compound literal, (T){ ... }, would hide a declarator after it from commaDeclares.
      if (t.text === '{' && prev === ')') {
        const opener = tokens[openingParen(tokens, k - 1) - 1]?.text ?? ''
        const body = braces === 0 ? LOCAL_FUNCTIONS.includes(opener) || opener === 'NAPI_MODULE_INIT' : opener === 'if'
        if (!body) problems.push(`a "{" straight after ")" that opens no function or if body, as a compound literal does (token ${k})`)
      }
      if (t.text === '{') braces++
      if (t.text === '}') braces--
      // No label and no bit-field (I-1): every ":" closes a "?" opened in the same statement, and a statement ends
      // with none open. A label at a statement's start would hide a declarator after a comma from commaDeclares;
      // a ?: inside an initializer is part of the declaration, so commaDeclares does not stop at it. Only punctuator
      // tokens reach this: a string is one string token (a ":" in it never counts), a character literal is refused
      // by the lexer, and "::" lexes as two ":" tokens, the first of which closes no "?".
      if (t.text === '?') questions++
      if (t.text === ':') {
        if (questions > 0) questions--
        else problems.push(`a ":" that closes no "?" in its statement, a label or a bit-field (token ${k})`)
      }
      if ((t.text === ';' || t.text === '{' || t.text === '}') && questions > 0) {
        problems.push(`a "?" with no ":" in its statement (token ${k})`)
        questions = 0
      }
      continue
    }
    if (t.kind !== 'name') continue
    const name = t.text
    if (!VOCABULARY.has(name)) {
      problems.push(`a name off the allow-list: ${name}`)
      continue
    }
    if (name === 'typedef') typedefs++
    const member = prev === '.' || prev === '->'
    if (next === '(') {
      if (!CALLABLE.has(name) || member) problems.push(`a call to something that is not an allowed function: ${name} (token ${k})`)
    } else if (FUNCTIONS.has(name)) {
      // A function as a value: never its address or a member, and only the uses on VALUE_USES, counted below.
      if (member || prev === '&') problems.push(`${name} used other than as a direct call (token ${k})`)
      valueUses[name] = (valueUses[name] ?? 0) + 1
    }
    // A declaration: the name follows a type, static, const or struct, or a comma between declarators, past any "*"
    // or "(" (a declarator in brackets, F4a-1). A "(" that opens a call, an if or a sizeof follows a name that is not
    // a type, and a cast's first name is its type, so neither declares.
    let p = k - 1
    while (p >= 0 && (tokens[p].text === '*' || tokens[p].text === '(')) p--
    const declared = !TYPES.has(name) && !C_WORDS.includes(name) && p >= 0 &&
      ((tokens[p].kind === 'name' && DECLARES.has(tokens[p].text)) || (tokens[p].text === ',' && commaDeclares(tokens, p)))
    if (declared && !DECLARABLE.has(name)) problems.push(`a declaration of a name the file may not declare (a shadow): ${name} (token ${k})`)
    if (declared && LOCAL_FUNCTIONS.includes(name)) (declaredAt[name] ??= []).push(k)
    if (TYPES.has(name) && p >= 0 && tokens[p].kind === 'name' && TYPES.has(tokens[p].text)) problems.push(`two type names in a row: ${tokens[p].text} ${name} (token ${k})`)
  }
  for (const name of new Set([...Object.keys(valueUses), ...Object.keys(VALUE_USES)])) {
    if ((valueUses[name] ?? 0) !== (VALUE_USES[name] ?? 0)) {
      problems.push(`${name} used as a value ${valueUses[name] ?? 0} times, where only ${VALUE_USES[name] ?? 0} is allowed`)
    }
  }
  const at = tokens.findIndex((t) => t.text === 'typedef')
  const typedef = tokens.slice(at, at + 10).map(spell).join(' ')
  if (typedefs !== 1 || typedef !== TYPEDEF) problems.push(`a typedef other than the one RunJob struct (${typedefs} typedefs; the first reads ${typedef})`)

  // The callback slots (P4-1).
  const named = (name: string): number => tokens.filter((t) => t.kind === 'name' && t.text === name).length
  const at0 = tokens.findIndex((t) => t.kind === 'name' && t.text === 'napi_property_descriptor')
  let end = at0
  for (let depth = 0; at0 >= 0 && end < tokens.length; end++) {
    const t = tokens[end].text
    if (tokens[end].kind === 'punct' && t === '{') depth++
    if (tokens[end].kind === 'punct' && t === '}') depth--
    if (tokens[end].kind === 'punct' && t === ';' && depth === 0) break
  }
  const props = at0 < 0 ? '' : tokens.slice(at0, end + 1).map((t) => (t.kind === 'string' ? `"${t.text}"` : t.text)).join(' ')
  if (named('napi_property_descriptor') !== 1 || props !== PROPS_PIN) problems.push(`the property list must be exactly the reviewed five methods, declared once: ${props}`)
  // Each method is named exactly twice (F4a-4): its slot in the property list, pinned above, and its definition,
  // `static napi_value js_x (`. Any other name is a direct call or another declaration.
  for (const fn of LOCAL_FUNCTIONS.filter((f) => f.startsWith('js_'))) {
    const definitions = tokens.filter((t, k) => t.kind === 'name' && t.text === fn && tokens[k + 1]?.text === '(' &&
      tokens[k - 1]?.text === 'napi_value' && tokens[k - 2]?.text === 'static').length
    if (named(fn) !== 2 || definitions !== 1) {
      problems.push(`${fn} named ${named(fn)} times (${definitions} definitions), where only its definition and its property-list slot are allowed`)
    }
  }
  // B-1: each local function is defined once, by its pinned signature, and declared nowhere else.
  for (const fn of LOCAL_FUNCTIONS) {
    const pin = DEFINITIONS[fn]
    const before = pin.split(' ').indexOf(fn)
    const defs = tokens.flatMap((t, k) => (t.kind === 'name' && t.text === fn && k >= before && depthAt[k - before] === 0 &&
      tokens.slice(k - before, k - before + pin.split(' ').length).map(spell).join(' ') === pin ? [k] : []))
    if (defs.length !== 1) problems.push(`${fn} must be defined once, at file scope, as: ${pin} (${defs.length} found)`)
    for (const k of declaredAt[fn] ?? []) if (k !== defs[0]) problems.push(`${fn} declared other than as its own definition (token ${k})`)
  }
  if (named('props') !== 4) problems.push(`props named ${named('props')} times, where only 4 is allowed (its declaration and the napi_define_properties call)`)
  const defines = callsOf(tokens, 'napi_define_properties')
  if (JSON.stringify(defines) !== JSON.stringify(DEFINE_PIN)) problems.push(`napi_define_properties must be called once, with the one property list: ${JSON.stringify(defines)}`)
  const externals = callsOf(tokens, 'napi_create_external')
  if (JSON.stringify(externals) !== JSON.stringify(EXTERNAL_PIN)) {
    problems.push(`napi_create_external must be called once, as (env, job, finalize_job, NULL, &external): ${JSON.stringify(externals)}`)
  }

  const code = tokens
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

  // The use pin, as a multiset: each use in the file takes one matching pin; a use left over is unpinned, and a pin
  // left over is a use that is gone.
  const left = new Map<string, number>()
  for (const use of pinned) left.set(use, (left.get(use) ?? 0) + 1)
  const nameOf = (use: string): string => use.slice(0, use.indexOf(':'))
  const contextOf = (use: string): string => use.slice(use.indexOf(':') + 2)
  for (const use of usesOf(code)) {
    const n = left.get(use) ?? 0
    if (n > 0) left.set(use, n - 1)
    else problems.push(`an unpinned use of ${nameOf(use)}: ${contextOf(use)}`)
  }
  for (const [use, n] of left) for (let i = 0; i < n; i++) problems.push(`a pinned use of ${nameOf(use)} is missing: ${contextOf(use)}`)
  return problems
}

/** The code of a C source as its tokens run together (strings shown as ""), for exact order checks. */
const flat = (text: string): string => lex(text).tokens.map(spell).join('')

// binding.gyp, exactly as reviewed. node-gyp adds node's own header folders; this file may add nothing a compiler
// reads: no include folder that could put another windows.h or node_api.h first, no define past the fixed four
// (a define can rename any name), no forced include, library or second source, and no flag but the two that make
// MSVC warnings C4047 and C4024 errors (R4a fix 3, R1 part B): a pointer used as a number (a shadowed napi_ok
// compared with a status, or a shadowed kRunCancelledExitCode passed as TerminateJobObject's exit code) then fails
// the build, whatever the audit sees. A pointer passed as the information class needs no flag: that is C2440.
const GYP = {
  targets: [
    {
      target_name: 'termpolis_winjob',
      defines: ['NAPI_VERSION=8', 'WIN32_LEAN_AND_MEAN', 'UNICODE', '_UNICODE'],
      msvs_settings: { VCCLCompilerTool: { AdditionalOptions: ['/we4047', '/we4024'] } },
      conditions: [["OS=='win'", { sources: ['winjob.c'] }, { type: 'none' }]],
    },
  ],
}
const GYP_KEYS = new Set(['targets', 'target_name', 'defines', 'msvs_settings', 'VCCLCompilerTool', 'AdditionalOptions', 'conditions', 'sources', 'type'])

/** Everything that makes binding.gyp other than the reviewed one; [] when nothing does. */
function auditGyp(raw: string): string[] {
  let gyp: unknown
  try {
    gyp = JSON.parse(raw.replace(/\r\n/g, '\n').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n'))
  } catch (err) {
    return [`binding.gyp is not plain JSON: ${String(err)}`]
  }
  const problems: string[] = []
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) {
      v.forEach(visit)
    } else if (v !== null && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (!GYP_KEYS.has(k)) problems.push(`binding.gyp sets ${k}`)
        visit(x)
      }
    }
  }
  visit(gyp)
  if (JSON.stringify(gyp) !== JSON.stringify(GYP)) problems.push(`binding.gyp is not the reviewed one: ${JSON.stringify(gyp)}`)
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

  it('binding.gyp builds winjob.c alone, with the fixed defines, C4047 and C4024 as errors, and nothing else (no other flags, libraries or includes)', () => {
    const gypText = readText(join(NATIVE, 'binding.gyp'))
    expect(auditGyp(gypText)).toEqual([])
    const gyp = JSON.parse(gypText.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n'))
    expect(gyp).toStrictEqual(GYP)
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
  const ACCOUNTING = 'JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting;'
  const COUNT_PARAMS = 'js_active_count(napi_env env, napi_callback_info info)'
  // What the use pin (R1) says about a use no review pinned, and about a pinned use that is gone.
  const ASSIGN = '  result = AssignProcessToJobObject(job->handle, process) ? 0 : GetLastError();'
  const UNPINNED = (name: string): RegExp => new RegExp(`an unpinned use of ${name}: `)
  const MISSING = (name: string): RegExp => new RegExp(`a pinned use of ${name} is missing: `)
  const NOT_PLAIN = (number: string): RegExp => new RegExp(`a number that is not a plain integer or decimal literal: ${number}$`)
  // Each case: what it is, the text it replaces, its replacement, and (optionally) what a problem it adds must say.
  const cases: Array<[string, string, string, RegExp?]> = [
    // Round 3: what the line scan let through.
    ['a block-scope typedef that shadows a local function, and its name used as a pointer type (Opus R2)', IN_CLOSE,
      `{ typedef void* number_of(HANDLE, const char*); number_of* close_job = *(number_of**)data; close_job(NULL, ""); } ${IN_CLOSE}`],
    ['a block-local declaration that shadows the information-class constant', ACCOUNTING, `${ACCOUNTING}\n  DWORD JobObjectBasicAccountingInformation = 3;`,
      /JobObjectBasicAccountingInformation/],
    ['a parameter that shadows the information-class constant', COUNT_PARAMS, 'js_active_count(napi_env env, napi_callback_info JobObjectBasicAccountingInformation)',
      /JobObjectBasicAccountingInformation/],
    ['a name split across two strings on two lines', '{ "createJob", NULL', '{ "Create"\n      "Toolhelp32Snapshot", NULL', /CreateToolhelp32Snapshot/],
    ['a name split across two strings around a comment', '{ "createJob", NULL', '{ "Create" /* a note */ "Toolhelp32Snapshot", NULL', /CreateToolhelp32Snapshot/],
    ['a call through a parenthesised expression across a multi-line comment', IN_CLOSE, `(job->handle)/*\n*/(job); ${IN_CLOSE}`,
      /a call through a parenthesised expression/],
    ['a function-pointer declarator across a multi-line comment', IN_CLOSE, `DWORD (/*\n*/*data) = NULL; ${IN_CLOSE}`, /a function-pointer declarator/],
    ['a dollar sign in a name (MSVC takes it as part of the name)', IN_CLOSE, `data$x = NULL; ${IN_CLOSE}`, /outside C's basic source set/],
    ['a letter outside ASCII in a name', IN_CLOSE, `däta = NULL; ${IN_CLOSE}`, /outside C's basic source set/],
    ['an N-API call kept in a variable', IN_CLOSE, `data = napi_typeof; ${IN_CLOSE}`],
    ['a local function kept in a variable', IN_CLOSE, `data = close_job; ${IN_CLOSE}`, /close_job used as a value 1 times, where only 0/],
    ['a second value use of a method', '{ "close", NULL, js_close,', '{ "close", NULL, js_assign,', /js_assign used as a value 2 times, where only 1/],
    ['a shadow declared after a comma', '  DWORD pid;', '  DWORD pid, JobObjectExtendedLimitInformation;', /shadow\): JobObjectExtendedLimitInformation/],
    ['a local function that shadows a Win32 call', TAG, `static DWORD CloseHandle(HANDLE handle);\n${TAG}`, /shadow\): CloseHandle/],
    ['a local that redeclares a type name', ACCOUNTING, `${ACCOUNTING}\n  DWORD HANDLE = 0;`, /two type names in a row: DWORD HANDLE/],
    ['a second typedef, of allowed names only', TAG, `typedef DWORD number;\n${TAG}`, /a typedef other than the one RunJob struct/],
    ['the one typedef with another member', 'typedef struct RunJob {', 'typedef struct RunJob {\n  DWORD pid;', /a typedef other than the one RunJob struct/],
    ['the address of a method in place of the method', '{ "close", NULL, js_close,', '{ "close", NULL, &js_close,', /js_close used other than as a direct call/],
    ['a call to a member named like a local function', IN_CLOSE, `job->close_job(job); ${IN_CLOSE}`, /not an allowed function: close_job/],
    // Rounds 1 and 2.
    ['the limit class by number', SET_CLASS, '9, &limits'],
    ['class 3 (the member list) by number', QUERY_CLASS, '3, &accounting'],
    ['class 3 by a cast', QUERY_CLASS, '(JOBOBJECTINFOCLASS)3, &accounting'],
    ['class 3 by arithmetic on the allowed constant', QUERY_CLASS, 'JobObjectBasicAccountingInformation - 2, &accounting'],
    ['a name split across two strings', '{ "createJob", NULL', '{ "Create" "Toolhelp32Snapshot", NULL', /adjacent string literals/],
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
    ['a call through a parenthesised expression', IN_CLOSE, `(job->handle)(job); ${IN_CLOSE}`, /a call through a parenthesised expression/],
    ['a call through an array element', IN_CLOSE, `args[0](job); ${IN_CLOSE}`, /a call through an array element/],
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
    // Round 4a: a declarator in brackets (F4a-1), and a method named outside its definition and its slot (F4a-4).
    ['a shadow declared in brackets after a comma (Codex R4a)', '  DWORD pid;', '  DWORD pid, (JobObjectExtendedLimitInformation) = 9;',
      /shadow\): JobObjectExtendedLimitInformation/],
    ['a pointer shadow declared in brackets (Opus R4a)', '  DWORD pid;', '  DWORD pid;\n  DWORD *(JobObjectExtendedLimitInformation) = (DWORD*)9;',
      /shadow\): JobObjectExtendedLimitInformation/],
    ['a direct call to a method (Codex R4a)', IN_CLOSE, `js_assign(env, info); ${IN_CLOSE}`, /js_assign named 3 times/],
    ['a second declaration of a method', TAG, `static napi_value js_close(napi_env env, napi_callback_info info);\n${TAG}`, /js_close named 3 times/],
    ['a method defined without static', 'static napi_value js_close(', 'napi_value js_close(', /js_close named 2 times \(0 definitions\)/],
    // Round 4a, fix 2 (B-1): a local function's name declared other than as its own file-scope definition. A
    // parameter declared as a function is a function pointer (C17 6.7.6.3p8), so calling it reaches any address.
    ['a parameter that redeclares a local function, a function pointer (Opus R4a B-1)', 'static void close_job(RunJob* job) {',
      'static void close_job(RunJob* job, void number_of(void)) {', /number_of declared other than as its own definition/],
    ['a K&R parameter declaration that redeclares a local function', 'static void close_job(RunJob* job) {',
      'static void close_job(job, number_of) RunJob* job; void number_of(void); {', /number_of declared other than as its own definition/],
    ['a block-scope declaration of a local function', IN_CLOSE, `void number_of(void); ${IN_CLOSE}`, /number_of declared other than as its own definition/],
    ['a struct member named like a local function', IN_CLOSE, `struct RunJob { void number_of(void); } *tagged = NULL; ${IN_CLOSE}`,
      /number_of declared other than as its own definition/],
    ['a file-scope prototype of a local function', TAG, `static napi_value number_of(napi_env env, double value);
${TAG}`,
      /number_of declared other than as its own definition/],
    ['a local function defined with another signature', 'static void close_job(RunJob* job) {', 'static void close_job(RunJob* job, DWORD pid) {',
      /close_job must be defined once, at file scope, as: static void close_job \( RunJob \* job \) \{/],
    // Round 4a, fix 2 (I-1): no label at all, so none can start a statement that hides a declarator after a comma.
    ['a label in front of a declaration (Opus R4a I-1)', '  DWORD pid;', '  code: DWORD pid, JobObjectBasicAccountingInformation = 3;',
      /a ":" that closes no "\?" in its statement/],
    // Pins (they pass at base): an attribute with a name was refused before the "[[" rule (nodiscard is off the
    // list), "::" lexes as two ":" tokens, and the lexer refuses a character literal outright. The empty attribute
    // "[[]]" is the red for the "[[" rule (accepted at e0048b17, refused since 7599f93f).
    ['pin: an attribute (refused before the "[[" rule too)', IN_CLOSE, `[[nodiscard]] ${IN_CLOSE}`],
    ['pin: an empty attribute (the red for the "[[" rule at e0048b17)', IN_CLOSE, `[[]] ${IN_CLOSE}`, /a "\[\[", an attribute/],
    ['pin: an attribute with a scoped name (C23 "::")', IN_CLOSE, `[[msvc::noop]] ${IN_CLOSE}`, /a ":" that closes no "\?" in its statement/],
    ['pin: a ":" in a character literal', IN_CLOSE, `data = ':'; ${IN_CLOSE}`, /a character literal/],
    ['a bit-field', IN_CLOSE, `struct RunJob { DWORD pid : 3; } *tagged = NULL; ${IN_CLOSE}`, /a ":" that closes no "\?" in its statement/],
    ['a label after a "?" left open in an earlier statement', IN_CLOSE, `job ? 1; code: ${IN_CLOSE}`, /a "\?" with no ":" in its statement/],
    // Round 4a, fix 3 (R1): every use of a protected name (a Win32, N-API or C name, or the file's own function,
    // type or constant) is pinned by its token context, so a declaration the checks above cannot parse (after
    // "struct <tag>" or a struct body, or with no type at all) is still a use no review pinned. The reviewer's
    // inputs (Opus R4a fix 2 B-1 and I-1), each accepted by the audit at 7599f93f:
    ['a struct-tag pointer that shadows the information class (review B-1)', ACCOUNTING,
      `${ACCOUNTING}\n  struct data *JobObjectBasicAccountingInformation = (void*)3;`, UNPINNED('JobObjectBasicAccountingInformation')],
    ['an anonymous-struct pointer that shadows the information class', ACCOUNTING,
      `${ACCOUNTING}\n  struct { HANDLE handle; } *JobObjectBasicAccountingInformation = (void*)3;`, UNPINNED('JobObjectBasicAccountingInformation')],
    ['a struct-tag shadow of the information class after a comma', ACCOUNTING,
      `${ACCOUNTING}\n  struct data *tagged, *JobObjectBasicAccountingInformation = (void*)3;`, UNPINNED('JobObjectBasicAccountingInformation')],
    ['a struct-tag pointer that shadows napi_ok', ACCOUNTING, `${ACCOUNTING}\n  struct data *napi_ok = NULL;`, UNPINNED('napi_ok')],
    ['a struct-prefixed block-scope declaration of a local function (Q4)', ACCOUNTING, `${ACCOUNTING}\n  struct data number_of(void);`,
      UNPINNED('number_of')],
    ['an implicit-int file-scope declaration of a local function (P4)', TAG, `number_of(napi_env env, double value);\n${TAG}`,
      UNPINNED('number_of')],
    ['a static anonymous-struct file-scope declaration of a local function (P3)', TAG,
      `static struct { HANDLE handle; } number_of(void);\n${TAG}`, UNPINNED('number_of')],
    ['a second implicit-int body with a struct-typed function parameter (P8)', 'static void finalize_job(',
      'close_job(RunJob* job, struct { HANDLE handle; } number_of(void)) { number_of(); }\nstatic void finalize_job(', UNPINNED('number_of')],
    ['an anonymous-struct file-scope declaration of a Win32 call (P18)', TAG, `struct { HANDLE handle; } CloseHandle(void);\n${TAG}`,
      UNPINNED('CloseHandle')],
    // A pinned use that is gone, and one moved: the count of CloseHandle stays the same, its context does not.
    ['a pinned use removed (the process handle never closed)', '  CloseHandle(process);\n', '', MISSING('CloseHandle')],
    ['a pinned use moved (the process handle closed before the assign)', `${ASSIGN}\n  CloseHandle(process);`,
      `  CloseHandle(process);\n${ASSIGN}`, UNPINNED('CloseHandle')],
    // R4a fix 4 (review BLOCKING 1): a pp-number runs on through `e+`, so `0x0e+CloseHandle` was one number token and
    // hid the call from every name check, while MSVC builds it as `0x0e + CloseHandle(...)`.
    ['a call hidden in a hex pp-number (0x0e+CloseHandle, the job handle closed twice)', '    CloseHandle(job->handle);\n',
      '    CloseHandle(job->handle);\n    0x0e+CloseHandle(job->handle);\n', NOT_PLAIN('0x0e\\+CloseHandle')],
    ['a call hidden in a decimal pp-number (1e+CloseHandle)', '    CloseHandle(job->handle);\n',
      '    CloseHandle(job->handle);\n    1e+CloseHandle(job->handle);\n', NOT_PLAIN('1e\\+CloseHandle')],
    ['a call hidden in a pp-number that starts with a point (.0e+CloseHandle)', '    CloseHandle(job->handle);\n',
      '    CloseHandle(job->handle);\n    .0e+CloseHandle(job->handle);\n', NOT_PLAIN('\\.0e\\+CloseHandle')],
    ['a call hidden in a hex pp-number (0x0e+TerminateJobObject in finalize_job)', '  RunJob* job = (RunJob*)data;\n  (void)env;',
      '  RunJob* job = (RunJob*)data;\n  0x0e+TerminateJobObject(job->handle, 1);\n  (void)env;', NOT_PLAIN('0x0e\\+TerminateJobObject')],
    // R4a fix 4 (review IMPORTANT 1): the pin is a multiset, so a use repeated in a pinned context, or one of several
    // uses in the same context removed, is refused; a compare of sets would let both through.
    ['pin: a pinned use repeated in its own context (the job freed twice)', '  HeapFree(GetProcessHeap(), 0, job);\n}',
      '  HeapFree(GetProcessHeap(), 0, job);\n  HeapFree(GetProcessHeap(), 0, job);\n}', UNPINNED('HeapFree')],
    ['pin: one of several pinned uses in the same context removed (a limits failure that carries on)',
      '    return throw_win32(env, "ERR_WINJOB_LIMITS", "SetInformationJobObject failed", error);\n', '', MISSING('throw_win32')],
    // ...while a ?: in an initializer is read as part of the declaration, so a declarator after it is still seen.
    ['pin: a shadow declared after a comma that follows a ?: in an initializer', '  DWORD pid;',
      '  DWORD pid = 1 ? 2 : 3, JobObjectBasicAccountingInformation = 3;', /shadow\): JobObjectBasicAccountingInformation/],
  ]

  // R4a fix 4: the number rule allows each plain form winjob.c uses (and the plain suffixes) and nothing else.
  const numberProblems = (text: string): string[] => lex(text).problems.filter((p) => p.startsWith('a number'))
  it('pin: every plain integer and decimal form is allowed', () => {
    for (const plain of ['0', '8', '4294967295', '0x20005450', '0x7465726d706f6c69ULL', '1.0', '4294967295.0', '1u', '1l', '1ll', '1ull', '1LLU', '0XFFul']) {
      expect(numberProblems(`x = ${plain};`), plain).toEqual([])
    }
  })
  it('refuses any other number (an exponent, a float suffix, a lone point, a stray letter)', () => {
    for (const other of ['1e5', '1e+5', '1E-5', '0x1p3', '0x0e+x', '1.0f', '1.', '.5', '1.0e+0', '1lul', '0xg', '1_000']) {
      expect(numberProblems(`x = ${other};`), other).toEqual([`a number that is not a plain integer or decimal literal: ${other}`])
    }
  })

  it.each(cases)('%s', (_what, find, replace, says) => {
    const added = auditC(mutate(find, replace)).filter((p) => !base.has(p))
    expect(added.length).toBeGreaterThan(0)
    if (says) expect(added.some((p) => says.test(p)), JSON.stringify(added)).toBe(true)
  })

  // Round 4 (P4-1): a declarator hidden behind a brace initializer or a compound literal, and a computed pointer in
  // an N-API callback slot. Each case is a list of edits, applied in order (a `data` to hold the pointer, then its use).
  const mutateAll = (edits: Array<[string, string]>): string => edits.reduce((text, [find, replace]) => {
    const at = text.indexOf(find)
    expect(at, `"${find}" must be in winjob.c`).toBeGreaterThanOrEqual(0)
    expect(text.indexOf(find, at + 1), `"${find}" must be in winjob.c only once`).toBe(-1)
    return text.slice(0, at) + replace + text.slice(at + find.length)
  }, real)
  const PID = '  DWORD pid;'
  const INIT = 'NAPI_MODULE_INIT() {'
  const DATA_IN_INIT: [string, string] = [INIT, `${INIT}\n  void* data = NULL;`]
  const ASSIGN_ENTRY = '{ "assign", NULL, js_assign, NULL, NULL, NULL, napi_enumerable, NULL },'
  const CLOSE_ENTRY = '{ "close", NULL, js_close, NULL, NULL, NULL, napi_enumerable, NULL },'
  const EXTERNAL = '  napi_value external;'
  const CREATE_EXTERNAL = 'napi_create_external(env, job, finalize_job, NULL, &external)'
  const DEFINE_PROPS = 'if (napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props) != napi_ok) return NULL;'
  const slotCases: Array<[string, Array<[string, string]>, RegExp]> = [
    ['a shadow declared after a comma that follows a brace initializer (Codex R3)',
      [[PID, '  DWORD pid = {0}, JobObjectExtendedLimitInformation = 9;']], /shadow\): JobObjectExtendedLimitInformation/],
    ['a shadow declared after a comma that follows a nested brace initializer',
      [[PID, '  DWORD pid = { {0}, 1 }, JobObjectExtendedLimitInformation = 9;']], /shadow\): JobObjectExtendedLimitInformation/],
    ['a shadow declared after a comma that follows a compound literal',
      [[PID, '  DWORD pid = (DWORD){0}, JobObjectExtendedLimitInformation = 9;']], /a "\{" straight after "\)"/],
    ['a compound literal at file scope',
      [[INIT, `static DWORD spare = (DWORD){0};\n${INIT}`]], /a "\{" straight after "\)"/],
    ['a second property list, never handed to N-API',
      [[DEFINE_PROPS, `napi_property_descriptor hint[] = { { "close", NULL, js_close, NULL, NULL, NULL, napi_enumerable, NULL } };\n  ${DEFINE_PROPS}`]],
      /the property list/],
    ['a sixth property whose method is a computed pointer (Opus R3 I1)',
      [DATA_IN_INIT, [CLOSE_ENTRY, `${CLOSE_ENTRY}\n    { "data", NULL, data, NULL, NULL, NULL, napi_enumerable, NULL },`]], /the property list/],
    ['a method moved to the getter slot, with a computed pointer in the method slot',
      [DATA_IN_INIT, [ASSIGN_ENTRY, '{ "assign", NULL, data, js_assign, NULL, NULL, napi_enumerable, NULL },']], /the property list/],
    ['a method kept in a variable that the property list then holds',
      [[INIT, `${INIT}\n  void* data = js_close;`], [CLOSE_ENTRY, '{ "close", NULL, data, NULL, NULL, NULL, napi_enumerable, NULL },']], /the property list/],
    ['a method slot written through a cast of the property list',
      [[DEFINE_PROPS, `void* data = NULL;\n  ((void**)&props[0])[2] = data;\n  ${DEFINE_PROPS}`]], /props named 5 times/],
    ['a second property list handed to napi_define_properties',
      [[DEFINE_PROPS, `${DEFINE_PROPS}\n  void* data = NULL;\n  napi_property_descriptor hint[] = { { "data", NULL, data, NULL, NULL, NULL, napi_enumerable, NULL } };\n  napi_define_properties(env, exports, 1, hint);`]],
      /napi_define_properties must be called once/],
    ['a computed pointer as the finalizer, with the finalizer moved to the hint',
      [[EXTERNAL, `${EXTERNAL}\n  void* data = NULL;`], [CREATE_EXTERNAL, 'napi_create_external(env, job, data, finalize_job, &external)']], /napi_create_external must be called once/],
  ]
  it.each(slotCases)('%s', (_what, edits, says) => {
    const added = auditC(mutateAll(edits)).filter((p) => !base.has(p))
    expect(added.some((p) => says.test(p)), JSON.stringify(added)).toBe(true)
  })
  // B-1: a pinned definition's exact tokens inside a block (a nested function, a GCC extension) is not its definition.
  // A pin (refused at e0048b17 too, by the "{"-after-")" rule), so it asserts only that the audit refuses it.
  const nested = mutateAll([['static void close_job(RunJob* job) {', '{ static void close_job(RunJob* job) {'],
    ['static void finalize_job(', '} static void finalize_job(']])
  it('pin: a local function defined inside a block (a nested function) is refused', () => {
    expect(auditC(nested).filter((p) => !base.has(p)).length).toBeGreaterThan(0)
  })
  // The use pin refuses the nested case above on its own (the "{" changes close_job's context), so this case passes
  // the nested text's own uses as the pin and checks that the file-scope (depth) rule still refuses it by itself.
  it('pin: a local function defined inside a block, with its own uses pinned, is refused by the file-scope rule', () => {
    const added = auditC(nested, usesOf(lex(nested).tokens)).filter((p) => !base.has(p))
    expect(added.some((p) => /close_job must be defined once, at file scope/.test(p)), JSON.stringify(added)).toBe(true)
  })

  // Round 4a (F4a-1): the declaration look-back steps over "(" as well as "*", so a declarator in brackets counts. A
  // "(" that opens a call, an if, a sizeof or a cast still declares nothing: the name before it is not a type (and a
  // cast's first name is its type). Each pin puts a name the file may not declare straight after such a "(" and
  // must add no problem at all.
  const notDeclarations: Array<[string, string]> = [
    ['a call', 'number_of(ERROR_INVALID_PARAMETER, 0);'],
    ['a bracketed argument after a comma in a call', 'number_of(env, (ERROR_INVALID_PARAMETER));'],
    ['an if', 'if (ERROR_INVALID_PARAMETER) return NULL;'],
    ['a sizeof', 'number_of(env, (double)sizeof(ERROR_INVALID_PARAMETER));'],
    ['a cast', 'number_of(env, (DWORD)ERROR_INVALID_PARAMETER);'],
    ['a pointer cast', 'number_of(env, (DWORD*)ERROR_INVALID_PARAMETER);'],
  ]
  // These statements add uses of protected names on purpose; they check the declaration rules alone, so each passes
  // its own text's uses as the pin (the use pin has its own cases above).
  const ownPin = (text: string): string[] => auditC(text, usesOf(lex(text).tokens)).filter((p) => !base.has(p))
  it.each(notDeclarations)('a "(" that opens %s declares nothing', (_what, statement) => {
    expect(ownPin(mutate(IN_CLOSE, `${statement} ${IN_CLOSE}`))).toEqual([])
  })
  // I-1 pins (they pass at base): a ":" in a string is no label, and a ?: in an expression closes in its statement.
  const colonPins: Array<[string, string]> = [
    ['a ":" in a string', 'throw_win32(env, "a:b", "c::d", 0);'],
    ['a ?: in an argument', 'number_of(env, ERROR_INVALID_PARAMETER ? 1 : 0);'],
  ]
  it.each(colonPins)('pin: %s adds no problem', (_what, statement) => {
    expect(ownPin(mutate(IN_CLOSE, `${statement} ${IN_CLOSE}`))).toEqual([])
  })
  // R1: the use pin is read over tokens, so comments and line breaks around a pinned use change nothing.
  it('pin: comments and line breaks around a pinned use add no problem (the pin is read over tokens)', () => {
    const commented = mutate('return number_of(env, result);', 'return /* a */ number_of /* b\n */ ( // c\n env, result);')
    expect(auditC(commented).filter((p) => !base.has(p))).toEqual([])
  })
})

// binding.gyp may add nothing a compiler reads: no include folders, defines past the fixed four, forced includes,
// flags past the two warnings made errors, or other settings, at any depth.
describe('binding.gyp adds no include folders, defines or forced includes (self-check)', () => {
  const real = readText(join(NATIVE, 'binding.gyp'))
  it('the real binding.gyp passes', () => {
    expect(auditGyp(real)).toEqual([])
  })
  const SOURCES = '{ "sources": ["winjob.c"] }'
  const DEFINES = '"defines": ["NAPI_VERSION=8", "WIN32_LEAN_AND_MEAN", "UNICODE", "_UNICODE"]'
  const WARNINGS = '"AdditionalOptions": ["/we4047", "/we4024"]'
  // Each case: what it is, the text it replaces, its replacement, and what its problems must say (each of them).
  const OTHER = /binding\.gyp is not the reviewed one/
  const gypCases: Array<[string, string, string, RegExp[]]> = [
    ['an include_dirs entry', SOURCES, '{ "sources": ["winjob.c"], "include_dirs": ["."] }', [/binding\.gyp sets include_dirs/, OTHER]],
    ['an include_dirs entry on the target', DEFINES, `${DEFINES},\n      "include_dirs": ["shadow"]`, [/binding\.gyp sets include_dirs/, OTHER]],
    ['a fifth define', DEFINES, '"defines": ["NAPI_VERSION=8", "WIN32_LEAN_AND_MEAN", "UNICODE", "_UNICODE", "JobObjectBasicAccountingInformation=3"]', [OTHER]],
    // msvs_settings is a key the reviewed file has now (part B): the key rule names ForcedIncludeFiles, not
    // msvs_settings (the exact list is asserted below), and the compare refuses the second msvs_settings.
    ['a forced include through msvs_settings', SOURCES, '{ "sources": ["winjob.c"], "msvs_settings": { "VCCLCompilerTool": { "ForcedIncludeFiles": ["x.h"] } } }',
      [/binding\.gyp sets ForcedIncludeFiles/, OTHER]],
    ['a forced include through cflags', SOURCES, '{ "sources": ["winjob.c"], "cflags": ["/FIx.h"] }', [/binding\.gyp sets cflags/, OTHER]],
    ['a second source', SOURCES, '{ "sources": ["winjob.c", "other.c"] }', [OTHER]],
    ['a third compiler option (a forced include)', WARNINGS, '"AdditionalOptions": ["/we4047", "/we4024", "/FIx.h"]', [OTHER]],
    ['C4047 left a warning', WARNINGS, '"AdditionalOptions": ["/we4024"]', [OTHER]],
    ['both warnings turned off', WARNINGS, '"AdditionalOptions": ["/wd4047", "/wd4024"]', [OTHER]],
    // The key rule inside the reviewed msvs_settings itself: a key beside AdditionalOptions, and a tool beside the compiler's.
    ['a forced include beside the two warning options', WARNINGS, `${WARNINGS}, "ForcedIncludeFiles": ["x.h"]`,
      [/binding\.gyp sets ForcedIncludeFiles/, OTHER]],
    ['a linker tool beside the compiler tool', WARNINGS, `${WARNINGS} }, "VCLinkerTool": { "AdditionalDependencies": ["x.lib"]`,
      [/binding\.gyp sets VCLinkerTool/, /binding\.gyp sets AdditionalDependencies/, OTHER]],
  ]
  it.each(gypCases)('%s', (_what, find, replace, says) => {
    expect(real.indexOf(find), `"${find}" must be in binding.gyp`).toBeGreaterThanOrEqual(0)
    expect(real.indexOf(find, real.indexOf(find) + 1)).toBe(-1)
    const problems = auditGyp(real.replace(find, replace))
    for (const re of says) expect(problems.some((p) => re.test(p)), `${re}: ${JSON.stringify(problems)}`).toBe(true)
  })
  // The forced include through msvs_settings, exactly: since part B the key rule names only ForcedIncludeFiles (at
  // 7599f93f it named msvs_settings too), and the compare refuses the file once.
  it('a forced include through msvs_settings is refused as ForcedIncludeFiles and by the compare, nothing else', () => {
    const problems = auditGyp(real.replace(SOURCES,
      '{ "sources": ["winjob.c"], "msvs_settings": { "VCCLCompilerTool": { "ForcedIncludeFiles": ["x.h"] } } }'))
    expect(problems.filter((p) => !OTHER.test(p))).toEqual(['binding.gyp sets ForcedIncludeFiles'])
    expect(problems.filter((p) => OTHER.test(p))).toHaveLength(1)
  })
})

// A pin on the source shape and its order. The behaviour is in winJob.process.test.ts: a live pid plus 0.5 and 2^32
// above it answer 87, and on a closed job 0 and -0 answer 87, where without the range check they convert to pid 0,
// pass the round trip (0.0 == -0.0) and reach the handle check, 6. The order is C's: converting a double to DWORD is
// undefined for NaN, an infinity or a value out of range (C17 6.3.1.4), so the range check must come before the one
// conversion. What an out-of-range conversion gives (2^32 + pid wrapping to pid) is MSVC x64's behaviour, not C's.
describe('js_assign keeps the range check, the one conversion and the round trip, in that order (P3-5, a source pin)', () => {
  it('the range check, then the one conversion of pid_value, then the round trip back to the double, with nothing between', () => {
    // In range the conversion is defined (it drops any fraction), so converting back and comparing catches a fraction.
    const code = flat(readText(join(NATIVE, 'winjob.c')))
    const steps =
      'if(!(pid_value>=1.0&&pid_value<=4294967295.0))returnnumber_of(env,ERROR_INVALID_PARAMETER);' +
      'pid=(DWORD)pid_value;' +
      'if((double)pid!=pid_value)returnnumber_of(env,ERROR_INVALID_PARAMETER);'
    expect(code.split(steps), 'js_assign runs the three steps once, in order').toHaveLength(2)
    expect([...code.matchAll(/\(DWORD\)pid_value/g)], 'pid_value is converted to DWORD exactly once').toHaveLength(1)
    expect([...code.matchAll(/\bpid=/g)], 'pid is set only by that conversion').toHaveLength(1)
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

/** The import and delay-import tables of a PE32+ image, by DLL name. */
function readImports(b: Buffer): Imports {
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
  // A DLL named twice (in any case: Windows matches DLL names case-insensitively) would let one descriptor's
  // functions hide behind the other's in the record, so a second descriptor for a name is an error, never merged.
  const add = (into: Record<string, string[]>, what: string, name: string, fns: string[]): void => {
    if (Object.keys(into).some((k) => k.toLowerCase() === name.toLowerCase())) throw new Error(`a second ${what} descriptor for ${name}`)
    into[name] = fns
  }
  const imp = dir(1)
  if (imp.rva) {
    for (let o = off(imp.rva); ; o += 20) {
      const nameRva = b.readUInt32LE(o + 12)
      if (nameRva === 0) break
      const oft = b.readUInt32LE(o)
      add(res.dlls, 'import', cstr(nameRva), names(oft || b.readUInt32LE(o + 16)))
    }
  }
  const delay = dir(13)
  if (delay.rva) {
    for (let o = off(delay.rva); ; o += 32) {
      const nameRva = b.readUInt32LE(o + 4)
      if (nameRva === 0) break
      add(res.delayed, 'delay-import', cstr(nameRva), names(b.readUInt32LE(o + 16)))
    }
  }
  return res
}

/** A minimal PE32+ image (one section) whose import table lists `imports` and whose delay-import table lists
 *  `delayed`, in that order, each DLL with one function (ImportOf<i>, DelayedOf<i>). Only ever read, never loaded. */
function fakePe(imports: string[], delayed: string[]): Buffer {
  const b = Buffer.alloc(0x1000)
  const VA = 0x1000
  const RAW = 0x200
  const at = (rva: number): number => rva - VA + RAW
  b.write('MZ', 0, 'latin1')
  b.writeUInt32LE(0x40, 0x3c)
  b.writeUInt32LE(0x4550, 0x40)
  const coff = 0x44
  b.writeUInt16LE(0x8664, coff)
  b.writeUInt16LE(1, coff + 2)
  b.writeUInt16LE(240, coff + 16)
  const opt = coff + 20
  b.writeUInt16LE(0x20b, opt)
  const section = opt + 240
  b.writeUInt32LE(0xd00, section + 8)
  b.writeUInt32LE(VA, section + 12)
  b.writeUInt32LE(0xd00, section + 16)
  b.writeUInt32LE(RAW, section + 20)
  let free = VA + 0x400
  const alloc = (n: number): number => {
    const rva = free
    free += Math.ceil(n / 8) * 8
    return rva
  }
  const str = (s: string): number => {
    const rva = alloc(s.length + 1)
    b.write(s, at(rva), 'latin1')
    return rva
  }
  const oneImport = (fn: string): number => {
    const hintName = alloc(2 + fn.length + 1)
    b.write(fn, at(hintName) + 2, 'latin1')
    const thunks = alloc(16)
    b.writeBigUInt64LE(BigInt(hintName), at(thunks))
    return thunks
  }
  const IMPORTS = VA
  const DELAYED = VA + 0x200
  imports.forEach((dll, i) => {
    const d = at(IMPORTS) + i * 20
    b.writeUInt32LE(oneImport(`ImportOf${i}`), d)
    b.writeUInt32LE(str(dll), d + 12)
  })
  delayed.forEach((dll, i) => {
    const d = at(DELAYED) + i * 32
    b.writeUInt32LE(str(dll), d + 4)
    b.writeUInt32LE(oneImport(`DelayedOf${i}`), d + 16)
  })
  b.writeUInt32LE(IMPORTS, opt + 112 + 1 * 8)
  b.writeUInt32LE((imports.length + 1) * 20, opt + 116 + 1 * 8)
  b.writeUInt32LE(DELAYED, opt + 112 + 13 * 8)
  b.writeUInt32LE((delayed.length + 1) * 32, opt + 116 + 13 * 8)
  return b
}

// A second descriptor for a DLL already read would overwrite the first and hide its imports from the pin (P3-3).
// Windows matches DLL names without case, so kernel32.dll after KERNEL32.dll is the same DLL twice.
describe('the import reader is exact (a hand-built PE, any OS) (P3-3)', () => {
  it('reads every descriptor of each table', () => {
    expect(readImports(fakePe(['KERNEL32.dll', 'USER32.dll'], ['node.exe', 'other.dll']))).toEqual({
      dlls: { 'KERNEL32.dll': ['ImportOf0'], 'USER32.dll': ['ImportOf1'] },
      delayed: { 'node.exe': ['DelayedOf0'], 'other.dll': ['DelayedOf1'] },
    })
  })

  it.each([
    ['a second import descriptor for the same DLL', ['KERNEL32.dll', 'KERNEL32.dll'], ['node.exe'], /import descriptor for KERNEL32\.dll/],
    ['a second import descriptor for the same DLL in other case', ['KERNEL32.dll', 'kernel32.dll'], ['node.exe'], /import descriptor for kernel32\.dll/],
    ['a second delay-import descriptor for the same DLL', ['KERNEL32.dll'], ['node.exe', 'node.exe'], /delay-import descriptor for node\.exe/],
    ['a second delay-import descriptor for the same DLL in other case', ['KERNEL32.dll'], ['node.exe', 'NODE.EXE'], /delay-import descriptor for NODE\.EXE/],
  ])('throws on %s', (_what, imports, delayed, says) => {
    expect(() => readImports(fakePe(imports, delayed))).toThrow(says)
  })
})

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
    const { dlls, delayed } = readImports(readFileSync(ADDON))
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
