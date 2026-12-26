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
  ipc: boolean
  yielded: boolean
  ok: boolean
  sawWindow: boolean
  events: string[]
}

function bootState(): PathResult {
  return { speech: false, ipc: false, yielded: false, ok: true, sawWindow: false, events: [] }
}

/**
 * True when a reachable synchronous path registers speech-pack IPC before the first boot window.
 * Uncalled arrows, dead branches, and queueMicrotask/setTimeout callbacks are not that path.
 * A helper counts at its call, and an alias or property call counts as the function it names.
 */
export function readBootSpy(source: string): string[] {
  const file = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const body = bootBody(file)
  if (!body) return []
  return walkBlock(body, bootState(), scopeFor(body, file), file).events
}

export function speechPackRegistersBeforeFirstWindow(source: string): boolean {
  const file = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const body = bootBody(file)
  if (!body) return false
  const walked = walkBlock(body, bootState(), scopeFor(body, file), file)
  const windowAt = walked.events.indexOf('window')
  const ipcAt = walked.events.indexOf('registerIpc')
  const yieldAt = walked.events.indexOf('yield')
  return (
    walked.ok &&
    walked.sawWindow &&
    walked.speech &&
    ipcAt >= 0 &&
    yieldAt >= 0 &&
    ipcAt < windowAt &&
    yieldAt < windowAt
  )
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
  let current = state
  for (const stmt of block.statements) {
    const next = walkStmt(stmt, current, scope, file)
    if (!next.ok) return { ...next, sawWindow: current.sawWindow || next.sawWindow }
    current = next
  }
  return current
}

function walkStmt(stmt: ts.Statement, state: PathResult, scope: Scope, file: ts.SourceFile): PathResult {
  if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) return state
  if (ts.isVariableStatement(stmt)) {
    let current = state
    for (const decl of stmt.declarationList.declarations) {
      if (!decl.initializer || (ts.isIdentifier(decl.name) && scope.fns.has(decl.name.text))) continue
      const next = walkExpr(decl.initializer, current, scope, file)
      if (!next.ok) return next
      current = next
    }
    return current
  }
  if (ts.isIfStatement(stmt)) {
    if (alwaysFalse(stmt.expression))
      return stmt.elseStatement ? walkStmt(stmt.elseStatement, state, scope, file) : state
    const thenPath = walkStmt(stmt.thenStatement, state, scope, file)
    if (alwaysTrue(stmt.expression)) return thenPath
    const elsePath = stmt.elseStatement ? walkStmt(stmt.elseStatement, state, scope, file) : state
    return {
      speech: thenPath.speech && elsePath.speech,
      ipc: thenPath.ipc && elsePath.ipc,
      yielded: thenPath.yielded && elsePath.yielded,
      ok: thenPath.ok && elsePath.ok,
      sawWindow: thenPath.sawWindow || elsePath.sawWindow,
      events: [...thenPath.events, ...elsePath.events.filter((event) => !thenPath.events.includes(event))]
    }
  }
  if (ts.isTryStatement(stmt)) return walkBlock(stmt.tryBlock, state, scope, file)
  if (ts.isBlock(stmt)) return walkBlock(stmt, state, childScope(stmt, scope, file), file)
  if (ts.isExpressionStatement(stmt)) return walkExpr(stmt.expression, state, scope, file)
  if (ts.isReturnStatement(stmt) && stmt.expression) return walkExpr(stmt.expression, state, scope, file)
  return state
}

function mark(state: PathResult, event: string, extra: Partial<PathResult>): PathResult {
  return { ...state, ...extra, events: [...state.events, event] }
}

const REGISTRAR = 'startSpeechPackDesktopFromMain'

/** A call counts only when that function's body still reaches the desktop registrar. */
function countedSpeech(state: PathResult, scope: Scope, file: ts.SourceFile): PathResult {
  const body = scope.fns.get(SPEECH)
  if (body && !bootFunctionRegisters(body, file)) return state
  return mark(state, 'speech', { speech: true })
}

function bootFunctionRegisters(body: ts.ConciseBody, file: ts.SourceFile): boolean {
  return nodeRegisters(body, file)
}

function nodeRegisters(node: ts.Node, file: ts.SourceFile): boolean {
  if (ts.isCallExpression(node)) {
    const name = calleeText(node.expression, file)
    if (name === REGISTRAR) return true
    if (DEFERRED.has(name) || name.endsWith('.nextTick')) return false
    if (nodeRegisters(node.expression, file)) return true
    for (const arg of node.arguments) {
      const value = unwrap(arg)
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) continue
      if (nodeRegisters(arg, file)) return true
    }
    return false
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) return false
  if (ts.isIfStatement(node)) {
    if (nodeRegisters(node.expression, file)) return true
    if (alwaysFalse(node.expression)) return node.elseStatement ? nodeRegisters(node.elseStatement, file) : false
    if (alwaysTrue(node.expression)) return nodeRegisters(node.thenStatement, file)
    if (nodeRegisters(node.thenStatement, file)) return true
    return node.elseStatement ? nodeRegisters(node.elseStatement, file) : false
  }
  let found = false
  ts.forEachChild(node, (child) => {
    if (!found && nodeRegisters(child, file)) found = true
  })
  return found
}

function walkExpr(expr: ts.Expression, state: PathResult, scope: Scope, file: ts.SourceFile): PathResult {
  const node = unwrap(expr)
  if (ts.isAwaitExpression(node)) {
    const inner = node.expression ? unwrap(node.expression) : null
    if (inner && ts.isCallExpression(inner) && calleeText(inner.expression, file) === 'yieldBeforeBootWindow') {
      return mark(state, 'yield', { yielded: true })
    }
    return node.expression ? walkExpr(node.expression, state, scope, file) : state
  }
  if (ts.isVoidExpression(node) || ts.isYieldExpression(node)) {
    return node.expression ? walkExpr(node.expression, state, scope, file) : state
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return state
  if (!ts.isCallExpression(node)) return state
  const called = node.expression
  const name = calleeText(called, file)
  if (DEFERRED.has(name) || name.endsWith('.nextTick')) return state
  if (name === 'runStep') {
    const fn = node.arguments[1] ? unwrap(node.arguments[1]) : null
    if (fn && ts.isIdentifier(fn)) {
      if (fn.text === 'registerIpc') return mark(state, 'registerIpc', { ipc: true })
      if (fn.text === SPEECH || scope.aliases.get(fn.text) === SPEECH) return countedSpeech(state, scope, file)
      const body = scope.fns.get(fn.text)
      if (body) return walkBody(body, state, scope, file)
    }
    if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return walkBody(fn.body, state, scope, file)
    return state
  }
  if (name === 'registerIpc') return mark(state, 'registerIpc', { ipc: true })
  if (name === SPEECH || (ts.isIdentifier(called) && scope.aliases.get(called.text) === SPEECH)) {
    return countedSpeech(state, scope, file)
  }
  if (ts.isPropertyAccessExpression(called) && ts.isIdentifier(called.expression)) {
    const field = scope.props.get(called.expression.text)?.get(called.name.text)
    if (field === SPEECH) return countedSpeech(state, scope, file)
  }
  if (name === 'withBootFirstShowDeferred' || name === 'createWindow' || name === 'new BrowserWindow') {
    const ready = state.speech && state.ipc && state.yielded
    return mark(state, 'window', { ok: ready, sawWindow: true })
  }
  if (ts.isIdentifier(called)) {
    const body = scope.fns.get(called.text)
    if (body) return walkBody(body, state, scope, file)
  }
  if (ts.isArrowFunction(unwrap(called)) || ts.isFunctionExpression(unwrap(called))) {
    const fn = unwrap(called)
    if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) return walkBody(fn.body, state, scope, file)
  }
  let current = state
  for (const arg of node.arguments) {
    if (ts.isArrowFunction(unwrap(arg)) || ts.isFunctionExpression(unwrap(arg))) continue
    const next = walkExpr(arg, current, scope, file)
    if (!next.ok) return next
    current = next
  }
  return current
}

function walkBody(body: ts.ConciseBody, state: PathResult, scope: Scope, file: ts.SourceFile): PathResult {
  if (ts.isBlock(body)) return walkBlock(body, state, scope, file)
  return walkExpr(body, state, scope, file)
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
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
    return alwaysTrue(node.operand)
  return false
}

function alwaysTrue(expr: ts.Expression): boolean {
  const node = unwrap(expr)
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true
  if (ts.isNumericLiteral(node) && node.text === '1') return true
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
    return alwaysFalse(node.operand)
  return false
}
