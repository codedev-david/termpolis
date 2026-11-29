// FLAKES R4 (FR4-5): every call site that writes to a terminal, read from the sources with the TypeScript compiler API.
// A site is (file, enclosing function, call, tagged?): the enclosing function is the chain of functions around the
// site, outermost first, each named by its declaration, the variable or property it is assigned to, or, for a callback,
// the call it is handed to. The calls: window.termpolis.writeToTerminal (untagged) and typeToTerminal (tagged), reached
// by `.`, `?.`, bracket access or destructuring, and xterm's `paste`, tagged only inside the pane's `origin.during`.

import ts from 'typescript'

export type Call = 'writeToTerminal' | 'typeToTerminal' | 'paste'
export interface Site { file: string; fn: string; call: Call; tagged: boolean }

const WRITES = new Set(['writeToTerminal', 'typeToTerminal'])

/** The name a function-like node goes by: its own, its variable's or property's, or the call it is handed to. */
function labelOf(node: ts.Node): string | null {
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isFunctionExpression(node)) && node.name) return node.name.getText()
  if (ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) return node.name.getText()
  if (ts.isConstructorDeclaration(node)) return 'constructor'
  if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) return null
  let up: ts.Node = node.parent
  while (ts.isParenthesizedExpression(up) || ts.isAsExpression(up)) up = up.parent
  if (ts.isVariableDeclaration(up) || ts.isPropertyAssignment(up) || ts.isPropertyDeclaration(up)) return up.name.getText()
  if (ts.isBinaryExpression(up) && up.operatorToken.kind === ts.SyntaxKind.EqualsToken) return up.left.getText()
  if (ts.isCallExpression(up) || ts.isNewExpression(up)) {
    let callee: ts.Expression = up.expression
    while (ts.isParenthesizedExpression(callee)) callee = callee.expression
    if (callee === node) return '(iife)'
    const name = ts.isPropertyAccessExpression(callee) ? callee.name.getText() : callee.getText()
    // A hook's callback is the variable it makes (useCallback, useMemo), or the effect itself.
    let outer: ts.Node = up.parent
    while (ts.isParenthesizedExpression(outer) || ts.isAsExpression(outer)) outer = outer.parent
    if ((name === 'useCallback' || name === 'useMemo') && ts.isVariableDeclaration(outer)) return outer.name.getText()
    return `${name}()`
  }
  if (ts.isJsxExpression(up) && ts.isJsxAttribute(up.parent)) return up.parent.name.getText()
  return '(anonymous)'
}

function enclosing(node: ts.Node): string {
  const names: string[] = []
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    const l = labelOf(n)
    if (l !== null) names.unshift(l)
  }
  return names.join(' > ') || '(module)'
}

/** The pane's input origin, as TerminalPane names it: the effect's `origin`, or the ref other handlers read it from. */
const ORIGINS = new Set(['origin', 'inputOriginRef.current'])

/** Whether `node` runs inside a callback handed to the pane's origin's `during` (a person's input replayed). */
function insideDuring(node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && ts.isCallExpression(n.parent) && n.parent.arguments.includes(n as ts.Expression)) {
      const callee = n.parent.expression
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'during' && ORIGINS.has(callee.expression.getText())) return true
    }
  }
  return false
}

/** Every write site in one source file. */
export function writeSites(file: string, text: string): Site[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out: Site[] = []
  const add = (node: ts.Node, call: Call, tagged: boolean): void => { out.push({ file, fn: enclosing(node), call, tagged }) }
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && WRITES.has(node.name.text)) add(node, node.name.text as Call, node.name.text === 'typeToTerminal')
    else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && WRITES.has(node.argumentExpression.text)) {
      add(node, node.argumentExpression.text as Call, node.argumentExpression.text === 'typeToTerminal')
    } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const key = node.propertyName ?? node.name
      const k = ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text : null
      if (k !== null && WRITES.has(k)) add(node, k as Call, k === 'typeToTerminal')
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'paste') {
      add(node, 'paste', insideDuring(node))
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}
