// @vitest-environment node
// vitest.config.ts's coverage.include, read the two ways Vitest reads it: picomatch with `contains` for every file a test
// loads (isIncluded), and tinyglobby from the repo root for the files no test loaded. mobile/ and relay/ are separate
// apps with their own gates, so the root gate must take only the repo's own src, whatever a root test imports.
import { createRequire } from 'node:module'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import config from '../../vitest.config'

// The copies Vitest itself loads, not whatever version the repo root happens to hoist.
const fromVitest = createRequire(createRequire(import.meta.url).resolve('vitest/package.json'))
const pm = fromVitest('picomatch') as { isMatch: (s: string, p: string | string[], o?: object) => boolean }
const { glob } = fromVitest('tinyglobby') as { glob: (p: string[], o: object) => Promise<string[]> }

const coverage = (config as { test: { coverage: { include: string[]; exclude: string[] } } }).test.coverage
const root = path.resolve(process.cwd()).replace(/\\/g, '/')
// As isIncluded calls it (node_modules/vitest/dist/chunks/coverage.*.js).
const included = (file: string, include: string[] = coverage.include): boolean =>
  pm.isMatch(file, include, { contains: true, dot: true, ignore: coverage.exclude })

describe('coverage.include: the repo root src only', () => {
  it('takes a root src file and leaves out mobile/src and relay/src files a root test imports', () => {
    expect(included(`${root}/src/main/offMainFiles.ts`)).toBe(true)
    expect(included(`${root}/src/renderer/src/App.tsx`)).toBe(true)
    expect(included(`${root}/mobile/src/wire/bytes.ts`)).toBe(false)
    expect(included(`${root}/mobile/src/net/remoteSession.ts`)).toBe(false)
    expect(included(`${root}/relay/src/quota.ts`)).toBe(false)
  })

  it('pin: an unanchored src/** took the mobile file, which is why the include is anchored', () => {
    expect(included(`${root}/mobile/src/wire/bytes.ts`, ['src/**/*.ts'])).toBe(true)
  })

  it('pin: finds every root src file from the repo root, the way Vitest lists the files no test loaded, and nothing else', async () => {
    const opts = { cwd: root, ignore: coverage.exclude, absolute: true, dot: true, onlyFiles: true }
    const anchored = (await glob(coverage.include, opts)).map((f) => f.replace(/\\/g, '/'))
    const bare = (await glob(['src/**/*.ts', 'src/**/*.tsx'], opts)).map((f) => f.replace(/\\/g, '/'))
    expect(anchored).toContain(`${root}/src/main/offMainFiles.ts`)
    expect(anchored.filter((f) => !f.startsWith(`${root}/src/`))).toEqual([])
    expect(anchored.length).toBeGreaterThan(500)
    expect([...anchored].sort()).toEqual([...bare].sort())
  })
})
