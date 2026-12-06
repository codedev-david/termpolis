// @vitest-environment node
// LEANMODE (1.64.0): the lean skill and the two commands in a Claude Code config folder. Termpolis writes only files
// that are its own by hash, never over a file of the user's with the same name, takes back only what is still its
// own, and writes each physical file once when profiles share skills/ and commands/ through links.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, symlinkSync, unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, sep, win32 } from 'node:path'
import { installLeanFiles, leanFileKey, leanTargets, removeLeanFiles, sha256Text } from '../../src/main/leanFiles'
import {
  LEAN_AUDIT_TEXT, LEAN_FILE_MARKER, LEAN_FILES, LEAN_REVIEW_TEXT, LEAN_SHIPPED_HASHES, LEAN_SKILL_TEXT,
} from '../../src/shared/leanText'

const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex')
const WRITE_ERROR = /EISDIR|EPERM|EACCES/
const FOREIGN = 'a file with this name is already there; yours is kept'

let root: string
let dir: string
const links: string[] = []

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tp-lean-')))
  dir = join(root, 'home', '.claude')
  mkdirSync(dir, { recursive: true })
})

afterEach(() => {
  for (const at of links.splice(0).reverse()) {
    try { unlinkSync(at) } catch { try { rmdirSync(at) } catch { /* gone */ } }
  }
  rmSync(root, { recursive: true, force: true })
})

const skill = (d: string): string => join(d, 'skills', 'termpolis-lean', 'SKILL.md')
const review = (d: string): string => join(d, 'commands', 'termpolis-lean-review.md')
const audit = (d: string): string => join(d, 'commands', 'termpolis-lean-audit.md')
const WHAT = { skill: 'Lean mode skill', review: 'Lean mode review command', audit: 'Lean mode audit command' }
const row = (file: string, action: string, what: string, error?: string | RegExp): Record<string, unknown> => ({
  agent: 'claude', file, action, what, ...(error === undefined ? {} : { error: typeof error === 'string' ? error : expect.stringMatching(error) }),
})
const rec = (d: string): Array<{ path: string; sha256: string }> => [
  { path: skill(d), sha256: sha(LEAN_SKILL_TEXT) },
  { path: review(d), sha256: sha(LEAN_REVIEW_TEXT) },
  { path: audit(d), sha256: sha(LEAN_AUDIT_TEXT) },
]
const write = (file: string, text: string): void => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text, 'utf-8')
}
const read = (file: string): string => readFileSync(file, 'utf-8')
const link = (target: string, at: string): void => {
  mkdirSync(target, { recursive: true })
  mkdirSync(dirname(at), { recursive: true })
  symlinkSync(target, at, 'junction')
  links.push(at)
}
const isUnder = (parent: string, child: string): boolean => {
  const r = relative(parent, child)
  return r !== '' && r.split(sep)[0] !== '..' && !isAbsolute(r)
}

describe('sha256Text', () => {
  it('is the hex sha256 of the UTF-8 text', () => {
    expect(sha256Text('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Text(LEAN_SKILL_TEXT)).toBe(sha(LEAN_SKILL_TEXT))
  })
})

describe('leanTargets', () => {
  it('names the three files in each config folder, under that folder', () => {
    expect(leanTargets([dir])).toEqual([
      { path: skill(dir), rel: LEAN_FILES[0].rel, text: LEAN_SKILL_TEXT },
      { path: review(dir), rel: LEAN_FILES[1].rel, text: LEAN_REVIEW_TEXT },
      { path: audit(dir), rel: LEAN_FILES[2].rel, text: LEAN_AUDIT_TEXT },
    ])
  })

  it('never plans a path in the working folder: relative folders and folders that do not exist are left out', () => {
    const missing = join(root, 'nowhere', '.claude')
    expect(leanTargets(['.claude', 'relative/dir', '', missing])).toEqual([])
    const planned = leanTargets([dir, '.', '.claude', process.cwd() + '-not-there'])
    expect(planned.map((t) => t.path)).toEqual(rec(dir).map((r) => r.path))
    for (const t of planned) expect(isUnder(process.cwd(), t.path), t.path).toBe(false)
  })

  it('names each physical file once when profiles share skills/ and commands/ through links', () => {
    const other = join(root, 'home', '.claude-work')
    link(join(dir, 'skills'), join(other, 'skills'))
    link(join(dir, 'commands'), join(other, 'commands'))
    expect(leanTargets([dir, other]).map((t) => t.path)).toEqual(rec(dir).map((r) => r.path))
    expect(leanTargets([other, dir]).map((t) => t.path)).toEqual(rec(other).map((r) => r.path))
    expect(leanTargets([dir, dir]).map((t) => t.path)).toEqual(rec(dir).map((r) => r.path))
  })
})

describe('leanFileKey', () => {
  it('keys a path whose last folders do not exist yet by its deepest existing folder, the rest as given', () => {
    const k = leanFileKey(join(root, 'no', 'such', 'SKILL.md'))
    expect(k).toBe(process.platform === 'win32' ? join(root, 'no', 'such', 'SKILL.md').toLowerCase() : join(root, 'no', 'such', 'SKILL.md'))
  })

  // Only Windows has a root that can be missing (a drive letter nothing is mounted on); '/' always exists. The letter
  // is the first free one from Z down to D, and with none free the test is skipped, never failed.
  it('keys a path on a drive that is not there as the path itself, case folded', (ctx) => {
    const why = process.platform !== 'win32'
      ? 'skipped: only Windows has a root that can be missing'
      : undefined
    const free = why ? undefined : 'ZYXWVUTSRQPONMLKJIHGFED'.split('').find((l) => !existsSync(`${l}:/`))
    const reason = why ?? (free === undefined ? 'skipped: no drive letter from Z to D is free' : undefined)
    if (reason) {
      console.info(`leanFileKey missing-drive test ${reason}`)
      ctx.skip(reason)
    }
    expect(leanFileKey(`${free}:/Users/Me/.claude/SKILL.md`))
      .toBe(win32.join(`${free!.toLowerCase()}:/`, 'users', 'me', '.claude', 'skill.md'))
  })
})

describe('installLeanFiles', () => {
  it('writes the three files, making skills/ and commands/ as needed, and records each hash', () => {
    const r = installLeanFiles([dir], [])
    expect(r.rows).toEqual([row(skill(dir), 'add', WHAT.skill), row(review(dir), 'add', WHAT.review), row(audit(dir), 'add', WHAT.audit)])
    expect(read(skill(dir))).toBe(LEAN_SKILL_TEXT)
    expect(read(review(dir))).toBe(LEAN_REVIEW_TEXT)
    expect(read(audit(dir))).toBe(LEAN_AUDIT_TEXT)
    expect(r.records).toEqual(rec(dir))
  })

  it('a second run writes nothing', () => {
    installLeanFiles([dir], [])
    const r = installLeanFiles([dir], rec(dir))
    expect(r.rows.map((x) => x.action)).toEqual(['unchanged', 'unchanged', 'unchanged'])
    expect(r.records).toEqual(rec(dir))
    expect(readdirSync(join(dir, 'commands')).sort()).toEqual(['termpolis-lean-audit.md', 'termpolis-lean-review.md'])
  })

  it("never writes over the user's own file of the same name, even one that carries the marker", () => {
    write(review(dir), 'My own review command.\n')
    write(audit(dir), `My audit.\n\n${LEAN_FILE_MARKER}\n`)
    const r = installLeanFiles([dir], [])
    expect(r.rows).toEqual([
      row(skill(dir), 'add', WHAT.skill),
      row(review(dir), 'skipped', WHAT.review, FOREIGN),
      row(audit(dir), 'skipped', WHAT.audit, FOREIGN),
    ])
    expect(read(review(dir))).toBe('My own review command.\n')
    expect(read(audit(dir))).toBe(`My audit.\n\n${LEAN_FILE_MARKER}\n`)
    expect(r.records).toEqual([rec(dir)[0]])
  })

  it('brings an older text of ours up to date: one Termpolis shipped, or the one the ledger recorded', () => {
    const old = `An older skill text.\n\n${LEAN_FILE_MARKER}\n`
    write(skill(dir), old)
    const r = installLeanFiles([dir], [], [...LEAN_SHIPPED_HASHES, sha(old)])
    expect(r.rows[0]).toEqual(row(skill(dir), 'update', WHAT.skill))
    expect(read(skill(dir))).toBe(LEAN_SKILL_TEXT)

    write(audit(dir), 'Recorded text.\n')
    const again = installLeanFiles([dir], [{ path: audit(dir), sha256: sha('Recorded text.\n') }])
    expect(again.rows[2]).toEqual(row(audit(dir), 'update', WHAT.audit))
    expect(read(audit(dir))).toBe(LEAN_AUDIT_TEXT)
    expect(again.records).toEqual(rec(dir))
    // The default list is what Termpolis shipped: that older text is not in it.
    write(skill(dir), old)
    expect(installLeanFiles([dir], []).rows[0]).toEqual(row(skill(dir), 'skipped', WHAT.skill, FOREIGN))
  })

  it('reports a write it could not make, writes the rest and never throws', () => {
    mkdirSync(`${audit(dir)}.termpolis-${process.pid}.tmp`, { recursive: true })
    const r = installLeanFiles([dir], [])
    expect(r.rows[0]).toEqual(row(skill(dir), 'add', WHAT.skill))
    expect(r.rows[2]).toEqual(row(audit(dir), 'skipped', WHAT.audit, WRITE_ERROR))
    expect(existsSync(audit(dir))).toBe(false)
    expect(r.records.map((x) => x.path)).toEqual([skill(dir), review(dir)])
  })

  it('reports a file it cannot read, and leaves it', () => {
    mkdirSync(review(dir), { recursive: true })
    const r = installLeanFiles([dir], [])
    expect(r.rows[1]).toEqual(row(review(dir), 'skipped', WHAT.review, WRITE_ERROR))
    expect(r.records.map((x) => x.path)).toEqual([skill(dir), audit(dir)])
  })

  it('writes each physical file once across linked profiles', () => {
    const other = join(root, 'home', '.claude-work')
    link(join(dir, 'skills'), join(other, 'skills'))
    link(join(dir, 'commands'), join(other, 'commands'))
    const r = installLeanFiles([dir, other], [])
    expect(r.rows.map((x) => [x.file, x.action])).toEqual(rec(dir).map((x) => [x.path, 'add']))
    expect(read(skill(other))).toBe(LEAN_SKILL_TEXT)
    expect(r.records).toEqual(rec(dir))
  })
})

describe('removeLeanFiles', () => {
  it('takes back the three files, prunes the empty skill folder and leaves skills/ and commands/', () => {
    installLeanFiles([dir], [])
    const r = removeLeanFiles([dir], rec(dir))
    expect(r.rows).toEqual([row(skill(dir), 'remove', WHAT.skill), row(review(dir), 'remove', WHAT.review), row(audit(dir), 'remove', WHAT.audit)])
    expect(r.kept).toEqual([])
    expect(existsSync(join(dir, 'skills', 'termpolis-lean'))).toBe(false)
    expect(existsSync(join(dir, 'skills'))).toBe(true)
    expect(readdirSync(join(dir, 'commands'))).toEqual([])
  })

  it('a skill folder holding anything else is kept', () => {
    installLeanFiles([dir], [])
    write(join(dir, 'skills', 'termpolis-lean', 'notes.md'), 'mine\n')
    removeLeanFiles([dir], rec(dir))
    expect(existsSync(skill(dir))).toBe(false)
    expect(read(join(dir, 'skills', 'termpolis-lean', 'notes.md'))).toBe('mine\n')
  })

  it('takes back a shipped text even with no ledger record (the ledger was lost)', () => {
    installLeanFiles([dir], [])
    expect(removeLeanFiles([dir], []).rows.map((x) => x.action)).toEqual(['remove', 'remove', 'remove'])
    expect(existsSync(review(dir))).toBe(false)
  })

  it('keeps a file of ours the user edited, and says so; a file of the user that never was ours is left with no row', () => {
    installLeanFiles([dir], [])
    write(audit(dir), `${LEAN_AUDIT_TEXT}One more line of mine.\n`)
    const r = removeLeanFiles([dir], rec(dir))
    expect(r.rows[2]).toEqual(row(audit(dir), 'skipped', WHAT.audit, /changed/))
    expect(read(audit(dir))).toBe(`${LEAN_AUDIT_TEXT}One more line of mine.\n`)
    expect(r.kept).toEqual([])

    rmSync(join(dir, 'commands'), { recursive: true, force: true })
    write(review(dir), 'My own review command.\n')
    const again = removeLeanFiles([dir], [])
    expect(again.rows).toEqual([])
    expect(read(review(dir))).toBe('My own review command.\n')
  })

  it('takes back a recorded file outside the folders given (a profile no longer listed)', () => {
    const gone = join(root, 'home', '.claude-old')
    mkdirSync(gone, { recursive: true })
    installLeanFiles([gone], [])
    const r = removeLeanFiles([dir], rec(gone))
    expect(r.rows.map((x) => [x.file, x.action])).toEqual(rec(gone).map((x) => [x.path, 'remove']))
    expect(existsSync(skill(gone))).toBe(false)
  })

  it('a file it could not take back stays on record, reported; nothing throws', () => {
    mkdirSync(review(dir), { recursive: true })
    const recorded = [{ path: review(dir), sha256: sha(LEAN_REVIEW_TEXT) }]
    const r = removeLeanFiles([dir], recorded)
    expect(r.rows).toEqual([row(review(dir), 'skipped', WHAT.review, WRITE_ERROR)])
    expect(r.kept).toEqual(recorded)
  })

  it('a folder where a file of ours should be, with no record of it, is left with no row', () => {
    mkdirSync(review(dir), { recursive: true })
    const r = removeLeanFiles([dir], [])
    expect(r.rows).toEqual([])
    expect(r.kept).toEqual([])
    expect(existsSync(review(dir))).toBe(true)
  })

  it('a record with a relative path, or a name lean mode never writes, is not acted on', () => {
    installLeanFiles([dir], [])
    const stray = join(root, 'home', 'notes.md')
    write(stray, LEAN_SKILL_TEXT)
    const r = removeLeanFiles([], [
      { path: join('home', '.claude', 'commands', 'termpolis-lean-review.md'), sha256: sha(LEAN_REVIEW_TEXT) },
      { path: stray, sha256: sha(LEAN_SKILL_TEXT) },
    ])
    expect(r).toEqual({ rows: [], kept: [] })
    expect(read(stray)).toBe(LEAN_SKILL_TEXT)
    expect(existsSync(review(dir))).toBe(true)
  })

  it('removes each physical file once across linked profiles, with no failure for the other path', () => {
    const other = join(root, 'home', '.claude-work')
    link(join(dir, 'skills'), join(other, 'skills'))
    link(join(dir, 'commands'), join(other, 'commands'))
    const { records } = installLeanFiles([dir, other], [])
    const r = removeLeanFiles([other, dir], records)
    expect(r.rows.map((x) => x.action)).toEqual(['remove', 'remove', 'remove'])
    expect(r.kept).toEqual([])
    expect(existsSync(skill(dir))).toBe(false)
  })
})
