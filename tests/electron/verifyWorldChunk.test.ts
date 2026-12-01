// The World chunk's name is fixed (assets/lumopolis-world.js) because Lumopolis's Try again asks for
// it again at a new address (lumopolis-world.js?attempt=N, see components/World/worldChunk.ts). This
// is the build check that fails if a change to the build renames the chunk, splits it, or stops the
// entry from loading it under that name.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, writeFileSync, rmSync } from 'fs'
import { spawnSync } from 'child_process'
import { join } from 'path'
import { tmpdir } from 'os'

import { WORLD_RETRY } from '../../src/renderer/src/components/World/worldChunkName'

const check = require('../../scripts/verifyWorldChunk.cjs')

let dir: string

beforeEach(() => {
  dir = join(tmpdir(), `world-chunk-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(join(dir, 'assets'), { recursive: true })
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

function file(name: string, source: string): void {
  writeFileSync(join(dir, name), source, 'utf8')
}

const PAGE = '<!doctype html><html><head><script type="module" crossorigin src="./assets/index-Ab12.js"></script></head><body></body></html>'
const ENTRY = 'import "./vendor-Zz9.js";const r="./lumopolis-world.js?attempt=";const l=()=>__vitePreload(()=>import("./lumopolis-world.js"),[]);export{a as R,b as j};'
const WORLD = 'import{R as r,j as e}from"./index-Ab12.js";globalThis.x=1;export{W as WorldView};'

/** A build as Vite lays it out: the page, its entry chunk, and the World chunk next to it. */
function goodBuild(): void {
  file('index.html', PAGE)
  file('assets/index-Ab12.js', ENTRY)
  file('assets/vendor-Zz9.js', 'export const v=1;')
  file('assets/lumopolis-world.js', WORLD)
  file('assets/layoutWorker-Q1.js', 'self.onmessage=()=>{};')
}

describe('verifyWorldChunk', () => {
  it('knows the name the app asks for, from the source', () => {
    expect(check.worldChunkName()).toBe('lumopolis-world.js')
  })

  it("looks for the retry's address as the app writes it", () => {
    expect(check.retryAddress(check.worldChunkName())).toBe(WORLD_RETRY)
  })

  it('reads static and dynamic imports from minified chunks', () => {
    expect(check.staticImports(WORLD)).toEqual(['./index-Ab12.js'])
    expect(check.staticImports(ENTRY)).toEqual(['./vendor-Zz9.js'])
    expect(check.dynamicImports(ENTRY)).toEqual(['./lumopolis-world.js'])
    expect(check.staticImports('import x from "./a.js"\nexport * from \'./b.js\'')).toEqual(['./a.js', './b.js'])
  })

  it('reads only the import block, so a string or comment that says import or export is not an import', () => {
    // The built World chunk has the export dialog's label "Proposal to export" followed by more strings: the
    // check once read that as an import of the text up to the next quote, and failed a sound build.
    const built = [
      'import { a as b } from "./index-Ab12.js";',
      'import "./vendor-Zz9.js";',
      'const el = jsx("select", {',
      '  "aria-label": "Proposal to export",',
      '  value: pick,',
      '  disabled: scope !== "proposal"',
      '});',
      '// import "./not-an-import.js"',
      'const t = `export * from "./nor-this.js"`;',
      'export {',
      '  WorldView',
      '};',
    ].join('\n')
    expect(check.staticImports(built)).toEqual(['./index-Ab12.js', './vendor-Zz9.js'])
    const banner = ['/* banner */', 'import x from "./a.js";', 'export { y } from "./b.js";', 'foo("import \'./c.js\'")'].join('\n')
    expect(check.staticImports(banner)).toEqual(['./a.js', './b.js'])
  })

  it('finds the entry chunk from the page', () => {
    goodBuild()
    expect(check.entryChunk(dir)).toBe('index-Ab12.js')
  })

  it('passes a build with the World chunk under its fixed name, loaded by the entry, loading only the entry', () => {
    goodBuild()
    expect(check.verify(dir, 'lumopolis-world.js')).toEqual([])
  })

  it('fails when the World chunk is missing or renamed', () => {
    goodBuild()
    rmSync(join(dir, 'assets/lumopolis-world.js'))
    file('assets/lumopolis-world-C3d4.js', WORLD)
    const problems = check.verify(dir, 'lumopolis-world.js')
    expect(problems.join('\n')).toMatch(/assets\/lumopolis-world\.js is missing/)
    expect(problems.join('\n')).toMatch(/lumopolis-world-C3d4\.js/)
  })

  it('fails when the World code is split into a chunk of its own', () => {
    goodBuild()
    file('assets/lumopolis-world.js', 'import"./index-Ab12.js";import{x}from"./WorldScene-E5f6.js";export{W as WorldView};')
    file('assets/WorldScene-E5f6.js', 'import"./index-Ab12.js";export const x=1;')
    expect(check.verify(dir, 'lumopolis-world.js').join('\n')).toMatch(/imports \.\/WorldScene-E5f6\.js/)
  })

  it('fails when the World chunk loads anything lazily', () => {
    goodBuild()
    file('assets/lumopolis-world.js', `${WORLD}const m=()=>import("./WorldMore-G7.js");`)
    expect(check.verify(dir, 'lumopolis-world.js').join('\n')).toMatch(/loads \.\/WorldMore-G7\.js lazily/)
  })

  it('fails when the entry no longer loads the World chunk by its name', () => {
    goodBuild()
    file('assets/index-Ab12.js', ENTRY.replace('import("./lumopolis-world.js")', 'import("./World-H8.js")'))
    expect(check.verify(dir, 'lumopolis-world.js').join('\n')).toMatch(/does not load \.\/lumopolis-world\.js/)
  })

  it("fails when the entry does not carry the retry's address", () => {
    goodBuild()
    file('assets/index-Ab12.js', 'const l=()=>import("./lumopolis-world.js");')
    // The dynamic import's own string is not the retry's address.
    expect(check.verify(dir, 'lumopolis-world.js').join('\n')).toMatch(/does not carry the retry's address \.\/lumopolis-world\.js\?attempt=/)
  })

  it('fails when the name is in the entry only for the log line, as a constant or written out', () => {
    // As the build lays out worldChunk.ts: the name's constant, the import, and the slow pane's log line, which
    // names the file and its attempt but builds no address. If the retry stopped using WORLD_RETRY, this is the
    // entry that would be left, and it must not pass.
    const logOnly = [
      'const WORLD_CHUNK = "lumopolis-world.js";',
      'const first = () => __vitePreload(() => import("./lumopolis-world.js"), [], import.meta.url);',
      'const file = a.n === 0 ? WORLD_CHUNK : `${WORLD_CHUNK}?attempt=${a.n}`;',
    ].join('\n')
    const inlined = 'const l=()=>import("./lumopolis-world.js");const f=a.n===0?"lumopolis-world.js":`lumopolis-world.js?attempt=${a.n}`;'
    for (const entry of [logOnly, inlined]) {
      goodBuild()
      file('assets/index-Ab12.js', entry)
      expect(check.verify(dir, 'lumopolis-world.js')).toEqual([
        "index-Ab12.js does not carry the retry's address ./lumopolis-world.js?attempt= (WORLD_RETRY, components/World/worldChunk.ts)",
      ])
    }
  })

  it("passes the retry's address however the build quotes it", () => {
    for (const r of ['"./lumopolis-world.js?attempt="', "'./lumopolis-world.js?attempt='", '`./lumopolis-world.js?attempt=${n}`']) {
      goodBuild()
      file('assets/index-Ab12.js', `const r=${r};const l=()=>import("./lumopolis-world.js");`)
      expect(check.verify(dir, 'lumopolis-world.js')).toEqual([])
    }
  })

  it('fails when the page has no entry chunk', () => {
    goodBuild()
    file('index.html', '<html></html>')
    expect(check.verify(dir, 'lumopolis-world.js').join('\n')).toMatch(/no module script/)
  })

  describe('main', () => {
    it('says OK and returns 0 for a good build', () => {
      goodBuild()
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      expect(check.main([dir])).toBe(0)
      expect(log.mock.calls[0][0]).toMatch(/^OK: .*lumopolis-world\.js/)
    })

    it('lists every problem and returns 1 for a bad build', () => {
      goodBuild()
      rmSync(join(dir, 'assets/lumopolis-world.js'))
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      expect(check.main([dir])).toBe(1)
      expect(err.mock.calls.every((c) => /^FAIL: /.test(c[0]))).toBe(true)
    })

    it('returns 2 when there is no build', () => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      expect(check.main([join(dir, 'nope')])).toBe(2)
      expect(err.mock.calls[0][0]).toMatch(/does not exist/)
    })

    it('pin: with no argument, main checks out/renderer under the working directory', () => {
      // CI runs the check as `node scripts/verifyWorldChunk.cjs out/renderer` from the repo root;
      // with no argument it must look in the same place.
      const build = dir
      dir = join(build, 'out', 'renderer')
      mkdirSync(join(dir, 'assets'), { recursive: true })
      goodBuild()
      dir = build
      vi.spyOn(process, 'cwd').mockReturnValue(build)
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      expect(check.main([])).toBe(0)
      expect(log.mock.calls[0][0]).toMatch(/^OK: renderer[\\/]assets[\\/]lumopolis-world\.js/)
    })
  })

  describe('cli', () => {
    it('run by node, it exits with what main returns', () => {
      goodBuild()
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      const exit = vi.fn()
      check.cli(true, [dir], exit)
      expect(exit.mock.calls).toEqual([[0]])
      check.cli(true, [join(dir, 'nope')], exit)
      expect(exit.mock.calls).toEqual([[0], [2]])
      expect(err.mock.calls[0][0]).toMatch(/does not exist/)
    })

    it('required by a test or a script, it neither checks nor exits', () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      const exit = vi.fn()
      check.cli(false, [join(dir, 'nope')], exit)
      expect(exit).not.toHaveBeenCalled()
      expect(log).not.toHaveBeenCalled()
      expect(err).not.toHaveBeenCalled()
    })

    it('pin: `node scripts/verifyWorldChunk.cjs <dir>` exits 0 for a good build and 2 for no build', () => {
      goodBuild()
      const script = require.resolve('../../scripts/verifyWorldChunk.cjs')
      const ok = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' })
      expect(ok.status).toBe(0)
      expect(ok.stdout).toMatch(/^OK: /)
      const none = spawnSync(process.execPath, [script, join(dir, 'nope')], { encoding: 'utf8' })
      expect(none.status).toBe(2)
      expect(none.stderr).toMatch(/does not exist/)
    })
  })
})

describe('the renderer build names the World chunk', () => {
  type Namer = (chunk: { facadeModuleId: string | null; name: string }) => string

  async function chunkFileNames(): Promise<Namer> {
    // The config sets VITE_APP_VERSION when it loads. Put it back, so nothing else sees it.
    const saved = process.env.VITE_APP_VERSION
    try {
      const { default: config } = await import('../../electron.vite.config')
      const output = (config.renderer as { build: { rollupOptions: { output: { chunkFileNames: Namer } } } }).build.rollupOptions.output
      return output.chunkFileNames
    } finally {
      if (saved === undefined) delete process.env.VITE_APP_VERSION
      else process.env.VITE_APP_VERSION = saved
    }
  }

  it('gives the World module its fixed name, on any OS', async () => {
    const name = await chunkFileNames()
    expect(name({ facadeModuleId: '/home/r/termpolis/src/renderer/src/components/World/index.ts', name: 'index' })).toBe(`assets/${check.worldChunkName()}`)
    expect(name({ facadeModuleId: String.raw`C:\r\termpolis\src\renderer\src\components\World\index.ts`, name: 'index' })).toBe('assets/lumopolis-world.js')
    expect(name({ facadeModuleId: '/r/src/renderer/src/components/World/index.tsx', name: 'index' })).toBe('assets/lumopolis-world.js')
  })

  it('leaves every other chunk hashed', async () => {
    const name = await chunkFileNames()
    expect(name({ facadeModuleId: '/r/src/renderer/src/components/World/WorldView.tsx', name: 'WorldView' })).toBe('assets/[name]-[hash].js')
    expect(name({ facadeModuleId: '/r/src/renderer/src/components/WorldX/index.ts', name: 'index' })).toBe('assets/[name]-[hash].js')
    expect(name({ facadeModuleId: '/r/src/renderer/src/components/ShellConfig/index.ts', name: 'index' })).toBe('assets/[name]-[hash].js')
    expect(name({ facadeModuleId: null, name: 'vendor' })).toBe('assets/[name]-[hash].js')
  })
})
