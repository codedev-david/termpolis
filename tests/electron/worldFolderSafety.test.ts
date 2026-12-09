import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { foldsCase } from '../../src/main/projectKey'
import {
  FORBIDDEN_FOLDER,
  confinedReader,
  folderKey,
  forbiddenFolder,
  forbiddenFolderReal,
  isClonedAlias,
  isCloneRoot,
  isFolderEmpty,
  isInside,
  isProjectFolder,
  type DirLike,
  type NamedDirLike
} from '../../src/main/world/folderSafety'

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'world-folder-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('folderKey and isInside', () => {
  it('lowercases only where the file system ignores case', () => {
    const p = join(dir, 'Shop')
    expect(folderKey(p, true)).toBe(folderKey(p, false).toLowerCase())
    expect(folderKey(p, false)).toBe(p)
    // WP5 X03: the one case rule project keys use (Windows and macOS fold case, Linux keeps it).
    expect(folderKey(p)).toBe(process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p)
    expect(folderKey(p) === p.toLowerCase()).toBe(foldsCase())
  })

  it('is true for the folder itself and anything below it, false for a sibling, a parent or a look-alike prefix', () => {
    const a = join(dir, 'a')
    expect(isInside(a, a)).toBe(true)
    expect(isInside(a, join(a, 'b', 'c'))).toBe(true)
    expect(isInside(a, join(a, '..b'))).toBe(true)
    expect(isInside(a, join(dir, 'ab'))).toBe(false)
    expect(isInside(a, dir)).toBe(false)
    expect(isInside(a, join(dir, 'b'))).toBe(false)
    expect(isInside(join(dir, 'A'), join(dir, 'a', 'x'), true)).toBe(true)
  })

  it.runIf(process.platform !== 'win32')('keeps case where the file system does', () => {
    expect(isInside(join(dir, 'A'), join(dir, 'a', 'x'), false)).toBe(false)
  })

  it.runIf(process.platform === 'win32')('a folder on another drive is never inside', () => {
    expect(isInside('C:\\a', 'D:\\a')).toBe(false)
  })
})

describe('isCloneRoot', () => {
  it('is a folder under <userData>/world/repos, never the repos folder itself or anything else', () => {
    const ud = join(dir, 'ud')
    expect(isCloneRoot(ud, join(ud, 'world', 'repos', 'abc'))).toBe(true)
    expect(isCloneRoot(ud, join(ud, 'world', 'repos'))).toBe(false)
    expect(isCloneRoot(ud, join(ud, 'world'))).toBe(false)
    expect(isCloneRoot(ud, join(dir, 'code'))).toBe(false)
    expect(isCloneRoot(ud, join(ud, 'World', 'Repos', 'abc'), true)).toBe(true)
  })
})

describe('isClonedAlias (sweepfollow R-8)', () => {
  it('is a root not spelled as a clone whose real path is in one, a linked userData resolved too', async () => {
    const ud = join(dir, 'ud')
    const clone = join(ud, 'world', 'repos', 'abc')
    const map = new Map<string, string>([
      [join(dir, 'alias'), clone],
      [join(dir, 'alias', 'src'), join(clone, 'src')],
      [join(dir, 'link-ud'), ud],
      [join(dir, 'to-repos'), join(ud, 'world', 'repos')],
    ])
    const real = async (p: string): Promise<string> => map.get(p) ?? p
    expect(await isClonedAlias(ud, join(dir, 'alias'), real)).toBe(true)
    expect(await isClonedAlias(ud, join(dir, 'alias', 'src'), real)).toBe(true)
    // A clone reached through a linked userData: the root's real path is in the real userData's clones.
    expect(await isClonedAlias(join(dir, 'link-ud'), clone, real)).toBe(true)
    // Spelled as a clone: read as one (confined), never refused.
    expect(await isClonedAlias(ud, clone, real)).toBe(false)
    // The repos folder itself, and a plain folder, are no clone.
    expect(await isClonedAlias(ud, join(dir, 'to-repos'), real)).toBe(false)
    expect(await isClonedAlias(ud, join(dir, 'plain'), real)).toBe(false)
  })

  it('judges a path that cannot be resolved as written, and no userData yet as no alias; never rejects', async () => {
    const ud = join(dir, 'ud')
    const fail = vi.fn(async (): Promise<string> => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }) })
    expect(await isClonedAlias(ud, join(dir, 'missing'), fail)).toBe(false)
    expect(fail).toHaveBeenCalled()
    const never = vi.fn(async (p: string) => p)
    expect(await isClonedAlias('', join(dir, 'x'), never)).toBe(false)
    expect(never).not.toHaveBeenCalled()
  })

  it('on the real file system: a junction to a clone is one, the clone and a plain folder are not', async () => {
    const ud = join(dir, 'ud')
    const clone = join(ud, 'world', 'repos', 'abc')
    await mkdir(join(clone, 'src'), { recursive: true })
    await mkdir(join(dir, 'plain'), { recursive: true })
    await symlink(clone, join(dir, 'alias'), 'junction')
    expect(await isClonedAlias(ud, join(dir, 'alias'))).toBe(true)
    expect(await isClonedAlias(ud, join(dir, 'alias', 'src'))).toBe(true)
    expect(await isClonedAlias(ud, clone)).toBe(false)
    expect(await isClonedAlias(ud, join(dir, 'plain'))).toBe(false)
  })
})

describe('forbiddenFolder', () => {
  const home = (): string => join(dir, 'home', 'me')
  const ud = (): string => join(dir, 'ud')

  it('refuses a drive or file-system root', () => {
    expect(forbiddenFolder(parse(dir).root, { home: home() })).toBe(FORBIDDEN_FOLDER)
  })

  it('refuses the home folder and every folder above it, in any case on Windows', () => {
    expect(forbiddenFolder(home(), { home: home() })).toBe(FORBIDDEN_FOLDER)
    expect(forbiddenFolder(join(dir, 'home'), { home: home() })).toBe(FORBIDDEN_FOLDER)
    expect(forbiddenFolder(dir, { home: home() })).toBe(FORBIDDEN_FOLDER)
    expect(forbiddenFolder(join(dir, 'HOME', 'ME'), { home: home(), isWindows: true })).toBe(FORBIDDEN_FOLDER)
  })

  it('refuses Termpolis data and anything in it, only when the data folder is known', () => {
    expect(forbiddenFolder(ud(), { home: home(), userData: ud() })).toBe(FORBIDDEN_FOLDER)
    expect(forbiddenFolder(join(ud(), 'world', 'repos', 'abc'), { home: home(), userData: ud() })).toBe(FORBIDDEN_FOLDER)
    expect(forbiddenFolder(join(ud(), 'world'), { home: home() })).toBeNull()
  })

  it('allows a project folder inside the home or elsewhere', () => {
    expect(forbiddenFolder(join(home(), 'code', 'shop'), { home: home(), userData: ud() })).toBeNull()
    expect(forbiddenFolder(join(dir, 'work', 'shop'), { home: home(), userData: ud() })).toBeNull()
  })
})

describe('isFolderEmpty', () => {
  it('reads a real folder: empty, then not', async () => {
    expect(await isFolderEmpty(dir)).toBe(true)
    await writeFile(join(dir, 'a.txt'), 'x')
    expect(await isFolderEmpty(dir)).toBe(false)
  })

  it('reads one entry at most and always closes, even when closing fails', async () => {
    const read = vi.fn(async () => ({ name: 'a' }))
    const close = vi.fn(async () => { throw new Error('EBADF') })
    const open = vi.fn(async (): Promise<DirLike> => ({ read, close }))
    expect(await isFolderEmpty('/x', open)).toBe(false)
    expect(open).toHaveBeenCalledWith('/x')
    expect(read).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('a read that fails still closes and rejects; a folder that cannot be opened rejects', async () => {
    const close = vi.fn(async () => undefined)
    const failing = async (): Promise<DirLike> => ({ read: async () => { throw new Error('EIO') }, close })
    await expect(isFolderEmpty('/x', failing)).rejects.toThrow('EIO')
    expect(close).toHaveBeenCalledTimes(1)
    await expect(isFolderEmpty(join(dir, 'missing'))).rejects.toThrow()
  })
})

describe('confinedReader', () => {
  it('reads a file inside the folder through its real path, and resolves the folder once', async () => {
    const root = join(dir, 'repo')
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src', 'a.ts'), 'A')
    const real = vi.fn(async (p: string) => p)
    const read = vi.fn(async (p: string) => `read:${p}`)
    const r = confinedReader(root, read, real)
    expect(await r(join(root, 'src', 'a.ts'))).toBe(`read:${join(root, 'src', 'a.ts')}`)
    await r(join(root, 'b.ts'))
    expect(real.mock.calls.filter(([p]) => p === root)).toHaveLength(1)
  })

  it('refuses a file whose real path leaves the folder (a committed link), without reading it', async () => {
    const root = join(dir, 'repo')
    const read = vi.fn(async () => 'secret')
    const linkTo = join(dir, 'elsewhere', 'x')
    const r = confinedReader(root, read, async (p) => (p.endsWith('link.ts') ? linkTo : p))
    await expect(r(join(root, 'link.ts'))).rejects.toThrow('outside the folder')
    await expect(r(join(root, '..', 'x'))).rejects.toThrow('outside the folder')
    expect(read).not.toHaveBeenCalled()
  })

  // WP6 fix round 2, W2-2 (F09): the real paths are compared as the file system gave them, with no case folded, so on a
  // case-sensitive volume a link into a sibling folder whose name differs only in case is outside. The real path the
  // platform returns is canonical (Windows gives the drive letter and every name in its case on disk), so a path written
  // in another case still resolves inside. Injected real paths and separators, so every case runs on every OS.
  it('W2-2: compares canonical real paths exactly, never folding case', async () => {
    const read = vi.fn(async (p: string) => `read:${p}`)
    // macOS, a case-sensitive volume: /Volumes/CS/Repo and its sibling /Volumes/CS/repo are two folders.
    const mac = confinedReader('/Volumes/CS/Repo', read, async (p) => (p.endsWith('link.ts') ? '/Volumes/CS/repo/secret.ts' : p), '/')
    await expect(mac('/Volumes/CS/Repo/link.ts')).rejects.toThrow('outside the folder')
    expect(await mac('/Volumes/CS/Repo/src/a.ts')).toBe('read:/Volumes/CS/Repo/src/a.ts')
    // A sibling whose name only starts with the folder's is outside too.
    const sibling = confinedReader('/r/Repo', read, async (p) => (p.endsWith('x.ts') ? '/r/Repo2/x.ts' : p), '/')
    await expect(sibling('/r/Repo/x.ts')).rejects.toThrow('outside the folder')
    expect(read).toHaveBeenCalledTimes(1)
    // Windows: the folder and the file written in other cases resolve to the case on disk, drive letter included.
    const canonical = (p: string): string => p.replace(/^c:\\cs\\repo/i, 'C:\\CS\\Repo')
    const win = confinedReader('c:\\cs\\REPO', read, async (p) => canonical(p), '\\')
    expect(await win('C:\\cs\\repo\\src\\a.ts')).toBe('read:C:\\CS\\Repo\\src\\a.ts')
    expect(await win('c:\\CS\\Repo')).toBe('read:C:\\CS\\Repo')
    const winOut = confinedReader('C:\\CS\\Repo', read, async (p) => (p.endsWith('link.ts') ? 'C:\\CS\\repo\\secret.ts' : p), '\\')
    await expect(winOut('C:\\CS\\Repo\\link.ts')).rejects.toThrow('outside the folder')
    // A drive root holds everything on its drive.
    const drive = confinedReader('C:\\', read, async (p) => p, '\\')
    expect(await drive('C:\\x.ts')).toBe('read:C:\\x.ts')
    await expect(drive('D:\\x.ts')).rejects.toThrow('outside the folder')
    // Windows takes `/` as a separator as well; a name that only starts with the folder's is still outside.
    const slashed = confinedReader('/repos/y', read, async (p) => p, '\\')
    expect(await slashed('/repos/y/a.ts')).toBe('read:/repos/y/a.ts')
    await expect(slashed('/repos/yy/a.ts')).rejects.toThrow('outside the folder')
    expect(await confinedReader('C:/', read, async (p) => p, '\\')('C:/x.ts')).toBe('read:C:/x.ts')
    // Elsewhere `\` is a character of a name, never a separator.
    await expect(confinedReader('/r/Repo', read, async (p) => p, '/')('/r/Repo\\x.ts')).rejects.toThrow('outside the folder')
  })

  it('with the real file system: a missing file rejects, and a real link out of the folder is refused', async () => {
    const root = join(dir, 'repo')
    await mkdir(root, { recursive: true })
    await writeFile(join(root, 'a.ts'), 'A')
    await writeFile(join(dir, 'outside.ts'), 'O')
    const read = vi.fn(async (p: string) => p)
    const r = confinedReader(root, read)
    expect(await r(join(root, 'a.ts'))).toMatch(/a\.ts$/)
    await expect(r(join(root, 'missing.ts'))).rejects.toThrow()
    let linked = true
    try {
      await symlink(join(dir, 'outside.ts'), join(root, 'link.ts'), 'file')
    } catch {
      linked = false // Windows without developer mode cannot make file links; the injected test covers it
    }
    if (linked) await expect(r(join(root, 'link.ts'))).rejects.toThrow('outside the folder')
  })
})

describe('forbiddenFolderReal', () => {
  it('a junction to the home folder is the home folder', async () => {
    const home = join(dir, 'home')
    await mkdir(join(home, 'code'), { recursive: true })
    const link = join(dir, 'link')
    await symlink(home, link, 'junction')
    expect(await forbiddenFolderReal(link, { home })).toBe(FORBIDDEN_FOLDER)
    // A project inside the home, reached through the link, stays allowed, as it is when named directly.
    expect(await forbiddenFolderReal(join(link, 'code'), { home })).toBeNull()
    expect(await forbiddenFolderReal(join(dir, 'nowhere'), { home })).toBeNull() // unresolvable: judged as written
  })

  it('resolves 8.3 short names, and the home and data folders too', async () => {
    const names: Record<string, string> = { 'C:/USERS~1/ME': 'C:/Users/me', 'C:/home-link': 'D:/me', 'C:/ud-link': 'D:/ud' }
    const real = vi.fn(async (p: string) => {
      if (p in names) return names[p]
      throw new Error('ENOENT')
    })
    expect(await forbiddenFolderReal('C:/USERS~1/ME', { home: 'C:/Users/me', isWindows: true }, real)).toBe(FORBIDDEN_FOLDER)
    expect(await forbiddenFolderReal('D:/me', { home: 'C:/home-link', isWindows: true }, real)).toBe(FORBIDDEN_FOLDER)
    expect(await forbiddenFolderReal('D:/ud/world', { home: 'C:/Users/me', userData: 'C:/ud-link', isWindows: true }, real)).toBe(FORBIDDEN_FOLDER)
    expect(await forbiddenFolderReal('D:/code/shop', { home: 'C:/home-link', userData: 'C:/ud-link', isWindows: true }, real)).toBeNull()
    // A refusal on the path as written needs no file system at all.
    real.mockClear()
    expect(await forbiddenFolderReal('C:/Users/me', { home: 'C:/Users/me', isWindows: true }, real)).toBe(FORBIDDEN_FOLDER)
    expect(real).not.toHaveBeenCalled()
  })
})

describe('isProjectFolder', () => {
  it('finds a project marker; a plain, empty or missing folder is not a project', async () => {
    const make = async (name: string, entry?: [string, 'file' | 'dir']): Promise<string> => {
      const p = join(dir, name)
      await mkdir(p)
      if (entry?.[1] === 'file') await writeFile(join(p, entry[0]), '')
      if (entry?.[1] === 'dir') await mkdir(join(p, entry[0]))
      return p
    }
    expect(await isProjectFolder(await make('node', ['package.json', 'file']))).toBe(true)
    expect(await isProjectFolder(await make('repo', ['.git', 'dir']))).toBe(true)
    expect(await isProjectFolder(await make('dotnet', ['Shop.SLN', 'file']))).toBe(true)
    expect(await isProjectFolder(await make('photos', ['cat.jpg', 'file']))).toBe(false)
    expect(await isProjectFolder(await make('empty'))).toBe(false)
    expect(await isProjectFolder(join(dir, 'missing'))).toBe(false)
  })

  it('reads at most the limit, treats a failed read as no project, and always closes', async () => {
    type Closable = NamedDirLike & { close: ReturnType<typeof vi.fn> }
    const dirOf = (names: string[], over: Partial<NamedDirLike> = {}): Closable => {
      let i = 0
      return { read: async () => (i < names.length ? { name: names[i++] } : null), close: vi.fn(async () => undefined), ...over } as Closable
    }
    const late = dirOf(['a', 'b', 'go.mod'])
    expect(await isProjectFolder('/x', async () => late, 2)).toBe(false)
    expect(late.close).toHaveBeenCalledTimes(1)
    expect(await isProjectFolder('/x', async () => dirOf(['a', 'b', 'go.mod']), 3)).toBe(true)
    const broken = dirOf([], { read: async () => { throw new Error('EIO') }, close: vi.fn(async () => { throw new Error('gone') }) })
    expect(await isProjectFolder('/x', async () => broken)).toBe(false)
    expect(broken.close).toHaveBeenCalledTimes(1)
  })
})
