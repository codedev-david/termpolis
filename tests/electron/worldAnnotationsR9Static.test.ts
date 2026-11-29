// @vitest-environment node
// DSN R9 static listings. D9-3: every call that writes a world's notes or a design's snapshot goes through a guard (the
// issuing handle's check, on its chain). D9-5: every reader of raw claims (a part's stored list, notes hidden by the record
// included) decides through the one helper that returns the visible claims. Each listing is the whole of what the source
// holds: a new write or a new raw read fails here until it is listed, with the guard or the helper it goes through.
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const parse = (path: string): ts.SourceFile => ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.ES2022, true)

/** The names of the functions `node` is in, outermost first: a declaration's name, the variable or property an arrow is. */
function chainOf(node: ts.Node): string[] {
  const names: string[] = []
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    let name: string | undefined
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name) name = n.name.getText()
    else if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && n.parent) {
      const p = n.parent
      if (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p)) name = p.name.getText()
    }
    if (name !== undefined) names.unshift(name)
  }
  return names
}

/** Whether `node` is inside the callback handed to a call of one of `guards`. */
function inCallTo(node: ts.Node, guards: readonly string[]): boolean {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isCallExpression(n) && guards.includes(n.expression.getText()) && n.arguments.some((a) => a.pos <= node.pos && node.end <= a.end)) return true
  }
  return false
}

function walk(node: ts.Node, visit: (n: ts.Node) => void): void {
  visit(node)
  node.forEachChild((c) => walk(c, visit))
}

/** Every call of a file-writing function in `path`, as "the functions it is in > the call", with whether a guard holds it. */
function writesIn(path: string, writers: readonly string[], guards: readonly string[]): Array<{ at: string, guarded: boolean }> {
  const out: Array<{ at: string, guarded: boolean }> = []
  walk(parse(path), (n) => {
    if (!ts.isCallExpression(n)) return
    const callee = n.expression.getText()
    if (!writers.includes(callee)) return
    out.push({ at: `${chainOf(n).join(' > ')} > ${callee}`, guarded: inCallTo(n, guards) })
  })
  return out
}

describe('DSN R9 (D9-3): every write takes a guard path', () => {
  // The calls that write a file. writeAtomic/renameRetrying/keepPending are listed where they are called, so the listing is
  // the set of ways into the disk.
  const FS = ['writeFile', 'rename', 'rm', 'unlink', 'mkdir', 'copyFile', 'fsp.writeFile', 'fsp.rm', 'fsp.rename', 'fsp.mkdir',
    'writeAtomic', 'writeFileAtomic', 'renameRetrying', 'keepPending', 'moveAside', 'copyAside']

  it('annotations.ts: inside the store every write is the callback of guardedWrite (the issuing handle\'s check, its root waiting for it); the rest are listed with why', () => {
    const writes = writesIn('src/main/world/annotations.ts', FS, ['guardedWrite'])
    expect(writes.map((w) => `${w.guarded ? 'guarded' : 'open'}: ${w.at}`).sort()).toEqual(Object.keys(EXPECTED_ANNOTATION_WRITES).sort())
    // Inside the store all are guarded but adoption's (its intent record, keep, and its backup), made in the folder's queue for no handle.
    expect(writes.filter((w) => w.at.startsWith('buildStore > ') && !w.guarded && !/^buildStore > (keep|adopt) > /.test(w.at))).toEqual([])
  })

  it('worldStore.ts: a save writes through its handle (tx.write, the guard) and asks tx.check right before the rename', () => {
    const src = readFileSync('src/main/world/worldStore.ts', 'utf8')
    expect(src).toContain('await (tx?.write ? tx.write(write) : write())')
    expect(src).toMatch(/\(\) => \{\s*\/\/ DSN R9 \(D9-3a\)[^\n]*\n\s*tx\?\.check\?\.\(\)/)
    const writes = writesIn('src/main/world/worldStore.ts', FS, [])
    expect([...new Set(writes.map((w) => w.at))].sort()).toEqual(Object.keys(EXPECTED_STORE_WRITES).sort())
  })

  it('the design wrapper (withAnnotations) saves only on the transaction\'s handle; a project world\'s save has no notes to guard', () => {
    const saves: string[] = []
    walk(parse('src/main/world/annotations.ts'), (n) => {
      if (ts.isCallExpression(n) && n.expression.getText() === 'store.save') saves.push(`${chainOf(n).join(' > ')}: ${n.arguments.map((a) => a.getText()).join(', ')}`)
    })
    expect(saves).toEqual([
      'withAnnotations > save: doc, opts',
      'withAnnotations > save: out, { ...opts, tx }'
    ])
    expect(readFileSync('src/main/world/annotations.ts', 'utf8')).toContain("if (!isDesign(doc.projectKey)) return store.save(doc, opts)")
  })

  it('every call the store makes with a handle queues on that handle\'s chain (onChain), reads included', () => {
    const src = readFileSync('src/main/world/annotations.ts', 'utf8')
    const transactBody = src.slice(src.indexOf('const transact = '), src.indexOf('\n  }\n', src.indexOf('const transact = ')))
    expect(transactBody).toContain('onChain(')
    const store = src.slice(src.indexOf('const store: AnnotationStore = {'))
    for (const name of ['listStrict', 'reading']) {
      const body = store.slice(store.indexOf(`    ${name}: `), store.indexOf('\n    },', store.indexOf(`    ${name}: `)))
      expect(body, name).toMatch(/onChain\(|transact\(|run\(/)
    }
  })
})

describe('DSN R9 (D9-5): only visible notes decide', () => {
  it('every read of a part\'s raw claims list goes through visibleClaims (or shownClaims/capShown, built on it), or is listed as carrying the list whole', () => {
    const src = parse('src/main/world/annotations.ts')
    const helpers = ['visibleClaims', 'shownClaims', 'capShown']
    const readers: string[] = []
    walk(src, (n) => {
      // A raw read: `all[id]` / `all[itemId]` read (not written), or `stored.all` / `x.all` handed on.
      const isAllIndex = ts.isElementAccessExpression(n) && /\ball\b/.test(n.expression.getText())
      const isAllProp = ts.isPropertyAccessExpression(n) && n.name.getText() === 'all' && !ts.isPropertyAccessExpression(n.parent)
      if (!isAllIndex && !isAllProp) return
      const p = n.parent
      if (ts.isBinaryExpression(p) && p.left === n && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) return // a write
      if (ts.isPropertyAssignment(p) && p.name === n) return
      const via = helpers.find((h) => inCallTo(n, [h]))
      readers.push(`${chainOf(n).join(' > ')}: ${n.getText()}${via ? ` via ${via}` : ''}`)
    })
    expect(readers.sort()).toEqual(Object.keys(EXPECTED_RAW_READERS).sort())
  })

  it('capShown caps by what shows: built on visibleClaims', () => {
    const src = readFileSync('src/main/world/annotations.ts', 'utf8')
    const body = src.slice(src.indexOf('function capShown'), src.indexOf('\n}\n', src.indexOf('function capShown')))
    expect(body).toContain('visibleClaims(')
    const shown = src.slice(src.indexOf('function shownClaims'), src.indexOf('\n}\n', src.indexOf('function shownClaims')))
    expect(shown).toContain('visibleClaims(')
  })
})

/** Every way annotations.ts writes a file, and the guard it goes through. */
const EXPECTED_ANNOTATION_WRITES: Record<string, string> = {
  'guarded: buildStore > backUp > copyAside': "a read's backup, for the writer: guardedWrite asks its check first",
  'guarded: buildStore > backUp > moveAside': 'the same, moved aside',
  'guarded: buildStore > restore > rm': 'a file put back to none, for the writer: guardedWrite, and its check again right before',
  'guarded: buildStore > writeVia > writeAtomic': 'every notes and record write: guardedWrite, then the check right before the write and the rename',
  'guarded: buildStore > writeVia > writeFileAtomic': 'the seam writeVia goes through, inside the same guardedWrite',
  'open: buildStore > adopt > copyAside': "adoption's backup of the new key's file, in the folder's queue (serialized), for no handle",
  'open: buildStore > keep > keepPending': "the adoption intent's record, written in the folder's queue for no handle (recordIntent, adopt)",
  'open: buildStore > keep > writeAtomic': 'the same record, written whole',
  'open: buildStore > keep > writeFileAtomic': 'the same record, through the seam',
  'open: keepPending > rm': 'the intent record removed: only called by keep',
  'open: renameRetrying > rename': 'the rename of writeAtomic: only called by it',
  'open: writeAtomic > mkdir': 'writeAtomic itself: its callers are listed above',
  'open: writeAtomic > renameRetrying': 'writeAtomic itself, after its check',
  'open: writeAtomic > rm': 'writeAtomic removing its own temp file',
  'open: writeAtomic > writeFile': 'writeAtomic itself, after its check'
}

/** Every way worldStore.ts writes a file. Only save writes a design's snapshot, through its handle (tx.write, tx.check). */
const EXPECTED_STORE_WRITES: Record<string, string> = {
  'createWorldStore > loadNow > copyAside': "a load's backup of a newer world, no handle (never a design's notes)",
  'createWorldStore > loadNow > moveAside': 'a load moving a broken file aside',
  'createWorldStore > save > fsp.mkdir': 'the folder, made before the guarded write',
  'createWorldStore > save > write > writeAtomic': 'the snapshot: tx.write(write), tx.check right before the rename',
  'createWorldStore > saveStages > fsp.mkdir': 'the stage cache, rebuilt from the snapshot, not a world',
  'createWorldStore > saveStages > writeAtomic': 'the stage cache',
  'createWorldStore > set > fsp.mkdir': 'the label cache',
  'createWorldStore > set > writeAtomic': 'the label cache',
  'createWorldStore > writeAtomic > fsp.rm': 'writeAtomic removing its temp file',
  'createWorldStore > writeAtomic > fsp.writeFile': 'writeAtomic itself',
  'createWorldStore > writeAtomic > rename': 'writeAtomic itself, after ready() (tx.check)',
  'pruneLabelCache > fsp.rm': 'the label cache pruned'
}

/** Every read of stored claims in annotations.ts, and how what it decides is decided on the visible ones only. */
const EXPECTED_RAW_READERS: Record<string, string> = {
  'buildStore > add: all[itemId]': 'dedupe by visibleClaims(before, away), cap by capShown: the hidden ones are kept, never counted',
  'buildStore > addInto: all[id]': 'runtime check by visibleClaims, cap by capShown; a key is held once in the list, so one hidden is not stored twice',
  'buildStore > addMissing: stored.all': 'handed whole to addInto',
  'buildStore > adopt: own.stored.all': "the new key's own notes merged whole, then capped by capShown under the carried record",
  'buildStore > adopt: stored.all via shownClaims': 'an older key copies only what it shows',
  'buildStore > list: stored.all via shownClaims': 'a reader sees what shows',
  'buildStore > listStrict: stored.all': 'handed whole to addInto (migration)',
  'buildStore > listStrict: stored.all via shownClaims': 'a reader sees what shows',
  'buildStore > settlePending: back.all': 'a rollback puts the file back whole: no decision',
  'buildStore > settlePending: stored.all': 'the same',
  'buildStore > snapshot: back.all': 'a snapshot rolled back whole, then shown by shownClaims',
  'buildStore > snapshot: stored.all': 'the same',
  'copyInto: (out ?? all)[to]': 'room by visibleClaims under the record (less what this copy shows again); dedupe keeps a key once',
  'fileText: n.all': 'the file written whole'
}
