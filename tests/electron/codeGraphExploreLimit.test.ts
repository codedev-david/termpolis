import { describe, it, expect, vi, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

// The string limit shrunk to a few bytes, so a file "too big to decode as one string" is an ordinary small file here.
vi.mock('../../src/main/fileLines', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/fileLines')>()),
  MAX_SINGLE_STRING_BYTES: 16,
}))

import { buildCodeGraph, codeExplore, graphKeyForRoot, _resetCodeGraphForTests } from '../../src/main/codeGraph'

afterEach(() => _resetCodeGraphForTests())

describe('code_explore reads a source file only when it decodes as one string (WP6 R3-3)', () => {
  it('gives no source for a file in the project past the string limit, and reads one within it', async () => {
    const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cg-explore-limit-')))
    try {
      const big = path.join(proj, 'big.ts')
      const small = path.join(proj, 'small.ts')
      fs.writeFileSync(big, 'export function bigOne() { return 12345 }\n') // past 16 bytes
      fs.writeFileSync(small, 'function s(){}\n') // 15 bytes
      const key = graphKeyForRoot(proj)
      await buildCodeGraph({ listFiles: async () => [big, small], readFile: async (f) => fs.readFileSync(f, 'utf8'), root: proj }, key)
      const res = await codeExplore('bigOne', undefined, key)
      expect(res?.symbol.name).toBe('bigOne')
      expect(res?.source).toBe('')
      expect((await codeExplore('s', undefined, key))?.source).toBe('function s(){}')
    } finally {
      fs.rmSync(proj, { recursive: true, force: true })
    }
  })
})
