// gitSafety.ts: the builder every git read in src/main goes through. What it adds, where, and what it leaves alone.
import { describe, expect, it } from 'vitest'
import {
  FILTER_SUBCOMMANDS,
  MUTATING_SUBCOMMANDS,
  UnsafeFilterError,
  UnsafeReadError,
  displayFlags,
  filterOverrides,
  filterScanArgs,
  gitSubcommand,
  guardGitArgs,
  guardGitDropEnv,
  KEEPABLE_GIT_ENV,
  INHERITED_GIT_DROP,
  withoutEnv,
  guardGitEnv,
  needsFilterScan,
  nullDevice,
  readOnlyPrefix,
  runFilterScan,
  safetyFlags,
  type FilterScan
} from '../../src/main/gitSafety'
import { scanOf } from './_gitArgv'

const EMPTY_SCAN = await scanOf()

/** Every transport off, the blanket key and each protocol by name (a repository's `protocol.ssh.allow=always` beats the
 *  blanket key, and only a per-protocol key from the command line beats that). */
const NO_TRANSPORT = ['-c', 'protocol.allow=never', ...['ext', 'file', 'ssh', 'git', 'http', 'https', 'ftp', 'ftps'].flatMap((p) => ['-c', `protocol.${p}.allow=never`])]
const PREFIX_WIN = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=NUL', '-c', 'log.showSignature=false', '-c', 'format.pretty=medium', ...NO_TRANSPORT]
const PREFIX_POSIX = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'log.showSignature=false', '-c', 'format.pretty=medium', ...NO_TRANSPORT]

describe('nullDevice and safetyFlags', () => {
  it('points hooks at the null device of the platform', () => {
    expect(nullDevice(true)).toBe('NUL')
    expect(nullDevice(false)).toBe('/dev/null')
  })

  it('keeps the four flags every Lumopolis world git run has always carried', () => {
    expect(safetyFlags(true)).toEqual(['-c', 'protocol.file.allow=never', '-c', 'core.hooksPath=NUL', '-c', 'core.symlinks=false', '-c', 'core.fsmonitor=false', '-c', 'core.longpaths=true'])
    expect(safetyFlags(false)[3]).toBe('core.hooksPath=/dev/null')
  })
})

describe('readOnlyPrefix', () => {
  it('switches off fsmonitor, hooks and signature checks, and pins the default log format', () => {
    expect(readOnlyPrefix('status', true)).toEqual(PREFIX_WIN)
    expect(readOnlyPrefix('log', false)).toEqual(PREFIX_POSIX)
  })

  it('rev-parse keeps the hooks folder, so `rev-parse --git-path hooks` still names the real one', () => {
    expect(readOnlyPrefix('rev-parse', true)).toEqual(['-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', '-c', 'format.pretty=medium', ...NO_TRANSPORT])
  })

  it('switches every transport off, so a partial clone missing an object cannot start a fetch through a program its config names', () => {
    for (const sub of ['status', 'diff', 'show', 'rev-parse', 'config']) expect(readOnlyPrefix(sub, false).slice(-NO_TRANSPORT.length)).toEqual(NO_TRANSPORT)
  })
})

describe('guardGitEnv', () => {
  it('a read gets GIT_NO_LAZY_FETCH, so a missing object is an error, never a fetch (git 2.44+; older git ignores it)', () => {
    expect(guardGitEnv(['status', '--porcelain'])).toEqual({ GIT_NO_LAZY_FETCH: '1' })
    expect(guardGitEnv(['-C', '/r', 'show', 'HEAD'])).toEqual({ GIT_NO_LAZY_FETCH: '1' })
    expect(guardGitEnv(['--version'])).toEqual({ GIT_NO_LAZY_FETCH: '1' })
  })

  it('a write keeps lazy fetch: it runs exactly as the person’s git would', () => {
    for (const sub of MUTATING_SUBCOMMANDS) expect(guardGitEnv([sub, 'x'])).toEqual({})
  })
})

describe('guardGitDropEnv', () => {
  const LIST = [
    'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_*', 'GIT_CONFIG_VALUE_*',
    'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM',
    'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE',
    'GIT_SSH_COMMAND', 'GIT_SSH', 'GIT_PROXY_COMMAND', 'GIT_TEMPLATE_DIR', 'GIT_TRACE*', 'GIT_CURL_VERBOSE'
  ]

  it('a read leaves out the one shared list: config files and command-line config, repository-moving variables, transport programs, templates and traces', () => {
    for (const args of [['status', '--porcelain'], ['-C', '/r', 'show', 'HEAD'], ['config', '--show-scope', '-z', '--get-regexp', '^filter\\.'], ['--version']]) {
      expect(guardGitDropEnv(args)).toEqual(LIST)
      expect(guardGitDropEnv(args)).toBe(INHERITED_GIT_DROP)
    }
    expect(Object.isFrozen(INHERITED_GIT_DROP)).toBe(true)
  })

  it('keeps GIT_CONFIG_NOSYSTEM, which only takes a file away, and every unrelated variable', () => {
    const kept = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_KEYS: 'x', MY_GIT_TRACE: 'y', GIT_TERMINAL_PROMPT: '0', HOME: '/h', PATH: 'p' }
    expect(withoutEnv(kept, INHERITED_GIT_DROP)).toEqual(kept)
  })

  it('a write keeps every inherited variable: it runs in the environment the person’s git would', () => {
    for (const sub of MUTATING_SUBCOMMANDS) expect(guardGitDropEnv([sub, 'x'])).toEqual([])
  })

  // HOLD-A M7: a read may keep the person's own global and system config files by name, and nothing else.
  it('a read keeps GIT_CONFIG_GLOBAL and GIT_CONFIG_SYSTEM when asked by name, and never any other dropped variable', () => {
    const read = ['config', '--show-scope', '-z', '--get-all', 'core.hooksPath']
    expect(guardGitDropEnv(read, [])).toBe(INHERITED_GIT_DROP)
    expect(guardGitDropEnv(read, ['GIT_DIR', 'GIT_SSH_COMMAND', 'GIT_CONFIG'])).toBe(INHERITED_GIT_DROP)
    const kept = guardGitDropEnv(read, ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_DIR'])
    expect(kept).toEqual(INHERITED_GIT_DROP.filter((d) => d !== 'GIT_CONFIG_GLOBAL' && d !== 'GIT_CONFIG_SYSTEM'))
    expect(kept).toContain('GIT_DIR')
    expect(guardGitDropEnv(read, ['GIT_CONFIG_GLOBAL'])).not.toContain('GIT_CONFIG_GLOBAL')
    expect(guardGitDropEnv(read, ['GIT_CONFIG_GLOBAL'])).toContain('GIT_CONFIG_SYSTEM')
    expect(guardGitDropEnv(['commit', '-m', 'x'], ['GIT_CONFIG_GLOBAL'])).toEqual([])
    expect([...KEEPABLE_GIT_ENV].sort()).toEqual(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM'])
  })
})

describe('withoutEnv', () => {
  it('drops names in any case, a trailing * as a prefix, and unset values, into a new object', () => {
    const src: NodeJS.ProcessEnv = {
      PATH: 'p', git_config: '/x', Git_Ssh_Command: 'evil', GIT_TRACE2_EVENT: '/e', git_trace: '1', GIT_CONFIG_KEY_0: 'a.b',
      git_config_value_zz: 'v', GIT_TEMPLATE_DIR: '/t', GIT_CONFIG_GLOBAL: '/g', GONE: undefined, KEEP: 'k'
    }
    const out = withoutEnv(src, INHERITED_GIT_DROP)
    expect(out).toEqual({ PATH: 'p', KEEP: 'k' })
    expect(out).not.toBe(src)
    expect(src.Git_Ssh_Command).toBe('evil')
  })

  it('with nothing to drop it is a copy without the unset values', () => {
    expect(withoutEnv({ A: '1', B: undefined }, [])).toEqual({ A: '1' })
  })
})

describe('displayFlags', () => {
  it('diff: no external diff, no textconv, submodules by commit, no submodule dirty check', () => {
    expect(displayFlags('diff')).toEqual(['--no-ext-diff', '--no-textconv', '--submodule=short', '--ignore-submodules=dirty'])
  })

  it('show and log: no external diff, no textconv, submodules by commit', () => {
    expect(displayFlags('show')).toEqual(['--no-ext-diff', '--no-textconv', '--submodule=short'])
    expect(displayFlags('log')).toEqual(['--no-ext-diff', '--no-textconv', '--submodule=short'])
  })

  it('status: no submodule dirty check; anything else: nothing', () => {
    expect(displayFlags('status')).toEqual(['--ignore-submodules=dirty'])
    expect(displayFlags('diff-files')).toEqual(['--ignore-submodules=dirty'])
    expect(displayFlags('diff-index')).toEqual(['--ignore-submodules=dirty'])
    expect(displayFlags('rev-parse')).toEqual([])
    expect(displayFlags('ls-files')).toEqual([])
  })
})

describe('gitSubcommand', () => {
  it('finds the subcommand after global options, skipping the value of the ones that take one', () => {
    expect(gitSubcommand(['status'])).toEqual({ index: 0, name: 'status' })
    expect(gitSubcommand(['-C', '/r', '-c', 'a.b=c', '--no-pager', 'log', '-1'])).toEqual({ index: 5, name: 'log' })
    for (const g of ['--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path', '--attr-source']) {
      expect(gitSubcommand([g, 'x', 'diff'])).toEqual({ index: 2, name: 'diff' })
    }
  })

  it('is null when there is none', () => {
    expect(gitSubcommand([])).toBeNull()
    expect(gitSubcommand(['--version'])).toBeNull()
    expect(gitSubcommand(['-c', 'a=b'])).toBeNull()
  })
})

describe('needsFilterScan', () => {
  it('every read that can run a filter driver, in any form, is scanned first; others are not', () => {
    for (const sub of ['status', 'diff', 'diff-files', 'diff-index', 'blame', 'annotate', 'hash-object', 'cat-file', 'archive', 'describe', 'ls-files', 'grep', 'show', 'log', 'whatchanged']) {
      expect(needsFilterScan([sub]), sub).toBe(true)
    }
    expect(needsFilterScan(['-C', '/r', 'diff', '--numstat'])).toBe(true)
    for (const args of [['rev-parse', 'HEAD'], ['diff-tree', '-r', 'HEAD'], ['remote', '-v'], ['config', '--list'], ['--version'], ['add', 'x']]) {
      expect(needsFilterScan(args), args.join(' ')).toBe(false)
    }
  })
})

describe('guardGitArgs', () => {
  it('a read gets the prefix before the subcommand and the display flags after it', () => {
    expect(guardGitArgs(['status', '--porcelain', '-b', '-z'], true, EMPTY_SCAN)).toEqual([...PREFIX_WIN, 'status', '--ignore-submodules=dirty', '--porcelain', '-b', '-z'])
    expect(guardGitArgs(['diff', '--cached', '--', 'a b.ts'], false, EMPTY_SCAN)).toEqual([
      ...PREFIX_POSIX, 'diff', '--no-ext-diff', '--no-textconv', '--submodule=short', '--ignore-submodules=dirty', '--cached', '--', 'a b.ts'
    ])
    expect(guardGitArgs(['rev-parse', 'HEAD'], true)).toEqual([...readOnlyPrefix('rev-parse', true), 'rev-parse', 'HEAD'])
  })

  it('an unknown subcommand counts as a read: only a named write is left alone', () => {
    expect(guardGitArgs(['frobnicate'], false)).toEqual([...PREFIX_POSIX, 'frobnicate'])
  })

  it('every write runs exactly as written: filters, hooks and the login helper stay the person’s own', () => {
    for (const sub of MUTATING_SUBCOMMANDS) expect(guardGitArgs([sub, 'x'], true)).toEqual([sub, 'x'])
    for (const sub of ['add', 'reset', 'checkout', 'apply', 'commit', 'pull', 'push']) expect(MUTATING_SUBCOMMANDS.has(sub)).toBe(true)
    expect(guardGitArgs(['-C', '/r', 'add', '--', 'f'], true)).toEqual(['-C', '/r', 'add', '--', 'f'])
  })

  it('global options stay first; the prefix and filter overrides come after them, so they win over a caller -c', async () => {
    const over = await scanOf('local\0filter.x.clean\nv\0')
    expect(guardGitArgs(['-C', '/r', '-c', 'core.fsmonitor=true', 'status'], true, over)).toEqual([
      '-C', '/r', '-c', 'core.fsmonitor=true', ...PREFIX_WIN, ...over, 'status', '--ignore-submodules=dirty'
    ])
  })

  it('a prefix pair the caller already gave with the same value is not repeated (case of the key ignored)', () => {
    expect(guardGitArgs(['-c', 'Core.FSMonitor=false', 'log'], true, EMPTY_SCAN)).toEqual([
      '-c', 'Core.FSMonitor=false', '-c', 'core.hooksPath=NUL', '-c', 'log.showSignature=false', '-c', 'format.pretty=medium', ...NO_TRANSPORT,
      'log', '--no-ext-diff', '--no-textconv', '--submodule=short'
    ])
    // A dangling `-c` and a pair with no `=` are passed through and never match.
    expect(guardGitArgs(['-c', 'novalue', 'log'], false, EMPTY_SCAN).slice(0, 4)).toEqual(['-c', 'novalue', '-c', 'core.fsmonitor=false'])
  })

  it('a display flag the caller already gave before `--` is not repeated; one after `--` is a path and does not count', () => {
    expect(guardGitArgs(['diff', '--cached', '--no-color', '--no-ext-diff'], false, EMPTY_SCAN)).toEqual([
      ...PREFIX_POSIX, 'diff', '--no-textconv', '--submodule=short', '--ignore-submodules=dirty', '--cached', '--no-color', '--no-ext-diff'
    ])
    expect(guardGitArgs(['diff', '--', '--no-textconv'], false, EMPTY_SCAN)).toEqual([
      ...PREFIX_POSIX, 'diff', '--no-ext-diff', '--no-textconv', '--submodule=short', '--ignore-submodules=dirty', '--', '--no-textconv'
    ])
  })

  it('with no subcommand, the prefix goes first', () => {
    expect(guardGitArgs(['--version'], true)).toEqual([...PREFIX_WIN, '--version'])
  })

  it('blame, annotate and grep carry --no-textconv (blame runs textconv by default); one already given is kept once', () => {
    expect(guardGitArgs(['blame', '--porcelain', '--', 'x.dat'], false, EMPTY_SCAN)).toEqual([...PREFIX_POSIX, 'blame', '--no-textconv', '--porcelain', '--', 'x.dat'])
    expect(guardGitArgs(['annotate', 'x.dat'], false, EMPTY_SCAN)).toEqual([...PREFIX_POSIX, 'annotate', '--no-textconv', 'x.dat'])
    expect(guardGitArgs(['grep', '--no-textconv', '-n', 'needle'], false, EMPTY_SCAN)).toEqual([...PREFIX_POSIX, 'grep', '--no-textconv', '-n', 'needle'])
  })

  it('a read that can run a filter throws when it is handed no filter scan, so it cannot be run unscanned', () => {
    for (const sub of FILTER_SUBCOMMANDS) {
      expect(() => guardGitArgs([sub], true), sub).toThrow(/can run a filter driver, and was not handed the repository's filter scan/)
      expect(() => guardGitArgs(['-C', '/r', sub], false, EMPTY_SCAN), sub).not.toThrow()
      // Only what the scan itself made passes: a hand-made list, a copy of a real one, or filterOverrides' own reading of
      // a scan's text (which anyone could hand any text) is no scan.
      for (const fake of [[], [...EMPTY_SCAN], ['-c', 'filter.x.clean='], filterOverrides(''), filterOverrides('local\0filter.x.clean\nv\0')]) {
        expect(() => guardGitArgs([sub], true, fake as unknown as FilterScan), sub).toThrow(/was not handed the repository's filter scan/)
      }
    }
    expect(Object.isFrozen(EMPTY_SCAN)).toBe(true)
    expect(Object.isFrozen(filterOverrides('local\0filter.x.clean\nv\0'))).toBe(true)
    expect(() => guardGitArgs(['diff-tree', '-r', 'HEAD'], true)).not.toThrow()
    expect(() => guardGitArgs(['remote', '-v'], true)).not.toThrow()
  })

  it('a read asking for --textconv or --ext-diff is refused before `--`; after `--` it is a path', () => {
    for (const args of [['cat-file', '--textconv', 'HEAD:x.dat'], ['grep', '--textconv', 'needle'], ['diff', '--ext-diff'], ['show', '--ext-diff', 'HEAD'], ['blame', '--textconv', 'x']]) {
      expect(() => guardGitArgs(args, true, EMPTY_SCAN), args.join(' ')).toThrow(UnsafeReadError)
    }
    expect(() => guardGitArgs(['log', '-p', '--textconv'], false, EMPTY_SCAN)).toThrow(/may not ask for --textconv, which runs a program the repository names; not run/)
    expect(guardGitArgs(['grep', 'needle', '--', '--textconv'], false, EMPTY_SCAN).slice(-2)).toEqual(['--', '--textconv'])
    // A write is the person's own command and is left alone.
    expect(guardGitArgs(['commit', '--ext-diff'], true)).toEqual(['commit', '--ext-diff'])
    expect(new UnsafeReadError('--textconv').name).toBe('UnsafeReadError')
    // describe --dirty asks each submodule for its state with a child git, and has no --ignore-submodules.
    for (const o of ['--dirty', '--dirty=-x', '--broken']) expect(() => guardGitArgs(['describe', o], true, EMPTY_SCAN), o).toThrow(UnsafeReadError)
    expect(() => guardGitArgs(['describe', '--always', '--', '--dirty'], true, EMPTY_SCAN)).not.toThrow()
    expect(() => guardGitArgs(['describe', '--dirtyish'], true, EMPTY_SCAN)).not.toThrow()
    expect(() => guardGitArgs(['log', '--dirty'], true, EMPTY_SCAN)).not.toThrow()
  })
})

describe('runFilterScan', () => {
  it('runs filterScanArgs for the read through the runner it is handed, and reads the answer with filterOverrides', async () => {
    const seen: string[][] = []
    const scan = await runFilterScan(['-C', '/r', 'diff', '--numstat'], true, async (a) => { seen.push(a); return 'local\0filter.x.clean\nv\0' })
    expect(seen).toEqual([filterScanArgs(['-C', '/r', 'diff', '--numstat'], true)])
    expect([...scan]).toEqual([...filterOverrides('local\0filter.x.clean\nv\0')])
    expect(guardGitArgs(['diff'], true, scan)).toContain('filter.x.required=false')
  })

  it('a runner that fails, or an answer naming a driver that cannot be switched off, makes no scan', async () => {
    await expect(runFilterScan(['status'], false, async () => { throw new Error('git died') })).rejects.toThrow('git died')
    await expect(runFilterScan(['status'], false, async () => 'local\0filter.a=b.clean\nx\0')).rejects.toThrow(UnsafeFilterError)
  })
})

describe('filterScanArgs', () => {
  it('reads every filter setting with its scope, under the read-only prefix', () => {
    expect(filterScanArgs(['status'], true)).toEqual([...PREFIX_WIN, 'config', '--show-scope', '-z', '--get-regexp', '^filter\\.'])
  })

  it('keeps the options that choose the repository (-C, --git-dir, --work-tree, --bare), in order, and nothing else', () => {
    expect(filterScanArgs(['-C', '/r', '-c', 'a=b', '--no-pager', 'diff'], false)).toEqual([
      '-C', '/r', ...PREFIX_POSIX, 'config', '--show-scope', '-z', '--get-regexp', '^filter\\.'
    ])
    expect(filterScanArgs(['--git-dir', '/g', '-C', 'x', '--work-tree=/w', '--namespace', 'n', '--bare', '--git-dir=/h', '--work-tree', '/v', 'blame'], false)).toEqual([
      '--git-dir', '/g', '-C', 'x', '--work-tree=/w', '--bare', '--git-dir=/h', '--work-tree', '/v',
      ...PREFIX_POSIX, 'config', '--show-scope', '-z', '--get-regexp', '^filter\\.'
    ])
    expect(filterScanArgs(['--version'], false)[0]).toBe('-c')
  })
})

describe('filterOverrides', () => {
  const entry = (scope: string, key: string, value: string): string => `${scope}\0${key}\n${value}\0`

  it('no filter settings: nothing to switch off', () => {
    expect(filterOverrides('')).toEqual([])
  })

  it('a driver the repository defines gets no program and required=false', () => {
    expect(filterOverrides(entry('local', 'filter.evil.clean', 'sh plant.sh') + entry('local', 'filter.evil.required', 'true'))).toEqual([
      '-c', 'filter.evil.clean=', '-c', 'filter.evil.smudge=', '-c', 'filter.evil.process=', '-c', 'filter.evil.required=false'
    ])
  })

  it('a global driver alone (git-lfs as `git lfs install` sets it) is left exactly as it is', () => {
    const lfs = entry('global', 'filter.lfs.clean', 'git-lfs clean -- %f') + entry('global', 'filter.lfs.process', 'git-lfs filter-process') + entry('system', 'filter.lfs.required', 'true')
    expect(filterOverrides(lfs)).toEqual([])
  })

  it('a repository that redefines a global driver gets the person’s own settings back, the rest emptied', () => {
    const scan = entry('global', 'filter.lfs.process', 'git-lfs filter-process') + entry('command', 'filter.lfs.required', 'true') +
      entry('local', 'filter.lfs.process', 'sh plant.sh') + entry('worktree', 'filter.lfs.clean', 'sh plant.sh')
    expect(filterOverrides(scan)).toEqual([
      '-c', 'filter.lfs.clean=', '-c', 'filter.lfs.smudge=', '-c', 'filter.lfs.process=git-lfs filter-process', '-c', 'filter.lfs.required=true'
    ])
  })

  it('an included file reports as local and a later git’s unknown scope counts as the repository’s', () => {
    expect(filterOverrides(entry('frobbed', 'filter.a.clean', 'x'))).toHaveLength(8)
  })

  it('a name with dots, spaces, quotes or non-ASCII is kept whole; the variable is read case-blind', () => {
    const out = filterOverrides(entry('local', 'filter.a.b c"é.CLEAN', 'x') + entry('global', 'filter.a.b c"é.Smudge', 'own'))
    expect(out).toEqual([
      '-c', 'filter.a.b c"é.clean=', '-c', 'filter.a.b c"é.smudge=own', '-c', 'filter.a.b c"é.process=', '-c', 'filter.a.b c"é.required=false'
    ])
  })

  it('each driver is switched off once however many settings it has', () => {
    expect(filterOverrides(entry('local', 'filter.x.clean', '1') + entry('local', 'filter.x.smudge', '2'))).toHaveLength(8)
  })

  it('a key with no value line, or with no variable, is read safely', () => {
    expect(filterOverrides('local\0filter.x.required\0')).toHaveLength(8)
    expect(filterOverrides(entry('local', 'filter', 'x') + entry('local', 'filter.x', 'y'))).toEqual([])
  })

  it('a driver name holding `=` cannot be written as a -c key: the read is refused, never run with it on', () => {
    expect(() => filterOverrides(entry('local', 'filter.a=b.clean', 'x'))).toThrow(UnsafeFilterError)
    try {
      filterOverrides(entry('local', 'filter.a=b.clean', 'x'))
    } catch (e) {
      expect((e as Error).name).toBe('UnsafeFilterError')
      expect((e as Error).message).toContain('"a=b"')
    }
  })
})
