// GROUPCAP-2 diag (wip only, never for the batch branch): compile the world for several refs' src/ exactly as
// worldAcceptance does and dump what groupProject receives (files, fileImports, boundaries) and what it returns, so
// the grouping rule can be measured offline. Written to coverage/coverage-summary.json, a path unit-run uploads.
import { execFileSync } from 'child_process'
import { mkdirSync, readdirSync, writeFileSync } from 'fs'
import { readFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { describe, expect, it, vi } from 'vitest'

const captured: { snap: { files: string[]; fileImports: Record<string, string[]> }; bounds: unknown[]; out: unknown }[] = []
vi.mock('../../src/main/world/group', async (importOriginal) => {
  const m = await importOriginal<typeof import('../../src/main/world/group')>()
  return {
    ...m,
    groupProject: (snap: never, bounds: never, opts?: never) => {
      const out = m.groupProject(snap, bounds, opts)
      const s = snap as { files: string[]; fileImports: Record<string, string[]> }
      captured.push({ snap: { files: s.files, fileImports: s.fileImports }, bounds, out })
      return out
    }
  }
})

import { _resetCodeGraphForTests, buildCodeGraph, graphSnapshot } from '../../src/main/codeGraph'
import { compileWorld } from '../../src/main/world/compile'

const REPO = resolve(__dirname, '../..')
const REFS = '2350c23d11f71ed765c69c03cc18508483b9b5b0,69c2b456b4010cff31d7eb58d7a305260068ea2a,f0afa69bbc5dc37ad1ec2ff0d31902df09f03eb6,5493f9aa351d859f9c1b48e849d10d126aa0edea,4ce12a1e9cb6475d16c90e514d58b587f889784d,da6515450fcc760b8a8568af672efa5aeba99db5'.split(',')

function srcFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = `${dir}/${e.name}`
      if (e.isDirectory()) {
        if (e.name !== 'node_modules') walk(p)
      } else out.push(p)
    }
  }
  walk(`${root}/src`)
  return out.sort()
}

describe('groupcap2 dump', () => {
  it('dumps the grouping input of each ref', async () => {
    const dump: Record<string, unknown> = {}
    for (const ref of REFS) {
      const dir = join(tmpdir(), `gc2-${ref.slice(0, 8)}`).replace(/\\/g, '/')
      mkdirSync(dir, { recursive: true })
      execFileSync('git', ['fetch', '--no-tags', '--depth=1', 'origin', ref], { cwd: REPO, stdio: 'inherit' })
      execFileSync('bash', ['-c', `git archive ${ref} src | tar -x -C '${dir}'`], { cwd: REPO, stdio: 'inherit' })
      const key = `gc2-${ref}`
      _resetCodeGraphForTests()
      await buildCodeGraph({ listFiles: async () => srcFiles(dir), readFile: (f) => readFile(f, 'utf8') }, key)
      const snap = graphSnapshot(key, dir)
      const before = captured.length
      await compileWorld(
        { snap, projectKey: key, head: { head: '', dirty: false }, previous: null },
        {
          readFile: async (p) => {
            try {
              return await readFile(p, 'utf8')
            } catch {
              return null
            }
          },
          glob: async () => [],
          label: { llm: null, cache: { get: async () => null, set: async () => undefined }, excerpt: async () => '' },
          now: () => 0
        }
      )
      expect(captured.length).toBe(before + 1)
      dump[ref] = captured[captured.length - 1]
    }
    mkdirSync(join(REPO, 'coverage'), { recursive: true })
    writeFileSync(join(REPO, 'coverage', 'coverage-summary.json'), JSON.stringify(dump))
  }, 1_200_000)
})
