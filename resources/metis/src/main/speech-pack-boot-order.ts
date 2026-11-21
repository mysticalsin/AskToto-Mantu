import ts from 'typescript'

const SPEECH = 'startSpeechPackForBoot'
const DEFERRED = new Set(['queueMicrotask', 'setTimeout', 'setImmediate', 'setInterval', 'nextTick'])

interface Scope {
  fns: Map<string, ts.ConciseBody>
  aliases: Map<string, string>
  props: Map<string, Map<string, string>>
}

interface PathResult {
  speech: boolean
  ok: boolean
  sawWindow: boolean
}

/**
 * True when a reachable synchronous path registers speech-pack IPC before the first boot window.
 * Uncalled arrows, dead branches, and queueMicrotask/setTimeout callbacks are not that path.
 * A helper counts at its call, and an alias or property call counts as the function it names.
 */
export function speechPackRegistersBeforeFirstWindow(source: string): boolean {
  const file = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const body = bootBody(file)
  if (!body) return false
  const scope = scopeFor(body, file)
  const walked = walkBlock(body, { speech: false, ok: true, sawWindow: false }, scope, file)
  return walked.ok && walked.sawWindow && walked.speech
}

function bootBody(file: ts.SourceFile): ts.Block | null {
  let body: ts.Block | null = null
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'then' &&
      ts.isCallExpression(node.expression.expression) &&
      node.expression.expression.expression.getText(file).endsWith('whenReady') &&
      node.arguments[0] &&
      (ts.isArrowFunction(node.arguments[0]) || ts.isFunctionExpression(node.arguments[0])) &&
      ts.isBlock(node.arguments[0].body)
    ) {
      body = node.arguments[0].body
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return body
}

function childScope(block: ts.Block, parent: Scope, file: ts.SourceFile): Scope {
  const local = scopeFor(block, file)
  return {
    fns: new Map([...parent.fns, ...local.fns]),
    aliases: new Map([...parent.aliases, ...local.aliases]),
    props: new Map([...parent.props, ...local.props])
  }
}

function scopeFor(block: ts.Block, file: ts.SourceFile): Scope {
  const scope: Scope = { fns: new Map(), aliases: new Map(), props: new Map() }
  for (const stmt of block.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && stmt.body) scope.fns.set(stmt.name.text, stmt.body)
    if (!ts.isVariableStatement(stmt)) continue
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue
      remember(scope, decl.name.text, decl.initializer, file)
    }
  }
  return scope
}

function remember(scope: Scope, name: string, init: ts.Expression, file: ts.SourceFile): void {
  const expr = unwrap(init)
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
    scope.fns.set(name, expr.body)
    return
  }
  if (ts.isIdentifier(expr) && (expr.text === SPEECH || scope.aliases.get(expr.text) === SPEECH)) {
    scope.aliases.set(name, SPEECH)
    return
  }
  if (ts.isObjectLiteralExpression(expr)) {
    const fields = new Map<string, string>()
    for (const prop of expr.properties) {
      if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) continue
      const value = unwrap(prop.initializer)
      if (ts.isIdentifier(value) && (value.text === SPEECH || scope.aliases.get(value.text) === SPEECH)) {
        fields.set(prop.name.text, SPEECH)
      }
    }
    scope.props.set(name, fields)
  }
}

function unwrap(expr: ts.Expression): ts.Expression {
  let current = expr
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression
  }
  return current
}

function walkBlock(block: ts.Block, state: PathResult, scope: Scope, file: ts.SourceFile): PathResult {
  let speech = state.speech
  let sawWindow = state.sawWindow
  for (const stmt of block.statements) {
    const next = walkStmt(stmt, speech, scope, file)
    if (!next.ok) return { speech: next.speech, ok: false, sawWindow: sawWindow || next.sawWindow }
    speech = next.speech
    sawWindow = sawWindow || next.sawWindow
  }
  return { speech, ok: true, sawWindow }
}

function walkStmt(stmt: ts.Statement, speech: boolean, scope: Scope, file: ts.SourceFile): PathResult {
  if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
    return { speech, ok: true, sawWindow: false }
  }
  if (ts.isVariableStatement(stmt)) {
    let sawWindow = false
    for (const decl of stmt.declarationList.declarations) {
      if (!decl.initializer || (ts.isIdentifier(decl.name) && scope.fns.has(decl.name.text))) continue
      const next = walkExpr(decl.initializer, speech, scope, file)
      if (!next.ok) return next
      speech = next.speech
      sawWindow = sawWindow || next.sawWindow
    }
    return { speech, ok: true, sawWindow }
  }
  if (ts.isIfStatement(stmt)) {
    if (alwaysFalse(stmt.expression)) {
      return stmt.elseStatement ? walkStmt(stmt.elseStatement, speech, scope, file) : { speech, ok: true, sawWindow: false }
    }
    const thenPath = walkStmt(asBlock(stmt.thenStatement), alwaysTrue(stmt.expression) ? speech : speech, scope, file)
    if (alwaysTrue(stmt.expression)) return thenPath
    const elsePath = stmt.elseStatement
      ? walkStmt(stmt.elseStatement, speech, scope, file)
      : { speech, ok: true, sawWindow: false }
    return {
      speech: thenPath.speech && elsePath.speech,
      ok: thenPath.ok && elsePath.ok,
      sawWindow: thenPath.sawWindow || elsePath.sawWindow
    }
  }
  if (ts.isTryStatement(stmt)) return walkBlock(stmt.tryBlock, { speech, ok: true, sawWindow: false }, scope, file)
  if (ts.isBlock(stmt)) return walkBlock(stmt, { speech, ok: true, sawWindow: false }, childScope(stmt, scope, file), file)
  if (ts.isExpressionStatement(stmt)) return walkExpr(stmt.expression, speech, scope, file)
  if (ts.isReturnStatement(stmt) && stmt.expression) return walkExpr(stmt.expression, speech, scope, file)
  return { speech, ok: true, sawWindow: false }
}

function asBlock(stmt: ts.Statement): ts.Statement {
  return stmt
}

function walkExpr(expr: ts.Expression, speech: boolean, scope: Scope, file: ts.SourceFile): PathResult {
  const node = unwrap(expr)
  if (ts.isAwaitExpression(node) || ts.isVoidExpression(node) || ts.isYieldExpression(node)) {
    return node.expression ? walkExpr(node.expression, speech, scope, file) : { speech, ok: true, sawWindow: false }
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return { speech, ok: true, sawWindow: false }
  if (!ts.isCallExpression(node)) return { speech, ok: true, sawWindow: false }
  const called = node.expression
  const name = calleeText(called, file)
  if (DEFERRED.has(name) || name.endsWith('.nextTick')) return { speech, ok: true, sawWindow: false }
  if (name === SPEECH || (ts.isIdentifier(called) && scope.aliases.get(called.text) === SPEECH)) {
    return { speech: true, ok: true, sawWindow: false }
  }
  if (ts.isPropertyAccessExpression(called) && ts.isIdentifier(called.expression)) {
    const field = scope.props.get(called.expression.text)?.get(called.name.text)
    if (field === SPEECH) return { speech: true, ok: true, sawWindow: false }
  }
  if (name === 'withBootFirstShowDeferred' || name === 'createWindow' || name === 'new BrowserWindow') {
    if (!speech) return { speech, ok: false, sawWindow: true }
    return { speech, ok: true, sawWindow: true }
  }
  if (ts.isIdentifier(called)) {
    const body = scope.fns.get(called.text)
    if (body) return walkBody(body, speech, scope, file)
  }
  if (ts.isArrowFunction(unwrap(called)) || ts.isFunctionExpression(unwrap(called))) {
    const fn = unwrap(called)
    if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) return walkBody(fn.body, speech, scope, file)
  }
  let sawWindow = false
  for (const arg of node.arguments) {
    if (ts.isArrowFunction(unwrap(arg)) || ts.isFunctionExpression(unwrap(arg))) continue
    const next = walkExpr(arg, speech, scope, file)
    if (!next.ok) return next
    speech = next.speech
    sawWindow = sawWindow || next.sawWindow
  }
  return { speech, ok: true, sawWindow }
}

function walkBody(body: ts.ConciseBody, speech: boolean, scope: Scope, file: ts.SourceFile): PathResult {
  if (ts.isBlock(body)) return walkBlock(body, { speech, ok: true, sawWindow: false }, scope, file)
  return walkExpr(body, speech, scope, file)
}

function calleeText(expr: ts.Expression, file: ts.SourceFile): string {
  const node = unwrap(expr)
  if (ts.isIdentifier(node)) return node.text
  if (ts.isPropertyAccessExpression(node)) return node.name.text
  if (ts.isNewExpression(node)) return `new ${node.expression.getText(file)}`
  return node.getText(file)
}

function alwaysFalse(expr: ts.Expression): boolean {
  const node = unwrap(expr)
  if (node.kind === ts.SyntaxKind.FalseKeyword) return true
  if (ts.isNumericLiteral(node) && node.text === '0') return true
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return alwaysTrue(node.operand)
  return false
}

function alwaysTrue(expr: ts.Expression): boolean {
  const node = unwrap(expr)
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true
  if (ts.isNumericLiteral(node) && node.text === '1') return true
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return alwaysFalse(node.operand)
  return false
}


