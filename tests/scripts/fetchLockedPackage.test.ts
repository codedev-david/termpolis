import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const fetcher = require('../../scripts/fetchLockedPackage.cjs')

const NAME = '@node-llama-cpp/mac-x64'
let root: string
let lockFile: string
let nodeModules: string

const integrity = (bytes: Buffer, algo = 'sha512') => `${algo}-${createHash(algo).update(bytes).digest('base64')}`

function writeLock(bytes: Buffer, over: Record<string, unknown> = {}) {
  writeFileSync(
    lockFile,
    JSON.stringify({ packages: { [`node_modules/${NAME}`]: { version: '3.22.4', resolved: 'https://registry.npmjs.org/x.tgz', integrity: integrity(bytes), ...over } } }),
  )
}
/** Stands in for tar: leaves the package.json an npm tarball holds. */
const fakeExtract = (_tarball: string, dest: string) => writeFileSync(join(dest, 'package.json'), '{"name":"x"}')

beforeEach(() => {
  root = join(tmpdir(), `fetch-locked-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  nodeModules = join(root, 'node_modules')
  lockFile = join(root, 'package-lock.json')
  mkdirSync(nodeModules, { recursive: true })
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('fetchLockedPackage', () => {
  const bytes = Buffer.from('pretend tarball')

  it('downloads the lockfile URL, checks the integrity and unpacks into node_modules', async () => {
    writeLock(bytes)
    const get = vi.fn().mockResolvedValue(bytes)
    const how = await fetcher.fetchLockedPackage(NAME, { lockFile, nodeModules, get, extract: fakeExtract })
    expect(how).toBe('fetched')
    expect(get).toHaveBeenCalledWith('https://registry.npmjs.org/x.tgz')
    expect(existsSync(join(nodeModules, '@node-llama-cpp', 'mac-x64', 'package.json'))).toBe(true)
    expect(existsSync(join(nodeModules, '@node-llama-cpp', 'mac-x64', 'package.tgz'))).toBe(false)
  })

  it('does nothing when npm already installed it', async () => {
    mkdirSync(join(nodeModules, '@node-llama-cpp', 'mac-x64'), { recursive: true })
    writeFileSync(join(nodeModules, '@node-llama-cpp', 'mac-x64', 'package.json'), '{}')
    const get = vi.fn()
    expect(await fetcher.fetchLockedPackage(NAME, { lockFile, nodeModules, get })).toBe('present')
    expect(get).not.toHaveBeenCalled()
  })

  it('refuses bytes that do not match the lockfile, and leaves nothing behind', async () => {
    writeLock(bytes)
    const get = vi.fn().mockResolvedValue(Buffer.from('tampered'))
    await expect(fetcher.fetchLockedPackage(NAME, { lockFile, nodeModules, get, extract: fakeExtract })).rejects.toBeInstanceOf(fetcher.IntegrityError)
    expect(existsSync(join(nodeModules, '@node-llama-cpp'))).toBe(false)
  })

  it('accepts the other integrity algorithms npm writes, and rejects an unknown one', async () => {
    writeLock(bytes, { integrity: integrity(bytes, 'sha256') })
    expect(await fetcher.fetchLockedPackage(NAME, { lockFile, nodeModules, get: async () => bytes, extract: fakeExtract })).toBe('fetched')
    writeLock(bytes, { integrity: 'md5-AAAA' })
    rmSync(join(nodeModules, '@node-llama-cpp'), { recursive: true, force: true })
    await expect(fetcher.fetchLockedPackage(NAME, { lockFile, nodeModules, get: async () => bytes })).rejects.toBeInstanceOf(fetcher.IntegrityError)
  })

  it('fails on a lockfile with no entry, no URL or no integrity', async () => {
    writeFileSync(lockFile, JSON.stringify({ packages: {} }))
    await expect(fetcher.fetchLockedPackage(NAME, { lockFile, nodeModules })).rejects.toThrow(/no resolved URL and integrity/)
    writeFileSync(lockFile, JSON.stringify({}))
    await expect(fetcher.fetchLockedPackage(NAME, { lockFile, nodeModules })).rejects.toThrow(/no resolved URL and integrity/)
    writeLock(bytes, { resolved: undefined })
    await expect(fetcher.fetchLockedPackage(NAME, { lockFile, nodeModules })).rejects.toThrow(/no resolved URL and integrity/)
  })

  it('removes a half-unpacked package when extraction fails or yields no package.json', async () => {
    writeLock(bytes)
    const boom = () => {
      throw new Error('tar failed')
    }
    await expect(fetcher.fetchLockedPackage(NAME, { lockFile, nodeModules, get: async () => bytes, extract: boom })).rejects.toThrow(/tar failed/)
    expect(existsSync(join(nodeModules, '@node-llama-cpp', 'mac-x64'))).toBe(false)
    await expect(fetcher.fetchLockedPackage(NAME, { lockFile, nodeModules, get: async () => bytes, extract: () => {} })).rejects.toThrow(/no package\.json/)
    expect(existsSync(join(nodeModules, '@node-llama-cpp', 'mac-x64'))).toBe(false)
  })

  it('unpacks a real npm-style tarball with the system tar (files sit under package/)', async () => {
    const src = join(root, 'src')
    mkdirSync(join(src, 'package', 'bins', 'mac-x64'), { recursive: true })
    writeFileSync(join(src, 'package', 'package.json'), '{"name":"@node-llama-cpp/mac-x64"}')
    writeFileSync(join(src, 'package', 'bins', 'mac-x64', 'llama-addon.node'), 'addon')
    execFileSync('tar', ['-czf', 'pkg.tgz', 'package'], { cwd: src })
    const tgz = readFileSync(join(src, 'pkg.tgz'))
    writeLock(tgz)
    await fetcher.fetchLockedPackage(NAME, { lockFile, nodeModules, get: async () => tgz })
    const dest = join(nodeModules, '@node-llama-cpp', 'mac-x64')
    expect(readFileSync(join(dest, 'bins', 'mac-x64', 'llama-addon.node'), 'utf8')).toBe('addon')
    expect(existsSync(join(dest, 'package.tgz'))).toBe(false)
  })
})

describe('fetchLockedPackage main', () => {
  const bytes = Buffer.from('pretend tarball')
  const run = (hooks: Record<string, unknown>, names = [NAME]) => fetcher.main(names, { root, hooks })
  let warn: ReturnType<typeof vi.spyOn>
  let error: ReturnType<typeof vi.spyOn>
  let log: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    error = vi.spyOn(console, 'error').mockImplementation(() => {})
    log = vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it('exits 0 after a fetch, 2 with no name', async () => {
    writeLock(bytes)
    expect(await run({ get: async () => bytes, extract: fakeExtract })).toBe(0)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('fetched'))
    expect(await run({}, ['--flag'])).toBe(2)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Usage'))
  })
  it('exits 1 on an integrity mismatch', async () => {
    writeLock(bytes)
    expect(await run({ get: async () => Buffer.from('other'), extract: fakeExtract })).toBe(1)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('::error::'))
  })
  it('only warns when the registry cannot be reached: the Intel app then answers through the agent', async () => {
    writeLock(bytes)
    expect(
      await run({
        get: async () => {
          throw new Error('ENOTFOUND')
        },
      }),
    ).toBe(0)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('::warning::'))
  })
})
