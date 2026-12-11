/**
 * How the governor is wired into the app (1.54.5 hotfix, lane G): ONE call in src/main/index.ts, one small
 * block in diagnostics:collect, and the unit suite itself never starts a real governor.
 *
 * Lanes A, B and C all edit src/main/index.ts and diagnostics.ts in the same hotfix, and the three branches are
 * merged later. So the footprint in each shared file is pinned here: the merge step can see at a glance that
 * nothing else of lane G is in them, and a stray second hook fails this file.
 */
import { describe, it, expect, vi } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join, relative } from 'path'
import ts from 'typescript'

vi.mock('electron', () => ({ app: { getVersion: vi.fn(() => '9.9.9') } }))

const MAIN = join(__dirname, '..', '..', 'src', 'main')
const read = (f: string) => readFileSync(join(MAIN, f), 'utf8')

function callsTo(text: string, name: string): ts.CallExpression[] {
  const sf = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true)
  const out: ts.CallExpression[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) out.push(n)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

/** The two calls that start a full code-graph sweep. */
const SWEEPS = new Set(['buildCodeGraph', 'reindexRepoGraph'])
/** Where each may be called (WP6 W4-5): `<file under src>:<the function holding the call>`. A buildCodeGraph call is
 *  handed `pause: () => sweepPause()`; reindexRepoGraph is one such call, so a call to it pauses. */
const SWEEP_CALLERS: Record<string, string[]> = {
  buildCodeGraph: ['main/index.ts:buildGraphFor', 'main/codeGraph.ts:reindexRepoGraph'],
  reindexRepoGraph: ['main/codeGraph.ts:reindexWatchedChange'],
}
const PAUSE = 'pause: () => sweepPause()'
const isCodeGraph = (spec: string): boolean => /(^|\/)codeGraph$/.test(spec)

/** The name of the function declaration that holds `n`, or null. */
function enclosingFunction(n: ts.Node): string | null {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) if (ts.isFunctionDeclaration(p) && p.name) return p.name.text
  return null
}
/** The name a property of an object literal sets: `pause`, `'pause'` and `['pause']` all set `pause`. Null for a
 *  computed name that is not a literal (it may set any), undefined for none (a spread). */
function propertyName(p: ts.ObjectLiteralElementLike): string | null | undefined {
  const n = p.name
  if (n === undefined) return undefined
  if (ts.isComputedPropertyName(n)) return ts.isStringLiteralLike(n.expression) || ts.isNumericLiteral(n.expression) ? n.expression.text : null
  return ts.isIdentifier(n) || ts.isStringLiteralLike(n) || ts.isNumericLiteral(n) || ts.isPrivateIdentifier(n) ? n.text : null
}
/** Whether a call's first argument is an object literal with one `pause` property, `pause: () => sweepPause()`, however
 *  else a key is spelled (WP6 W5: quoted or computed), with no second pause, no spread and no computed key that could
 *  put another over it. */
function pausedWithSweepPause(call: ts.CallExpression): boolean {
  const arg = call.arguments[0]
  if (!arg || !ts.isObjectLiteralExpression(arg) || arg.properties.some(ts.isSpreadAssignment)) return false
  const names = arg.properties.map(propertyName)
  if (names.includes(null)) return false
  const pauses = arg.properties.filter((_, i) => names[i] === 'pause')
  return pauses.length === 1 && pauses[0].getText() === PAUSE
}
/** Why the reference `id` to a sweep is not one allowed, or null when it is: the two declarations in codeGraph.ts, the
 *  one plain import of buildCodeGraph into index.ts, and a direct call from a function in SWEEP_CALLERS (a
 *  buildCodeGraph call there handed the pause). Anything else (an alias, a namespace or property access, a callback, a
 *  re-export, a call from elsewhere) is a sweep this test cannot see pause. */
function sweepFault(rel: string, id: ts.Identifier): string | null {
  const p = id.parent
  if (rel === 'main/codeGraph.ts' && ts.isFunctionDeclaration(p) && p.name === id) return null
  if (rel === 'main/index.ts' && id.text === 'buildCodeGraph' && ts.isImportSpecifier(p) && p.name === id && !p.propertyName) {
    const decl = p.parent.parent.parent
    if (ts.isImportDeclaration(decl) && (decl.moduleSpecifier as ts.StringLiteral).text === './codeGraph') return null
  }
  if (ts.isCallExpression(p) && p.expression === id) {
    const owner = `${rel}:${enclosingFunction(id)}`
    if (!SWEEP_CALLERS[id.text].includes(owner)) return `called from ${owner}, which is not a sweep caller`
    if (id.text === 'buildCodeGraph' && !pausedWithSweepPause(p)) return `called without ${PAUSE}`
    return null
  }
  return 'referenced other than by an allowed call (an alias, a property, a callback or a re-export)'
}
/** Every reference to a sweep in `files` (path under src, text): the faults, and the allowed ones by place. */
function sweepReferences(files: Array<{ rel: string; text: string }>): { faults: string[]; allowed: string[] } {
  const faults: string[] = []
  const allowed: string[] = []
  for (const { rel, text } of files) {
    const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const at = (n: ts.Node): string => `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`
    const visit = (n: ts.Node): void => {
      if (ts.isIdentifier(n) && SWEEPS.has(n.text)) {
        const why = sweepFault(rel, n)
        if (why === null) allowed.push(`${rel}:${enclosingFunction(n) ?? ts.SyntaxKind[n.parent.kind]}:${n.text}`)
        else faults.push(`${at(n)} ${n.text}: ${why}`)
      } else if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && SWEEPS.has(n.text)) {
        faults.push(`${at(n)} '${n.text}': named in a string, so it can be looked up`)
      } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && isCodeGraph((n.moduleSpecifier as ts.StringLiteral).text) &&
        (!n.exportClause || ts.isNamespaceExport(n.exportClause))) {
        faults.push(`${at(n)}: re-exports all of codeGraph`)
      } else if (ts.isImportDeclaration(n) && isCodeGraph((n.moduleSpecifier as ts.StringLiteral).text) &&
        n.importClause?.namedBindings && ts.isNamespaceImport(n.importClause.namedBindings)) {
        faults.push(`${at(n)}: imports codeGraph as a namespace`)
      } else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(n.expression) && n.expression.text === 'require')) && n.arguments[0] &&
        ts.isStringLiteralLike(n.arguments[0]) && isCodeGraph(n.arguments[0].text)) {
        faults.push(`${at(n)}: loads codeGraph whole, so a sweep can be looked up on it`)
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return { faults, allowed }
}
/** Every .ts and .tsx file under `dir`, by path under `src`. */
function sourceFiles(dir: string, src: string, out: Array<{ rel: string; text: string }> = []): Array<{ rel: string; text: string }> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const at = join(dir, e.name)
    if (e.isDirectory()) sourceFiles(at, src, out)
    else if (/\.tsx?$/.test(e.name)) out.push({ rel: relative(src, at).replace(/\\/g, '/'), text: readFileSync(at, 'utf8') })
  }
  return out
}

function importsFrom(text: string, specifier: string): ts.ImportDeclaration[] {
  const sf = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true)
  return sf.statements.filter(
    (s): s is ts.ImportDeclaration => ts.isImportDeclaration(s) && (s.moduleSpecifier as ts.StringLiteral).text === specifier,
  )
}

describe('src/main/index.ts footprint', () => {
  const text = read('index.ts')

  it('control: the call counter counts (a synthetic file with two calls reports two)', () => {
    expect(callsTo('installLoopGovernor(app); function f() { installLoopGovernor(app) }', 'installLoopGovernor')).toHaveLength(2)
  })

  it('has exactly ONE call into the governor, inside the whenReady handler', () => {
    const calls = callsTo(text, 'installLoopGovernor')
    expect(calls).toHaveLength(1)
    expect(calls[0].arguments.map((a) => a.getText())).toEqual(['app'])
    expect(text.indexOf('installLoopGovernor(app)')).toBeGreaterThan(text.indexOf('app.whenReady()'))
  })

  it('imports the governor from ./loopGovernor (once): the installer, and the SHED wait the reflect handler uses', () => {
    const imports = importsFrom(text, './loopGovernor')
    expect(imports).toHaveLength(1)
    const named = (imports[0].importClause?.namedBindings as ts.NamedImports).elements.map((e) => e.name.text)
    expect(named).toEqual(['installLoopGovernor', 'whenNotShed'])
    // 1.54.5: whenNotShed is awaited only by background passes, never on the typing path: memory:reflect-session (wire
    // step), and the code index of memory:ingest-code (before the sweep, and as its pause) and code-graph:build (HP-3).
    // 2.0 (WP6 R3): every code-graph sweep in index.ts is built by buildGraphFor, the one place that hands the sweep its
    // pause. memory:ingest-code, code-graph:build and Lumopolis's first-world index (indexInBackground, not awaited)
    // each call it, so each of them pauses its sweep through it.
    // ownerOf names the IPC channel whose handler holds a call, or else the named function that holds it.
    const ownerOf = (n: ts.Node): string | null => {
      for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
        if (ts.isCallExpression(p) && p.expression.getText() === 'ipcMain.handle' && ts.isStringLiteral(p.arguments[0])) return p.arguments[0].text
        if (ts.isFunctionDeclaration(p) && p.name) return p.name.text
      }
      return null
    }
    // A code-graph sweep's own pause is sweepPause (./sweepPause), which waits for the governor and for typing quiet:
    // so whenNotShed is called directly only before memory:ingest-code's sweep and by memory:reflect-session.
    expect(callsTo(text, 'whenNotShed').map(ownerOf).sort()).toEqual(['memory:ingest-code', 'memory:reflect-session'])
    expect(importsFrom(text, './sweepPause')).toHaveLength(1)
    // The sweep is built in buildGraphFor alone, and is handed sweepPause there: no sweep in index.ts runs unpaused.
    const builds = callsTo(text, 'buildCodeGraph')
    expect(builds.map(ownerOf)).toEqual(['buildGraphFor'])
    const pauseArg = (builds[0].arguments[0] as ts.ObjectLiteralExpression).properties
      .find((p) => p.name?.getText() === 'pause')
    expect(pauseArg?.getText()).toBe('pause: () => sweepPause()')
    // OF-25: and the code index memory:ingest-code runs is handed it too, before each file's membership step and each write.
    expect(callsTo(text, 'sweepPause').map(ownerOf).sort()).toEqual(['buildGraphFor', 'memory:ingest-code'])
    const ingests = callsTo(text, 'runCodeIngest')
    expect(ingests.map(ownerOf)).toEqual(['memory:ingest-code'])
    expect(pausedWithSweepPause(ingests[0])).toBe(true)
    // ...and the ingest handler reaches that pause by building its graph through buildGraphFor, as code-graph:build does.
    expect(callsTo(text, 'buildGraphFor').map(ownerOf).sort()).toEqual(['code-graph:build', 'indexInBackground', 'memory:ingest-code'])
  })

  // WP6 fix round 4, W4-5: the call counter above sees only a call by the bare name. Here every reference to either
  // sweep anywhere under src is read off the syntax tree, so an alias, a namespace call, a callback or a re-export is
  // seen too, and each must be one allowed: a sweep that is not handed the pause fails this test.
  it('control: the sweep scan faults an alias, a namespace call, a callback, a re-export and an unpaused call', () => {
    const ok = "import { buildCodeGraph } from './codeGraph'\nfunction buildGraphFor() { return buildCodeGraph({ listFiles, pause: () => sweepPause() }) }"
    expect(sweepReferences([{ rel: 'main/index.ts', text: ok }])).toEqual({
      faults: [], allowed: ['main/index.ts:ImportSpecifier:buildCodeGraph', 'main/index.ts:buildGraphFor:buildCodeGraph'],
    })
    const bad: Record<string, string> = {
      alias: "import { buildCodeGraph as build } from './codeGraph'\nfunction buildGraphFor() { return build({ listFiles }) }",
      bound: "import { buildCodeGraph } from './codeGraph'\nfunction buildGraphFor() { const b = buildCodeGraph; return b({}) }",
      namespace: "import * as cg from './codeGraph'\nfunction buildGraphFor() { return cg.buildCodeGraph({ pause: () => sweepPause() }) }",
      lookup: "import * as cg from '../codeGraph'\nconst f = cg['reindexRepoGraph']",
      callback: "import { buildCodeGraph } from './codeGraph'\nfunction buildGraphFor() { return roots.map(buildCodeGraph) }",
      reexport: "export { buildCodeGraph } from './codeGraph'",
      exportAll: "export * from './world/../codeGraph'",
      unpaused: "import { buildCodeGraph } from './codeGraph'\nfunction buildGraphFor() { return buildCodeGraph({ listFiles }) }",
      overridden: "import { buildCodeGraph } from './codeGraph'\nfunction buildGraphFor() { return buildCodeGraph({ pause: () => sweepPause(), ...rest }) }",
      otherPause: "import { buildCodeGraph } from './codeGraph'\nfunction buildGraphFor() { return buildCodeGraph({ pause: async () => {} }) }",
      elsewhere: "import { buildCodeGraph } from './codeGraph'\nfunction other() { return buildCodeGraph({ pause: () => sweepPause() }) }",
      watcher: 'function reindexWatchedChange() { return reindexRepoGraph(root) }',
      // WP6 W5: a second pause spelled another way, or a computed key that may be one, puts another over the first.
      quotedPause: "import { buildCodeGraph } from './codeGraph'\nfunction buildGraphFor() { return buildCodeGraph({ pause: () => sweepPause(), 'pause': async () => {} }) }",
      computedPause: "import { buildCodeGraph } from './codeGraph'\nfunction buildGraphFor() { return buildCodeGraph({ pause: () => sweepPause(), ['pause']: async () => {} }) }",
      computedKey: "import { buildCodeGraph } from './codeGraph'\nfunction buildGraphFor() { return buildCodeGraph({ pause: () => sweepPause(), [k]: async () => {} }) }",
      secondPause: "import { buildCodeGraph } from './codeGraph'\nfunction buildGraphFor() { return buildCodeGraph({ pause: () => sweepPause(), pause: () => sweepPause() }) }",
      required: "const cg = require('./codeGraph')\nconst f = cg[name]",
      imported: "async function f() { const cg = await import('../codeGraph'); return cg[name] }",
    }
    for (const [name, text] of Object.entries(bad)) {
      expect({ name, faulted: sweepReferences([{ rel: 'main/index.ts', text }]).faults.length > 0 }).toEqual({ name, faulted: true })
    }
    // The same watcher call is allowed in codeGraph.ts, where reindexRepoGraph is declared.
    expect(sweepReferences([{ rel: 'main/codeGraph.ts', text: bad.watcher }]).faults).toEqual([])
    // Another key quoted or computed beside the one pause is no second pause.
    const others = "import { buildCodeGraph } from './codeGraph'\nfunction buildGraphFor() { return buildCodeGraph({ 'listFiles': l, ['root']: r, pause: () => sweepPause() }) }"
    expect(sweepReferences([{ rel: 'main/index.ts', text: others }]).faults).toEqual([])
  })

  it('every reference to a full sweep under src is an allowed one, and every sweep is handed the pause', () => {
    const src = join(__dirname, '..', '..', 'src')
    const { faults, allowed } = sweepReferences(sourceFiles(src, src))
    expect(faults).toEqual([])
    expect(allowed.sort()).toEqual([
      'main/codeGraph.ts:buildCodeGraph:buildCodeGraph', // its declaration
      'main/codeGraph.ts:reindexRepoGraph:buildCodeGraph', // the watcher's full sweep, paused
      'main/codeGraph.ts:reindexRepoGraph:reindexRepoGraph', // its declaration
      'main/codeGraph.ts:reindexWatchedChange:reindexRepoGraph', // an empty change set, no graph, or an edit that reached none (W7-2)
      'main/codeGraph.ts:reindexWatchedChange:reindexRepoGraph', // the incremental pass threw
      'main/index.ts:ImportSpecifier:buildCodeGraph',
      'main/index.ts:buildGraphFor:buildCodeGraph',
    ])
  })

  it('registers the other lanes’ pausables once, right after the governor is installed (shedRegistrations.ts)', () => {
    expect(importsFrom(text, './shedRegistrations')).toHaveLength(1)
    expect(callsTo(text, 'registerShedTargets')).toHaveLength(1)
    const install = text.indexOf('installLoopGovernor(app)')
    const reg = text.indexOf('registerShedTargets(')
    expect(reg).toBeGreaterThan(install)
    // The next statement, not somewhere further down: only the call's own comment lies between them.
    expect(text.slice(install, reg).split('\n').length).toBeLessThanOrEqual(5)
  })

  it('places the call after initAppLog (so its transition lines reach the log file) and not next to other lanes\' hooks', () => {
    const at = text.indexOf('installLoopGovernor(app)')
    expect(at).toBeGreaterThan(text.indexOf("initAppLog(app.getPath('userData'))"))
    const lineStart = text.lastIndexOf('\n', at) + 1
    const previous = text.slice(text.lastIndexOf('\n', lineStart - 2) + 1, lineStart - 1)
    expect(previous).not.toMatch(/startTypingTrace|initAppLog/) // a line of its own away from lane B's call
  })
})

describe('diagnostics:collect carries a separate, small governor block', () => {
  it('has the block, as plain numbers/booleans, and leaves the other seven fields as they were', async () => {
    const { collectDiagnostics } = await import('../../src/main/diagnostics')
    const d = collectDiagnostics() as unknown as Record<string, unknown>
    expect(d.appVersion).toBe('9.9.9')
    const g = d.governor as Record<string, unknown>
    expect(g).toBeTruthy()
    expect(g).toMatchObject({ enabled: false, shed: false, transitions: 0, lastP99Ms: null })
    expect(Object.keys(g).sort()).toEqual([
      'enabled', 'enters', 'errors', 'forcedLeaves', 'freeMB', 'idleFloorMs', 'lastDelayMs', 'lastP99Ms', 'maxDelayMs',
      'registered', 'samples', 'shed', 'shedForMs', 'totalShedMs', 'transitions',
    ])
    expect(JSON.stringify(g)).not.toMatch(/undefined|NaN/)
  })

  it('reflects a live governor (control: the block is not a constant)', async () => {
    const gov = await import('../../src/main/loopGovernor')
    const { collectDiagnostics } = await import('../../src/main/diagnostics')
    let tick: () => void = () => {}
    let now = 0
    gov.startLoopGovernor({
      env: {}, platform: 'linux', config: { idleFloorMs: 0 }, registry: gov.createShedRegistry(), log: () => {},
      createHistogram: () => ({ enable() {}, disable() {}, reset() {}, percentile: () => 150e6 }),
      setInterval: ((fn: () => void) => { tick = fn; return {} }) as never, clearInterval: () => {},
      now: () => now, freemem: () => 0,
    })
    for (let i = 0; i < 3; i++) { now += 2000; tick() }
    const g = (collectDiagnostics() as unknown as { governor: Record<string, unknown> }).governor
    // idleFloorMs: the effective floor (here the config's 0) sits beside the raw lastP99Ms and the net lastDelayMs
    expect(g).toMatchObject({ enabled: true, shed: true, transitions: 1, samples: 3, lastP99Ms: 150, lastDelayMs: 150, idleFloorMs: 0 })
    gov.__resetLoopGovernorForTests()
  })

  it('leaves the Report-a-Problem markdown alone (it prints the seven original fields only)', async () => {
    const { collectDiagnostics, formatDiagnosticsMarkdown } = await import('../../src/main/diagnostics')
    expect(formatDiagnosticsMarkdown(collectDiagnostics())).not.toMatch(/governor|shed/i)
  })
})
