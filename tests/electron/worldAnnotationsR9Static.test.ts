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

/** DSN R12 (D12-5): the branch `node` runs in: of the nearest conditional or if around it, or "always". */
function branchOf(node: ts.Node): string {
  for (let at: ts.Node = node; at.parent; at = at.parent) {
    const p = at.parent
    if (ts.isConditionalExpression(p) && at !== p.condition) return `when ${p.condition.getText()} ${at === p.whenTrue ? 'holds' : 'fails'}`
    if (ts.isIfStatement(p) && at !== p.expression) return `when ${p.expression.getText()} ${at === p.thenStatement ? 'holds' : 'fails'}`
  }
  return 'always'
}

/** DSN R12 (Codex R11 LOW): what a lookup's answer is used for, through any `!`, `||`, `&&` or parentheses around it: the
 *  condition of an if (and what its branch is), the test of a filter (and what it fills), or an argument of a call. */
function useOf(call: ts.Node): string {
  let at: ts.Node = call
  let negated = false
  const passes = (p: ts.Node): boolean =>
    (ts.isPrefixUnaryExpression(p) && p.operator === ts.SyntaxKind.ExclamationToken) || ts.isParenthesizedExpression(p) ||
    (ts.isBinaryExpression(p) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(p.operatorToken.kind))
  while (at.parent && passes(at.parent)) {
    if (ts.isPrefixUnaryExpression(at.parent)) negated = !negated
    at = at.parent
  }
  const p = at.parent
  const not = negated ? 'not ' : ''
  if (ts.isIfStatement(p) && p.expression === at) return `if ${not}found: ${ts.SyntaxKind[p.thenStatement.kind]}`
  if (ts.isArrowFunction(p) && p.body === at && ts.isCallExpression(p.parent) && p.parent.expression.getText().endsWith('.filter')) {
    const into = p.parent.parent
    return `kept when ${not}found: ${p.parent.expression.getText()} into ${ts.isVariableDeclaration(into) ? into.name.getText() : ts.SyntaxKind[into.kind]}`
  }
  if (ts.isCallExpression(p)) return `handed to ${p.expression.getText()}`
  return ts.SyntaxKind[p.kind]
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
      // DSN R12 (D12-2): it replaces only a snapshot whose notes moved (replaces, checked just before the rename).
      'withAnnotations > saveProject: out, { ...opts, replaces }',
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
    // DSN R12 (D12-5, Opus R12-1): read from the syntax tree, so an entry not found, or one whose body is empty, fails, and
    // what is asked is where each queues: in the folder's queue without a handle, on the handle's chain with one.
    const entries = new Map<string, ts.PropertyAssignment>()
    walk(parse('src/main/world/annotations.ts'), (n) => {
      if (ts.isVariableDeclaration(n) && n.name.getText() === 'store' && n.initializer && ts.isObjectLiteralExpression(n.initializer)) {
        for (const p of n.initializer.properties) if (ts.isPropertyAssignment(p)) entries.set(p.name.getText(), p)
      }
    })
    const queuing = (name: string): string[] => {
      // Each entry is an arrow whose body is the call: (key, ..., handle) => known(handle, ...).
      const entry = entries.get(name)?.initializer
      const call = entry !== undefined && ts.isArrowFunction(entry) ? entry.body : undefined
      expect(call !== undefined && ts.isCallExpression(call), `${name} is found, an arrow returning a call`).toBe(true)
      const known = call as ts.CallExpression
      // It runs inside known(handle, ...): a handle is told apart once the folder's name is known (DSN R11, N3).
      expect(`${known.expression.getText()}(${known.arguments[0]?.getText()}, ...) of ${known.arguments.length}`, name).toBe('known(handle, ...) of 2')
      const work = known.arguments[1]
      expect(ts.isArrowFunction(work) && ts.isBlock(work.body), `${name}'s work is a block`).toBe(true)
      const body = (work as ts.ArrowFunction).body as ts.Block
      expect(body.statements.length, `${name}'s body`).toBeGreaterThan(0)
      expect(body.statements[0].getText(), name).toBe('const owner = scopeIn(handle)')
      const calls: string[] = []
      walk(body, (n) => {
        if (!ts.isCallExpression(n) || !['onChain', 'queued'].includes(n.expression.getText())) return
        const args = n.arguments.map((a) => (ts.isIdentifier(a) ? a.text : ts.SyntaxKind[a.kind])).join(', ')
        calls.push(`${n.expression.getText()}(${args}) ${branchOf(n)}`)
      })
      return calls.sort()
    }
    expect(queuing('listStrict')).toEqual(['onChain(owner, read) when owner === undefined fails', 'queued(read) when owner === undefined holds'])
    // reading returns from the queue without a handle first, so its chain call comes after that return.
    expect(queuing('reading')).toEqual(['onChain(owner, ArrowFunction) always', 'queued(ArrowFunction) when owner === undefined holds'])
    const reading = entries.get('reading')?.getText() ?? ''
    expect(reading).toContain('if (owner === undefined) return queued(')
    expect(reading).toContain('return onChain(owner, () => within(owner.tx, work, owner, true))')
  })
})

describe('DSN R9 (D9-5), R10 (D10-8): only visible notes decide, and a raw claims list is reachable through one helper only', () => {
  it('Codex R7 LOW annotations.ts:781 (D10-8): a stored claims record (StoredClaims) is read by claimsAt alone, and never handed on as anything else, aliases included (type-checked)', () => {
    const file = 'src/main/world/annotations.ts'
    const program = ts.createProgram([file], {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true, skipLibCheck: true, noEmit: true, types: ['node']
    })
    const checker = program.getTypeChecker()
    const src = program.getSourceFile(file) as ts.SourceFile
    const isStored = (t: ts.Type | undefined): boolean =>
      t !== undefined && (t.aliasSymbol?.name === 'StoredClaims' || (t.isUnion() && t.types.some((u) => u.aliasSymbol?.name === 'StoredClaims')))
    // The type a place expects of what is put there: a parameter's, a declared variable's, a typed literal's property.
    const expected = (n: ts.Expression): ts.Type | undefined => {
      const p = n.parent
      if (ts.isShorthandPropertyAssignment(p)) {
        const literal = checker.getContextualType(p.parent as ts.ObjectLiteralExpression)
        const prop = literal?.getProperty(p.name.text)
        return prop === undefined ? undefined : checker.getTypeOfSymbolAtLocation(prop, p)
      }
      if (ts.isVariableDeclaration(p)) return checker.getTypeAtLocation(p.name)
      return checker.getContextualType(n)
    }
    const uses: string[] = []
    walk(src, (n) => {
      if (!ts.isExpression(n) || !isStored(checker.getTypeAtLocation(n))) return
      const p = n.parent
      // A name declared, or the name part of `stored.all` (the access itself is the use, checked as a whole).
      if (ts.isIdentifier(n) && (ts.isParameter(p) || ts.isVariableDeclaration(p) || ts.isBindingElement(p) || ts.isPropertyAccessExpression(p) || ts.isPropertySignature(p)) && (p as { name?: ts.Node }).name === n) return
      // A type's name, not a value.
      if (ts.isIdentifier(n) && (ts.isTypeReferenceNode(p) || ts.isTypeAliasDeclaration(p))) return
      // A value assigned to (the new record, made by a copy) or not used.
      if (ts.isExpressionStatement(p) || (ts.isBinaryExpression(p) && p.left === n && [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken].includes(p.operatorToken.kind))) return
      const at = `${chainOf(n).join(' > ')}: ${n.getText()}`
      if (ts.isElementAccessExpression(p) && p.expression === n) {
        // A write of an id's list (the new list, made by the helper) or its removal is not a read.
        const written = (ts.isBinaryExpression(p.parent) && p.parent.left === p && p.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) || ts.isDeleteExpression(p.parent)
        if (!written) uses.push(`read ${at}`)
        return
      }
      if (ts.isCallExpression(p) && p.arguments.includes(n)) {
        // Its ids (Object.keys), or the record copied whole into a new one, are not a list read.
        const callee = p.expression.getText()
        if (callee === 'Object.keys' || (callee === 'Object.assign' && p.arguments[0] !== n)) return
      }
      // Kept as a stored record: an alias, a parameter, a typed literal's property, a return, an operand of one.
      if (ts.isParenthesizedExpression(p)) return
      // Whether there is one (a test of the record, not of a list).
      if ((ts.isIfStatement(p) && p.expression === n) || (ts.isConditionalExpression(p) && p.condition === n)) return
      if ((ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) || (ts.isConditionalExpression(p) && p.condition !== n)) {
        if (isStored(checker.getTypeAtLocation(p))) return
      }
      if (isStored(expected(n))) return
      uses.push(`handed on ${at} (${ts.SyntaxKind[p.kind]})`)
    })
    expect(uses.sort()).toEqual(['read claimsAt: all'])
  }, 60_000)

  it('Codex R7 LOW annotations.ts:781 (D10-8): the helper keeps the list in its closure, every decision and dedupe goes through it (copyInto, addInto, add, adopt), and the view is the only caller of visibleClaims and capShown', () => {
    const src = readFileSync('src/main/world/annotations.ts', 'utf8')
    const body = (from: string, end = '\n}\n'): string => src.slice(src.indexOf(from), src.indexOf(end, src.indexOf(from)))
    expect(body('function claimsAt')).toContain('return idView(all[id] ?? [], hidden)')
    const calls: string[] = []
    walk(parse('src/main/world/annotations.ts'), (n) => {
      if (ts.isCallExpression(n) && ['visibleClaims', 'capShown', 'idView'].includes(n.expression.getText())) calls.push(`${chainOf(n).join(' > ')}: ${n.expression.getText()}`)
    })
    expect(calls.sort()).toEqual([
      'capShown: visibleClaims',
      'claimsAt: idView',
      'idView > capped: capShown',
      'idView > visible: visibleClaims',
      'idView > without: idView'
    ])
    // Dedupe asks the view whether a key is held, never a list of its own.
    expect(body('function copyInto')).toContain('.holds(')
    expect(body('  const addInto = ', '\n  }\n')).toContain('.holds(')
    // DSN R11 (N3): the store's add now runs inside known(opts.tx, ...), so the anchor names that form.
    expect(body('    add: (key, itemId, claim, opts = {}) => known(', '\n    }),\n')).toMatch(/claimsAt\(all, itemId, away\)/)
    expect(body('          const merged: StoredClaims', '\n          await commit')).toContain('.missingFrom(')
    expect(body('function copyInto')).not.toContain('have.map(')
    expect(body('  const addInto = ', '\n  }\n')).not.toContain('have.map(')
    expect(body('          const merged: StoredClaims', '\n          await commit')).not.toContain('JSON.stringify(c)')
    // DSN R12 (Codex R11 LOW): each lookup's answer decides, read from the syntax tree: every holds() is the test of a filter
    // or of the if that skips a claim, the one missingFrom() is what is appended, and the add's own dedupe is its if.
    const uses = (name: string): string[] => {
      const found: string[] = []
      walk(parse('src/main/world/annotations.ts'), (n) => {
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.getText().endsWith(name)) found.push(useOf(n))
      })
      return found.sort()
    }
    expect(uses('.holds')).toEqual(['if found: ContinueStatement', 'kept when not found: list.filter into ArrowFunction', 'kept when not found: list.filter into fresh'])
    expect(uses('.missingFrom')).toEqual(['handed to have.appended'])
    expect(uses('before.visible().some')).toEqual(['if found: Block'])
    expect(body('function copyInto')).toContain('const add = fresh.filter((c) => take.has(c))')
    expect(body('function copyInto')).toContain('out[to] = have.appended(add.map(')
  })

  it('capShown caps by what shows: built on visibleClaims, and shownClaims shows the view\'s visible claims', () => {
    const src = readFileSync('src/main/world/annotations.ts', 'utf8')
    const body = src.slice(src.indexOf('function capShown'), src.indexOf('\n}\n', src.indexOf('function capShown')))
    expect(body).toContain('visibleClaims(')
    const shown = src.slice(src.indexOf('function shownClaims'), src.indexOf('\n}\n', src.indexOf('function shownClaims')))
    expect(shown).toContain('claimsAt(all, id, new Set(moved[id] ?? [])).visible()')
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
