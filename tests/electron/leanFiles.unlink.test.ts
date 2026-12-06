// @vitest-environment node
// LEANMODE (1.64.0): a lean file Termpolis can read but not delete. No file mode makes that happen on every OS (on
// Windows Node deletes a read-only file, and root deletes anything), so this file alone wraps fs.unlinkSync to refuse
// the paths a test names; every other fs call is the real one. Mutant lf-unlink-kept proves the wrap reaches the code.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const refuse = vi.hoisted(() => new Set<string>())
const unlinked = vi.hoisted(() => [] as string[])
// 'fs' exactly as src/main/leanFiles.ts imports it.
vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs')
  return {
    ...actual,
    unlinkSync: (p: import('fs').PathLike): void => {
      unlinked.push(String(p))
      if (refuse.has(String(p))) throw Object.assign(new Error(`EPERM: operation not permitted, unlink '${String(p)}'`), { code: 'EPERM' })
      actual.unlinkSync(p)
    },
  }
})

import { installLeanFiles, removeLeanFiles } from '../../src/main/leanFiles'
import { LEAN_SKILL_TEXT } from '../../src/shared/leanText'

let root: string
let dir: string

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tp-lean-unlink-')))
  dir = join(root, 'home', '.claude')
  mkdirSync(dir, { recursive: true })
})

afterEach(() => {
  refuse.clear()
  unlinked.length = 0
  rmSync(root, { recursive: true, force: true })
})

describe('removeLeanFiles when a delete is refused', () => {
  it('a file it can read but not delete stays on record, reported, and its skill folder stays', () => {
    const { records } = installLeanFiles([dir], [])
    const [skillFile, reviewFile, auditFile] = records.map((r) => r.path)
    refuse.add(skillFile)
    unlinked.length = 0
    const r = removeLeanFiles([dir], records)
    // The fake was the unlinkSync the code called: once per file, the refused one included (no false green).
    expect(unlinked).toEqual([skillFile, reviewFile, auditFile])
    expect(r.rows).toEqual([
      { agent: 'claude', file: skillFile, action: 'skipped', what: 'Lean mode skill', error: expect.stringMatching(/EPERM/) },
      expect.objectContaining({ file: reviewFile, action: 'remove' }),
      expect.objectContaining({ file: auditFile, action: 'remove' }),
    ])
    expect(r.kept).toEqual([records[0]])
    expect(readFileSync(skillFile, 'utf8')).toBe(LEAN_SKILL_TEXT)
    expect(existsSync(dirname(skillFile))).toBe(true)
  })

  it('a file of ours it cannot delete and has no record of is reported, and nothing new goes on record', () => {
    const { records } = installLeanFiles([dir], [])
    const skillFile = records[0].path
    refuse.add(skillFile)
    unlinked.length = 0
    const r = removeLeanFiles([dir], [])
    expect(unlinked).toEqual(records.map((x) => x.path))
    expect(r.rows[0]).toEqual({ agent: 'claude', file: skillFile, action: 'skipped', what: 'Lean mode skill', error: expect.stringMatching(/EPERM/) })
    expect(r.kept).toEqual([])
    expect(readFileSync(skillFile, 'utf8')).toBe(LEAN_SKILL_TEXT)
  })
})
