import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DROPPED_ENV,
  HELPER_LIST_MAX,
  MIN_GIT,
  OLD_GIT_MESSAGE,
  configEnv,
  gitNewEnough,
  hasLoginHelper,
  inheritedEnv,
  loginConfig,
  loginEnv,
  parseGitVersion,
  safetyFlags,
  type LoginRun
} from '../../src/main/world/gitLogin'
import { INHERITED_GIT_DROP } from '../../src/main/gitSafety'
import type { ExecFn, ExecOpts, ExecResult } from '../../src/main/world/gitSource'
import * as gitSource from '../../src/main/world/gitSource'

const BASE = join('/ud')
const GIT = '/usr/bin/git'
const NONE: LoginRun = { mode: 'none' }
const BACKGROUND: LoginRun = { mode: 'machine', interactive: false }
const INTERACTIVE: LoginRun = { mode: 'machine', interactive: true }
const VALUE = 'tv-' + 'Q7'.repeat(20)
const TOKEN: LoginRun = { mode: 'token', value: VALUE }
const ASKPASS = join('/res', 'git-askpass', 'askpass.sh')
const LOGIN_WORDS = /credential|password|oauth|secret|token/i

/** A `git config --list -z` listing: each entry is `key\nvalue`, entries end with NUL. */
const listing = (...entries: string[]): string => entries.map((e) => `${e}\0`).join('')

function helperDeps(result: Partial<ExecResult> | (() => Promise<ExecResult>), env: NodeJS.ProcessEnv = { PATH: 'p' }, isWindows = false) {
  const calls: { cmd: string; args: string[]; opts: ExecOpts }[] = []
  const execFile: ExecFn = async (cmd, args, opts) => {
    // No login word and no pasted value ever reaches a command line.
    expect(args.join(' ')).not.toMatch(LOGIN_WORDS)
    expect(args.join(' ')).not.toContain(VALUE)
    calls.push({ cmd, args, opts })
    if (typeof result === 'function') return result()
    return { code: 0, stderr: '', stdout: '', missing: false, ...result }
  }
  return { deps: { execFile, gitBin: async () => GIT as string | null, baseDir: BASE, env, isWindows }, calls }
}

describe('login modes', () => {
  it('each mode changes only the four login settings', () => {
    for (const isWindows of [true, false]) {
      const flags = safetyFlags(isWindows)
      expect(flags).toEqual([
        '-c', 'protocol.file.allow=never',
        '-c', `core.hooksPath=${isWindows ? 'NUL' : '/dev/null'}`,
        '-c', 'core.symlinks=false',
        '-c', 'core.fsmonitor=false',
        '-c', 'core.longpaths=true'
      ])
      expect(flags.join(' ')).not.toMatch(/credential|askpass/i)
    }
    expect(loginConfig(NONE)).toEqual([['credential.helper', ''], ['credential.interactive', 'false'], ['core.askPass', '']])
    expect(loginConfig(BACKGROUND)).toEqual([['credential.interactive', 'false'], ['core.askPass', '']])
    expect(loginConfig(INTERACTIVE)).toEqual([['core.askPass', '']])
    // A token run also keeps the path out of git's prompt, so the askpass only ever sees scheme and host.
    expect(loginConfig(TOKEN)).toEqual([['credential.helper', ''], ['credential.useHttpPath', 'false']])
    // Every mode's settings are drawn from the same four, so nothing else can differ by mode.
    const four = new Set(['credential.helper', 'credential.interactive', 'core.askPass', 'credential.useHttpPath'])
    for (const run of [NONE, BACKGROUND, INTERACTIVE, TOKEN]) expect(loginConfig(run).every(([k]) => four.has(k))).toBe(true)
  })

  it('gitSource still hands out the same safety flags and dropped variables', () => {
    expect(gitSource.safetyFlags).toBe(safetyFlags)
    expect(gitSource.DROPPED_ENV).toBe(DROPPED_ENV)
  })

  it('configEnv numbers each pair from zero', () => {
    expect(configEnv([['a.b', '']])).toEqual({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: '' })
    expect(configEnv([['a.b', 'x'], ['c.d', 'y']])).toEqual({
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'a.b',
      GIT_CONFIG_VALUE_0: 'x',
      GIT_CONFIG_KEY_1: 'c.d',
      GIT_CONFIG_VALUE_1: 'y'
    })
    expect(configEnv([])).toEqual({ GIT_CONFIG_COUNT: '0' })
  })

  it("every mode's git speaks English, so its sign-in and not-found messages are read right", () => {
    for (const run of [NONE, BACKGROUND, INTERACTIVE, TOKEN]) {
      for (const env of [loginEnv(run), loginEnv(run, ASKPASS, 'example.test')]) {
        expect(env.LANGUAGE).toBe('C')
        // LC_ALL would also change how git reads file names: it is left as it is.
        expect(env).not.toHaveProperty('LC_ALL')
      }
    }
  })

  it('a background machine run can never prompt', () => {
    expect(loginEnv(BACKGROUND)).toEqual({ GIT_TERMINAL_PROMPT: '0', LANGUAGE: 'C', GCM_INTERACTIVE: 'never' })
    expect(loginEnv(NONE)).toEqual({ GIT_TERMINAL_PROMPT: '0', LANGUAGE: 'C', GCM_INTERACTIVE: 'never' })
    // Only a run the person asked for may show the login helper's own window.
    expect(loginEnv(INTERACTIVE)).toEqual({ GIT_TERMINAL_PROMPT: '0', LANGUAGE: 'C' })
    expect(loginEnv(INTERACTIVE)).not.toHaveProperty('GCM_INTERACTIVE')
    expect(loginEnv(TOKEN, ASKPASS)).not.toHaveProperty('GCM_INTERACTIVE')
  })

  it('a token run hands git the shipped askpass, the value and the one host it answers for, in the environment only', () => {
    expect(loginEnv(TOKEN, ASKPASS, 'example.test')).toEqual({
      GIT_TERMINAL_PROMPT: '0',
      LANGUAGE: 'C',
      GIT_TRACE_REDACT: '1',
      GIT_ASKPASS: ASKPASS,
      TERMPOLIS_GIT_ASKPASS_USER: 'x-access-token',
      TERMPOLIS_GIT_ASKPASS_REPLY: VALUE,
      TERMPOLIS_GIT_ASKPASS_HOST: 'example.test'
    })
    // The local steps of a token run: no askpass, no value, and any trace stays redacted.
    const plain = { GIT_TERMINAL_PROMPT: '0', LANGUAGE: 'C', GIT_TRACE_REDACT: '1' }
    expect(loginEnv(TOKEN)).toEqual(plain)
    // With no askpass to read it, or no host to bind it to, the value is not put anywhere.
    expect(loginEnv(TOKEN, ASKPASS)).toEqual(plain)
    expect(loginEnv(TOKEN, undefined, 'example.test')).toEqual(plain)
    expect(loginEnv(TOKEN, ASKPASS, '')).toEqual(plain)
    // Only a token run ever names an askpass, or changes git's trace.
    for (const run of [NONE, BACKGROUND, INTERACTIVE]) {
      const env = loginEnv(run, ASKPASS, 'example.test')
      expect(env).not.toHaveProperty('GIT_ASKPASS')
      expect(env).not.toHaveProperty('GIT_TRACE_REDACT')
      expect(Object.keys(env).some((k) => k.startsWith('TERMPOLIS_GIT_ASKPASS_'))).toBe(false)
    }
  })

  it('inherited askpass answers are dropped, in any case', () => {
    expect(DROPPED_ENV).toEqual(
      expect.arrayContaining(['GIT_ASKPASS', 'SSH_ASKPASS', 'TERMPOLIS_GIT_ASKPASS_USER', 'TERMPOLIS_GIT_ASKPASS_REPLY', 'TERMPOLIS_GIT_ASKPASS_HOST'])
    )
    expect(
      inheritedEnv({ PATH: 'p', termpolis_git_askpass_reply: 'x', Termpolis_Git_Askpass_User: 'u', git_askpass: '/evil', termpolis_git_askpass_host: 'proxy.example' })
    ).toEqual({ PATH: 'p' })
  })

  it('inheritedEnv drops every inherited git trace and curl verbosity, in any case, and nothing else', () => {
    const env: Record<string, string> = {
      PATH: 'p',
      GIT_TRACE: '1',
      GIT_TRACE_CURL: '/some/path',
      GIT_TRACE_CURL_NO_DATA: '1',
      GIT_TRACE_PACKET: '/p',
      GIT_TRACE_PACK_ACCESS: '/a',
      GIT_TRACE2: '/t',
      GIT_TRACE2_EVENT: '/e',
      git_trace2_perf: '/f',
      Git_Trace_Setup: '1',
      GIT_TRACE_REDACT: '0',
      git_trace_redact: '0',
      GIT_CURL_VERBOSE: '1',
      git_curl_verbose: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_CURL_VERBOSE_X: 'kept',
      MY_GIT_TRACE: 'kept'
    }
    const out = inheritedEnv(env)
    expect(out).toEqual({ PATH: 'p', GIT_TERMINAL_PROMPT: '0', GIT_CURL_VERBOSE_X: 'kept', MY_GIT_TRACE: 'kept' })
    // A new object: the env it was given is left as it was.
    expect(out).not.toBe(env)
    expect(env.GIT_TRACE_CURL).toBe('/some/path')
  })

  it('inheritedEnv drops git path variables and any inherited numbered config, in any case', () => {
    const src: NodeJS.ProcessEnv = { PATH: 'p', GONE: undefined, Git_Dir: 'x', GIT_CONFIG_KEY_0: 'core.askPass', git_config_value_0: 'evil', GIT_CONFIG_VALUE_ZZ: 'x' }
    for (const k of DROPPED_ENV) src[k] = 'x'
    expect(inheritedEnv(src)).toEqual({ PATH: 'p' })
    // Only the numbered-config prefixes go: a variable that merely starts alike is left as it was.
    expect(inheritedEnv({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_KEYS: 'x' })).toEqual({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_KEYS: 'x' })
  })

  it('inheritedEnv starts from the one list every automatic git shares (gitSafety.ts), so a clone, an update and the helper check never inherit a transport program, another config, templates or a trace', () => {
    for (const name of INHERITED_GIT_DROP) expect(DROPPED_ENV).toContain(name)
    const src: NodeJS.ProcessEnv = {
      PATH: 'p',
      HOME: '/h',
      GIT_SSH_COMMAND: 'evil',
      git_ssh: 'evil.exe',
      GIT_PROXY_COMMAND: 'evil',
      GIT_CONFIG: '/other',
      GIT_CONFIG_GLOBAL: '/g',
      GIT_CONFIG_SYSTEM: '/s',
      GIT_TEMPLATE_DIR: '/t',
      GIT_TRACE: '1',
      GIT_TRACE_CURL: '/c',
      git_trace2_event: '/e',
      GIT_CURL_VERBOSE: '1',
      GIT_CONFIG_NOSYSTEM: '1'
    }
    expect(inheritedEnv(src)).toEqual({ PATH: 'p', HOME: '/h', GIT_CONFIG_NOSYSTEM: '1' })
  })
})

describe('git version gate', () => {
  it('parseGitVersion reads major and minor', () => {
    expect(parseGitVersion('git version 2.47.1.windows.2')).toEqual([2, 47])
    expect(parseGitVersion('git version 2.30.0')).toEqual([2, 30])
    expect(parseGitVersion('git version 2.39.3 (Apple Git-145)\n')).toEqual([2, 39])
    expect(parseGitVersion('  git version 3.0.0\r\n')).toEqual([3, 0])
    for (const junk of ['', 'garbage', 'version 2.47', 'git version two']) expect(parseGitVersion(junk)).toBeNull()
  })

  it('2.31 is the first git that reads GIT_CONFIG_COUNT', () => {
    expect(MIN_GIT).toEqual([2, 31])
    expect(gitNewEnough([2, 31])).toBe(true)
    expect(gitNewEnough([2, 47])).toBe(true)
    expect(gitNewEnough([3, 0])).toBe(true)
    expect(gitNewEnough([2, 30])).toBe(false)
    expect(gitNewEnough([1, 99])).toBe(false)
    expect(gitNewEnough(null)).toBe(false)
    expect(OLD_GIT_MESSAGE).toBe('Lumopolis needs git 2.31 or newer to open a repository. Update git, then try again.')
  })
})

describe('hasLoginHelper', () => {
  it('a configured helper is found', async () => {
    const { deps } = helperDeps({ stdout: listing('user.name\nMe', 'credential.helper\nmanager') })
    expect(await hasLoginHelper(deps, 'github.com')).toBe(true)
  })

  it('a helper scoped to the same host counts; one scoped to another host does not', async () => {
    const same = helperDeps({ stdout: listing('credential.https://github.com.helper\n!gh auth git-credential') })
    expect(await hasLoginHelper(same.deps, 'github.com')).toBe(true)
    const caseAndPath = helperDeps({ stdout: listing('Credential.https://GitHub.com/org.Helper\nstore') })
    expect(await hasLoginHelper(caseAndPath.deps, 'github.com')).toBe(true)
    const other = helperDeps({ stdout: listing('credential.https://gitlab.com.helper\n!glab auth git-credential') })
    expect(await hasLoginHelper(other.deps, 'github.com')).toBe(false)
    const noScheme = helperDeps({ stdout: listing('credential.github.com.helper\nstore') })
    expect(await hasLoginHelper(noScheme.deps, 'github.com')).toBe(false)
    const port = helperDeps({ stdout: listing('credential.https://git.example:8443.helper\nstore') })
    expect(await hasLoginHelper(port.deps, 'git.example:8443')).toBe(true)
    expect(await hasLoginHelper(port.deps, 'git.example')).toBe(false)
  })

  it('an empty value is no helper, and an empty value after a helper clears it (as git does)', async () => {
    expect(await hasLoginHelper(helperDeps({ stdout: listing('credential.helper\n') }).deps, 'github.com')).toBe(false)
    expect(await hasLoginHelper(helperDeps({ stdout: listing('credential.helper\nmanager', 'credential.helper\n') }).deps, 'github.com')).toBe(false)
    expect(await hasLoginHelper(helperDeps({ stdout: listing('credential.helper\n', 'credential.helper\nosxkeychain') }).deps, 'github.com')).toBe(true)
    // A reset scoped to another host does not clear this host's helper.
    expect(await hasLoginHelper(helperDeps({ stdout: listing('credential.helper\nmanager', 'credential.https://other.example.helper\n') }).deps, 'github.com')).toBe(true)
    // A helper key with no value at all (a bare boolean) is neither a helper nor a reset.
    expect(await hasLoginHelper(helperDeps({ stdout: listing('credential.helper') }).deps, 'github.com')).toBe(false)
    expect(await hasLoginHelper(helperDeps({ stdout: listing('credential.helper\nmanager', 'credential.helper') }).deps, 'github.com')).toBe(true)
  })

  it('no helper, no git, a failed run, too much output or a rejecting run all say no', async () => {
    expect(await hasLoginHelper(helperDeps({ stdout: listing('user.name\nMe', 'credential.usehttppath\ntrue', 'credentialx.helper\nx') }).deps, 'github.com')).toBe(false)
    expect(await hasLoginHelper(helperDeps({ stdout: '' }).deps, 'github.com')).toBe(false)
    expect(await hasLoginHelper(helperDeps({ code: 1, stdout: '', missing: true }).deps, 'github.com')).toBe(false)
    expect(await hasLoginHelper(helperDeps({ code: 0, stdout: listing('credential.helper\nmanager'), missing: true }).deps, 'github.com')).toBe(false)
    expect(await hasLoginHelper(helperDeps({ code: 1, stdout: listing('credential.helper\nmanager') }).deps, 'github.com')).toBe(false)
    expect(await hasLoginHelper(helperDeps({ code: 1, stderr: 'too much output', stdout: '' }).deps, 'github.com')).toBe(false)
    expect(await hasLoginHelper(helperDeps({ code: 0, stdout: undefined }).deps, 'github.com')).toBe(false)
    expect(await hasLoginHelper(helperDeps(() => Promise.reject(new Error('spawn failed'))).deps, 'github.com')).toBe(false)
    const noGit = helperDeps({ stdout: listing('credential.helper\nmanager') })
    expect(await hasLoginHelper({ ...noGit.deps, gitBin: async () => null }, 'github.com')).toBe(false)
    expect(noGit.calls).toHaveLength(0)
  })

  it('reads git config only: the argv, folder, ceiling and output cap', async () => {
    // GIT_CONFIG would make `git config --list` read only that file, unlike the clone it speaks for (gitSafety.ts).
    const env: NodeJS.ProcessEnv = {
      PATH: 'p', GIT_DIR: '/elsewhere', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '',
      GIT_CONFIG: '/other', GIT_CONFIG_GLOBAL: '/g', GIT_TRACE: '1'
    }
    const { deps, calls } = helperDeps({ stdout: listing('credential.helper\nmanager') }, env)
    expect(await hasLoginHelper(deps, 'github.com')).toBe(true)
    expect(calls).toHaveLength(1)
    const [c] = calls
    expect(c.cmd).toBe(GIT)
    const flags = safetyFlags(false)
    expect(c.args.slice(0, flags.length)).toEqual(flags)
    expect(c.args.slice(flags.length)).toEqual(['config', '--list', '-z'])
    expect(c.args.join(' ')).not.toMatch(/credential|password|oauth|secret|token/i)
    expect(c.opts.cwd).toBe(BASE)
    expect(c.opts.stdoutMax).toBe(1_048_576)
    expect(HELPER_LIST_MAX).toBe(1_048_576)
    expect(c.opts.timeout).toBeGreaterThan(0)
    expect(c.opts.env).toEqual({ PATH: 'p', GIT_CEILING_DIRECTORIES: BASE, GIT_TERMINAL_PROMPT: '0' })
  })

  it('takes the safety flags for the platform it is told, not the one it runs on', async () => {
    for (const isWindows of [true, false]) {
      const { deps, calls } = helperDeps({ stdout: '' }, { PATH: 'p' }, isWindows)
      await hasLoginHelper(deps, 'github.com')
      const flags = safetyFlags(isWindows)
      expect(calls[0].args).toEqual([...flags, 'config', '--list', '-z'])
    }
  })

  it('defaults the environment to process.env', async () => {
    const { deps, calls } = helperDeps({ stdout: '' }, undefined)
    await hasLoginHelper({ ...deps, env: undefined }, 'github.com')
    expect(calls[0].opts.env.GIT_CEILING_DIRECTORIES).toBe(BASE)
  })
})

// The script Termpolis ships, run for real through the sh git itself brings. git is not involved: on this
// machine no git run may hand a prompt to it, so the prompts here are neutral stand-ins for git's, which
// git writes as "<what> for '<scheme>://[<user>@]<host>[:<port>][/<path>]': ".
describe('the shipped askpass script', () => {
  const script = resolve(__dirname, '..', '..', 'resources', 'git-askpass', 'askpass.sh')
  const sh = process.platform === 'win32' ? 'C:\\Program Files\\Git\\usr\\bin\\sh.exe' : '/bin/sh'
  const base: Record<string, string> = { TERMPOLIS_GIT_ASKPASS_USER: 'x-access-token', TERMPOLIS_GIT_ASKPASS_REPLY: VALUE }
  for (const k of ['PATH', 'SYSTEMROOT']) if (process.env[k]) base[k] = process.env[k] as string
  const ask = (prompt: string, host: string | null = 'example.test'): { out: string; status: number | null } => {
    const args = [script, prompt]
    expect(args.join(' ')).not.toMatch(LOGIN_WORDS)
    expect(args.join(' ')).not.toContain(VALUE)
    const env = host === null ? base : { ...base, TERMPOLIS_GIT_ASKPASS_HOST: host }
    const r = spawnSync(sh, args, { env, encoding: 'utf8', windowsHide: true })
    return { out: r.stdout, status: r.status }
  }
  const answered = (out: string): { out: string; status: number } => ({ out, status: 0 })
  const refused = { out: '', status: 1 }

  it('is exactly the host-bound script, with plain line endings, and never names what it answers', () => {
    const text = readFileSync(script, 'utf8')
    expect(text).toBe(
      [
        '#!/bin/sh',
        '# Answers git for one run, and only when the prompt is for https://<the forge host Termpolis set>.',
        'host=$TERMPOLIS_GIT_ASKPASS_HOST',
        '[ -n "$host" ] || exit 1',
        '# git quotes the URL it asks about: a quote opens it and a later quote closes it, or nothing is answered.',
        'case "$1" in',
        `  *"'"*"'"*) ;;`,
        '  *) exit 1 ;;',
        'esac',
        `rest=\${1#*"'"}`,
        `url=\${rest%"'"*}`,
        '# The URL is the text between the first and the last quote, and holds no quote of its own.',
        'case "$url" in',
        `  *"'"*) exit 1 ;;`,
        '  https://*) ;;',
        '  *) exit 1 ;;',
        'esac',
        'addr=${url#https://}',
        '# A user goes before the host, never after a slash, a question mark or a hash.',
        'case "$addr" in',
        '  *[/?#]*@*) exit 1 ;;',
        'esac',
        'addr=${addr%%[/?#]*}',
        '# The host is what follows the last @ of the address.',
        'addr=${addr##*@}',
        '[ "$addr" = "$host" ] || exit 1',
        'case "$1" in',
        `  Username*) printf '%s\\n' "$TERMPOLIS_GIT_ASKPASS_USER" ;;`,
        `  *) printf '%s\\n' "$TERMPOLIS_GIT_ASKPASS_REPLY" ;;`,
        'esac',
        ''
      ].join('\n')
    )
    expect(text).not.toContain('\r')
    expect(text).not.toMatch(LOGIN_WORDS)
  })

  it('answers the forge host: the user prompt with the user, the other prompt with the value', () => {
    expect(ask("Username for 'https://example.test': ")).toEqual(answered('x-access-token\n'))
    expect(ask("Enter value for 'https://example.test': ")).toEqual(answered(`${VALUE}\n`))
    // The same host with the user git already knows, or with a path, should git ever add one.
    expect(ask("Enter value for 'https://me@example.test': ")).toEqual(answered(`${VALUE}\n`))
    expect(ask("Enter value for 'https://example.test/o/r.git': ")).toEqual(answered(`${VALUE}\n`))
    expect(ask("Enter value for 'https://me@example.test/o/r.git': ")).toEqual(answered(`${VALUE}\n`))
    // A forge on its own port is named with it.
    expect(ask("Enter value for 'https://example.test:8443': ", 'example.test:8443')).toEqual(answered(`${VALUE}\n`))
    expect(ask("Username for 'https://example.test:8443': ", 'example.test:8443')).toEqual(answered('x-access-token\n'))
  })

  it('a prompt for any other host, a proxy among them, gets nothing and a failure', () => {
    expect(ask("Enter value for 'http://proxy.example:3128': ")).toEqual(refused)
    expect(ask("Enter value for 'http://someone@proxy.example:3128': ")).toEqual(refused)
    expect(ask("Username for 'http://proxy.example:3128': ")).toEqual(refused)
    // A host that only looks like the forge's is another host; so is the forge on another port.
    expect(ask("Enter value for 'https://example.test.evil': ")).toEqual(refused)
    expect(ask("Enter value for 'https://notexample.test': ")).toEqual(refused)
    expect(ask("Enter value for 'https://example.test@evil.example': ")).toEqual(refused)
    expect(ask("Enter value for 'https://example.test:8443': ")).toEqual(refused)
    expect(ask("Enter value for 'https://example.test': ", 'example.test:8443')).toEqual(refused)
  })

  it('the host counts only as the host of the quoted https URL, never anywhere else in the prompt', () => {
    // The forge's name in a path, after a slash-and-at, or in another scheme.
    expect(ask("Enter value for 'https://example.test/@evil.example': ")).toEqual(refused)
    expect(ask("Enter value for 'https://evil.example/x@example.test': ")).toEqual(refused)
    expect(ask("Enter value for 'cert:////example.test/k.p12': ")).toEqual(refused)
    expect(ask("Username for 'cert:////example.test/k.p12': ")).toEqual(refused)
    expect(ask("Enter value for 'http://example.test': ")).toEqual(refused)
    // The first quoted text decides: an https URL later on, or one with no quotes, does not count.
    expect(ask("Enter value for 'x' 'https://example.test': ")).toEqual(refused)
    expect(ask("Enter value for '/k/'https://example.test'': ")).toEqual(refused)
    expect(ask('Enter value for https://example.test: ')).toEqual(refused)
    expect(ask("Enter value for 'https://example.test: ")).toEqual(refused)
    // A prompt that names no host at all, as a local file's passphrase prompt does.
    expect(ask("Enter value for 'cert.pem': ")).toEqual(refused)
    expect(ask("Enter value for 'https://': ")).toEqual(refused)
    expect(ask('')).toEqual(refused)
  })

  it('a quote, a question mark or a hash before the @ never makes another host look like the forge', () => {
    // A quote closing the URL early: the text before it names the forge, the address after it does not.
    expect(ask("Enter value for 'https://example.test'@evil.example': ")).toEqual(refused)
    expect(ask("Username for 'https://example.test'@evil.example/o/r.git': ")).toEqual(refused)
    expect(ask("Enter value for 'https://me'x@example.test': ")).toEqual(refused)
    // A query or a fragment ends the host: the forge's name after them is not the host.
    expect(ask("Enter value for 'https://evil.example#@example.test': ")).toEqual(refused)
    expect(ask("Enter value for 'https://evil.example?@example.test': ")).toEqual(refused)
    expect(ask("Username for 'https://evil.example?x=1@example.test/o/r.git': ")).toEqual(refused)
    expect(ask("Enter value for 'https://example.test?@evil.example': ")).toEqual(refused)
    expect(ask("Enter value for 'https://example.test#@evil.example': ")).toEqual(refused)
    // The host is what follows the last @, so a user name holding an @ still reaches the forge, and a
    // forge name in the user part does not.
    expect(ask("Enter value for 'https://a@b@example.test/o/r.git': ")).toEqual(answered(`${VALUE}\n`))
    expect(ask("Enter value for 'https://example.test@b@evil.example': ")).toEqual(refused)
    // A plain address with a query or a fragment after the host is still the forge's.
    expect(ask("Enter value for 'https://example.test?x=1': ")).toEqual(answered(`${VALUE}\n`))
    expect(ask("Enter value for 'https://example.test#top': ")).toEqual(answered(`${VALUE}\n`))
  })

  it('a prompt whose URL is never closed by a quote gets nothing', () => {
    expect(ask("Enter value for 'https://example.test")).toEqual(refused)
    expect(ask("Enter value for 'https://example.test: ")).toEqual(refused)
    expect(ask("Username for 'https://example.test/o/r.git")).toEqual(refused)
    expect(ask("Enter value for 'https://me@example.test")).toEqual(refused)
    // the same prompts with their closing quote are answered
    expect(ask("Enter value for 'https://example.test': ")).toEqual(answered(`${VALUE}\n`))
    expect(ask("Username for 'https://example.test/o/r.git': ")).toEqual(answered('x-access-token\n'))
  })

  it('a normal prompt with the user git knows still gets its answers', () => {
    expect(ask("Username for 'https://me@github.com/o/r.git': ", 'github.com')).toEqual(answered('x-access-token\n'))
    expect(ask("Enter value for 'https://me@github.com/o/r.git': ", 'github.com')).toEqual(answered(`${VALUE}\n`))
    expect(ask("Enter value for 'https://me@github.com': ", 'github.com')).toEqual(answered(`${VALUE}\n`))
  })

  it('with no host set it answers nothing, not even the user', () => {
    expect(ask("Username for 'https://example.test': ", null)).toEqual(refused)
    expect(ask("Enter value for 'https://example.test': ", null)).toEqual(refused)
    expect(ask("Enter value for 'https://example.test': ", '')).toEqual(refused)
  })
})
