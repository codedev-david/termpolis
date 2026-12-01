// The stdio adapter is loaded in tests only as Node loads it for an agent: with require (createRequire), never through Vitest's import
// (a static import, import(), vi.importActual, vi.importMock, vi.mock or vi.doMock). A Vite import is a second instance of the same file,
// and coverage keeps one instance's counts: FLAKES 2a (run 46599712988) measured a file loaded both ways in one test file report 4 calls
// of the 7 made, and HOLD-C's diagnosis (run 46589891790) found the two ways in different test files shifting the adapter's map. Either
// way the hits are lost without a word, so the rule is the strict one: no Vite load of the adapter anywhere under tests/.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const ROOT = resolve(__dirname, '..', '..')
const TESTS = join(ROOT, 'tests')
const CODE = /\.(?:[cm]?[jt]s|tsx|jsx)$/
const ADAPTER = /stdio-adapter(?:\.cjs)?\b/
// This file's own examples (the pin below) are text, not loads.
const SELF = 'tests/electron/stdioAdapterLoadGuard.test.ts'

/** Every code file under tests/ that Vitest can load (its config leaves out any e2e folder). */
function codeFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'e2e' && e.name !== 'node_modules') out.push(...codeFiles(p)) }
    else if (CODE.test(e.name)) out.push(p)
  }
  return out
}

/** The text of the argument list of the call whose `(` is at `open`, or null if it is never closed. */
function argsAt(text: string, open: number): string | null {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) return text.slice(open + 1, i)
  }
  return null
}

/** Whether an argument names the adapter: by its own text, or through a name the file binds to text that does. */
function namesAdapter(text: string, arg: string): boolean {
  if (ADAPTER.test(arg)) return true
  // Names only, not the words inside its strings.
  for (const name of arg.replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, ' ').match(/[A-Za-z_$][\w$]*/g) ?? []) {
    const decl = new RegExp(`(?:const|let|var)\\s+${name.replace(/\$/g, '\\$')}\\s*(?::[^=]+)?=([^\\n]*)`).exec(text)
    if (decl && ADAPTER.test(decl[1])) return true
  }
  return false
}

/** Each way a file loads the adapter: 'vite' or 'require', with the line. */
function loads(text: string): Array<{ way: 'vite' | 'require'; line: number }> {
  const found: Array<{ way: 'vite' | 'require'; line: number }> = []
  const lineOf = (at: number): number => text.slice(0, at).split('\n').length
  for (const m of text.matchAll(/^\s*(?:import|export)\s[^'"`;]*?from\s*(['"`])([^'"`]+)\1|^\s*import\s*(['"`])([^'"`]+)\3/gm)) {
    if (ADAPTER.test(m[2] ?? m[4])) found.push({ way: 'vite', line: lineOf(m.index!) })
  }
  const calls: Array<[RegExp, 'vite' | 'require']> = [
    [/(?<![\w$.])import\s*\(/g, 'vite'],
    [/\bvi\s*\.\s*(?:importActual|importMock|mock|doMock)\s*(?:<[^>()]*>)?\s*\(/g, 'vite'],
    [/(?<![\w$.])require\s*\(/g, 'require'],
    [/\bcreateRequire\s*\([^()]*(?:\([^()]*\)[^()]*)*\)\s*\(/g, 'require'],
  ]
  for (const [re, way] of calls) {
    for (const m of text.matchAll(re)) {
      const open = m.index! + m[0].length - 1
      const arg = argsAt(text, open)
      if (arg !== null && namesAdapter(text, arg)) found.push({ way, line: lineOf(m.index!) })
    }
  }
  return found
}

describe('the stdio adapter is loaded in tests by require only, so coverage counts every hit', () => {
  const files = codeFiles(TESTS).map((p) => ({ file: relative(ROOT, p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') }))
    .filter(({ file }) => file !== SELF)

  it('no test file loads the adapter through Vitest\'s import, alone or beside a require', () => {
    const vite = files.flatMap(({ file, text }) => loads(text).filter((l) => l.way === 'vite').map((l) => `${file}:${l.line}`))
    expect(vite).toEqual([])
  })

  it('reads the files that do load it, each by require (the check above has something to find)', () => {
    const byRequire = files.filter(({ text }) => loads(text).some((l) => l.way === 'require')).map(({ file }) => file)
    expect(byRequire).toEqual(expect.arrayContaining([
      'tests/electron/mcpAdapterProjectScope.test.ts',
      'tests/electron/mcpToolPolicy.test.ts',
      'tests/electron/stdioAdapterInProcess.test.ts',
    ]))
  })

  it('pin: tells each Vite way from a require, through a literal and through a bound name', () => {
    const at = (src: string): string[] => loads(src).map((l) => l.way)
    expect(at("import a from '../../src/mcp-adapter/stdio-adapter.cjs'")).toEqual(['vite'])
    expect(at("import '../../src/mcp-adapter/stdio-adapter.cjs'")).toEqual(['vite'])
    expect(at("const m = await import('../../src/mcp-adapter/stdio-adapter.cjs')")).toEqual(['vite'])
    expect(at("const A = resolve(__dirname, 'src/mcp-adapter/stdio-adapter.cjs')\nawait import(A)")).toEqual(['vite'])
    expect(at("await vi.importActual<typeof X>('../../src/mcp-adapter/stdio-adapter.cjs')")).toEqual(['vite'])
    expect(at("vi.mock('../../src/mcp-adapter/stdio-adapter.cjs', () => ({}))")).toEqual(['vite'])
    expect(at("const r = createRequire(import.meta.url)\nr('x')\nrequire('../../src/mcp-adapter/stdio-adapter.cjs')")).toEqual(['require'])
    expect(at("createRequire(import.meta.url)(join(__dirname, 'src', 'mcp-adapter', 'stdio-adapter.cjs'))")).toEqual(['require'])
    expect(at("const A = join('src', 'mcp-adapter', 'stdio-adapter.cjs')\nspawn(process.execPath, [A])")).toEqual([])
    expect(at("await import('../../src/main/agentProof')")).toEqual([])
  })
})
