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
  // DSN R10 (D10-3): the raw file calls, and the ways into them: the four primitives and what is built on them.
  const RAW = ['writeFile', 'rename', 'rm', 'unlink', 'mkdir', 'copyFile', 'appendFile', 'open', 'truncate', 'symlink', 'link', 'cp', 'rmdir',
    'fsp.writeFile', 'fsp.rm', 'fsp.rename', 'fsp.mkdir', 'fsp.open', 'fsp.copyFile', 'fsp.unlink', 'fsp.appendFile', 'seam']
  const PRIMITIVES = ['checkedRename', 'checkedWriteFile', 'checkedRemove', 'checkedMkdir']
  const WAYS_IN = [...PRIMITIVES, 'writeAtomic', 'writeFileAtomic', 'keepPending', 'moveAside', 'copyAside', 'removeFile']

  it('Codex R7 HIGH annotations.ts:415/:430 (D10-3): annotations.ts makes no file call outside its four guarded primitives, each asking the check right before it (a rename before each attempt)', () => {
    const src = readFileSync('src/main/world/annotations.ts', 'utf8')
    // Only these come from the file system; the writing ones are used only by the primitives (and the real rename handed to
    // a backup, whose every call storeFiles.ts makes inside checked: the next test).
    expect(src).toContain("import { access, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'")
    expect(src).not.toMatch(/from 'node:fs'|require\(/)
    const raw = writesIn('src/main/world/annotations.ts', RAW, []).map((w) => w.at).sort()
    expect(raw).toEqual(['checkedMkdir > mkdir', 'checkedRemove > rm', 'checkedRename > seam', 'checkedWriteFile > writeFile'])
    const used: string[] = []
    walk(parse('src/main/world/annotations.ts'), (n) => {
      if (ts.isIdentifier(n) && ['rename', 'rm', 'writeFile', 'mkdir'].includes(n.text) && !ts.isImportSpecifier(n.parent) &&
        !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) &&
        !(ts.isParameter(n.parent) && n.parent.name === n) && !(ts.isPropertySignature(n.parent) && n.parent.name === n)) used.push(`${chainOf(n).join(' > ')}: ${n.text}`)
    })
    expect(used.sort()).toEqual([
      'buildStore > backupDeps > rename: rename',
      'checkedMkdir: mkdir', 'checkedRemove: rm', 'checkedRename: rename', 'checkedWriteFile: writeFile'
    ])
    // Each asks the check immediately before its call; the rename inside its loop, so before every attempt.
    expect(src).toMatch(/for \(let attempt = 1; ; attempt\+\+\) \{\s*try \{\s*check\(\)\s*return await seam\(from, to, rename\)/)
    expect(src).toMatch(/checkedWriteFile[^{]*\{\s*check\(\)\s*await writeFile\(file, data\)\s*\}/)
    expect(src).toMatch(/checkedRemove[^{]*\{\s*check\(\)\s*await rm\(file, \{ force: true \}\)\s*\}/)
    expect(src).toMatch(/checkedMkdir[^{]*\{\s*check\(\)\s*await mkdir\(folder, \{ recursive: true \}\)\s*\}/)
  })

  it('Codex R7 HIGH annotations.ts:415/:430 (D10-3): every file call a backup makes (storeFiles.ts) asks the writer\'s check right before it, a retried rename before each attempt', () => {
    const writes = writesIn('src/main/world/storeFiles.ts', RAW.concat('write'), ['checked'])
    expect(writes.map((w) => `${w.guarded ? 'checked' : 'open'}: ${w.at}`).sort()).toEqual([
      'checked: claimBackup > fsp.open',
      'checked: copyAside > write',
      'checked: moveAside > rename',
      'checked: pruneBackups > fsp.rm',
      // Its own claimed, empty backup name, taken back after the move or copy failed: no one's file.
      'open: copyAside > fsp.rm',
      'open: moveAside > fsp.rm'
    ])
    const src = readFileSync('src/main/world/storeFiles.ts', 'utf8')
    expect(src).toContain('retryLocked(() => checked(deps, () => rename(file, target))')
  })

  it('annotations.ts: inside the store every write is the callback of guardedWrite (the issuing handle\'s check, its root waiting for it); the rest are listed with why', () => {
    const writes = writesIn('src/main/world/annotations.ts', WAYS_IN, ['guardedWrite'])
    expect(writes.map((w) => `${w.guarded ? 'guarded' : 'open'}: ${w.at}`).sort()).toEqual(Object.keys(EXPECTED_ANNOTATION_WRITES).sort())
    // Inside the store all are guarded but adoption's (its intent record, keep, and its backup), made in the folder's queue for no handle.
    expect(writes.filter((w) => w.at.startsWith('buildStore > ') && !w.guarded && !/^buildStore > (keep|adopt) > /.test(w.at))).toEqual([])
    // A guarded write hands the primitives the writer's check; the open ones hand them none, as they hold the folder's queue.
    const src = readFileSync('src/main/world/annotations.ts', 'utf8')
    expect(src).toContain('writeAtomic(f, t, w.check, renameSeam)')
    expect(src).toContain('removeFile(file, () => checkedRemove(file, w.check))')
    expect(src).toContain('moveAside(file, backupDeps(w.check))')
    expect(src).toContain('copyAside(file, backupDeps(w.check))')
  })

  it('Codex R7 MED annotations.ts:1156 / worldStore.ts:386 (D10-7): a world save and load handed a handle enter through its chain helper, the whole save; the save asks tx.check right before the rename', () => {
    const src = readFileSync('src/main/world/worldStore.ts', 'utf8')
    expect(src).toContain('load: (projectKey, opts) => (opts?.tx?.run ? opts.tx.run(() => load(projectKey)) : load(projectKey)),')
    expect(src).toContain('save: (doc, opts) => (opts?.tx?.write ? opts.tx.write(() => saveNow(doc, opts)) : saveNow(doc, opts)),')
    expect(src).toMatch(/\(\) => \{\s*\/\/ DSN R9 \(D9-3a\)[^\n]*\n\s*tx\?\.check\?\.\(\)/)
    // saveNow is entered only by save, and nothing else in the store calls a handle's helpers (a call made inside the chain
    // that waited on the chain would never run).
    const calls: string[] = []
    walk(parse('src/main/world/worldStore.ts'), (n) => {
      if (ts.isCallExpression(n) && /^(saveNow|(opts\.)?tx\.(run|write))$/.test(n.expression.getText().replace(/\?\./g, '.'))) calls.push(`${chainOf(n).join(' > ')}: ${n.expression.getText()}`)
    })
    expect(calls.sort()).toEqual([
      'createWorldStore > load: opts.tx.run',
      'createWorldStore > save: opts.tx.write',
      'createWorldStore > save: saveNow',
      'createWorldStore > save: saveNow'
    ])
    const writes = writesIn('src/main/world/worldStore.ts', FS, [])
    expect([...new Set(writes.map((w) => w.at))].sort()).toEqual(Object.keys(EXPECTED_STORE_WRITES).sort())
  })

  it('Codex R7 MED annotations.ts:1156 (D10-7): a handle\'s every helper enters through its chain (onChain), and handles are made in one place', () => {
    const src = readFileSync('src/main/world/annotations.ts', 'utf8')
    expect(src).toContain('write: (fs) => onChain(scope, () => guardedWrite(writer, fs)),')
    expect(src).toContain('run: (fn) => onChain(scope, fn)')
    const handles: string[] = []
    walk(parse('src/main/world/annotations.ts'), (n) => {
      if (ts.isVariableDeclaration(n) && n.type?.getText() === 'StoreTx') handles.push(`${chainOf(n.name).join(' > ')} > ${n.name.getText()}`)
    })
    expect(handles).toEqual(['buildStore > within > handle'])
  })

  it('Opus R10 L2 designer.ts:324/:338 (D10-7): every call the designer hands a handle is a store\'s (deps.store, deps.annotations) or its own helper passing it on', () => {
    const handed: string[] = []
    walk(parse('src/main/world/designer.ts'), (n) => {
      if (!ts.isCallExpression(n)) return
      const takesTx = n.arguments.some((a) => (ts.isIdentifier(a) && a.text === 'tx') ||
        (ts.isObjectLiteralExpression(a) && a.properties.some((p) => p.name?.getText() === 'tx')))
      if (takesTx) handed.push(n.expression.getText())
    })
    expect([...new Set(handed)].sort()).toEqual([
      'deps.annotations.add', 'deps.annotations.listStrict', 'deps.store.load', 'deps.store.save',
      // The designer's own: open and save hand it to deps.store (above), mutate to open and save, and work is inTx's.
      'mutate', 'open', 'save', 'work'
    ])
  })

  it('the design wrapper (withAnnotations) saves only on the transaction\'s handle; a project world\'s save has no notes to guard', () => {
    const saves: string[] = []
    walk(parse('src/main/world/annotations.ts'), (n) => {
      if (ts.isCallExpression(n) && n.expression.getText() === 'store.save') saves.push(`${chainOf(n).join(' > ')}: ${n.arguments.map((a) => a.getText()).join(', ')}`)
    })
    expect(saves).toEqual([
      // DSN R10 (D10-2): a project world saved with its compiled claims only, on the caller's handle as given.
      'withAnnotations > saveProject: out, opts',
      'withAnnotations > save: out, { ...opts, tx }'
    ])
    const src = readFileSync('src/main/world/annotations.ts', 'utf8')
    expect(src).toContain('if (!isDesign(doc.projectKey)) return saveProject(doc, opts)')
    expect(src).toContain('const keep = <T extends { claims: Claim[] }>(item: T): T => ({ ...item, claims: item.claims.filter(isCompiledClaim) })')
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
  'guarded: buildStore > backUp > copyAside': "a read's backup, for the writer: backupDeps(w.check), asked before each of its file calls",
  'guarded: buildStore > backUp > moveAside': 'the same, moved aside',
  'guarded: buildStore > restore > checkedRemove': 'a file put back to none, for the writer: guardedWrite, and its check right before the removal',
  'guarded: buildStore > restore > removeFile': 'the seam that removal goes through, inside the same guardedWrite',
  'guarded: buildStore > writeVia > writeAtomic': "every notes and record write: guardedWrite, then the writer's check before each file call",
  'guarded: buildStore > writeVia > writeFileAtomic': 'the seam writeVia goes through, inside the same guardedWrite',
  'open: buildStore > adopt > copyAside': "adoption's backup of the new key's file, in the folder's queue (serialized), for no handle",
  'open: buildStore > keep > checkedRemove': 'the intent record removed, in the folder\'s queue for no handle',
  'open: buildStore > keep > keepPending': "the adoption intent's record, written in the folder's queue for no handle (recordIntent, adopt)",
  'open: buildStore > keep > removeFile': 'the seam that removal goes through',
  'open: buildStore > keep > writeAtomic': 'the same record, written whole',
  'open: buildStore > keep > writeFileAtomic': 'the same record, through the seam',
  'open: writeAtomic > checkedMkdir': 'writeAtomic itself: its callers are listed above, with the check they hand it',
  'open: writeAtomic > checkedRemove': 'writeAtomic removing its own temp file (no one\'s write, so no check)',
  'open: writeAtomic > checkedRename': 'writeAtomic itself, the check before each attempt',
  'open: writeAtomic > checkedWriteFile': 'writeAtomic itself, the check right before'
}

/** Every way worldStore.ts writes a file. Only save writes a design's snapshot, through its handle (tx.write, tx.check). */
const EXPECTED_STORE_WRITES: Record<string, string> = {
  'createWorldStore > loadNow > copyAside': "a load's backup of a newer world, no handle (never a design's notes)",
  'createWorldStore > loadNow > moveAside': 'a load moving a broken file aside',
  'createWorldStore > saveNow > fsp.mkdir': 'the folder: a save handed a handle runs whole in tx.write, on its chain (D10-7)',
  'createWorldStore > saveNow > write > writeAtomic': 'the snapshot: inside tx.write when handed a handle, tx.check right before the rename',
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
