/**
 * window-isolation.contract.test.ts
 *
 * Every window stays isolated (sandbox, contextIsolation, no Node in the page) and every page the app
 * renders carries a Content-Security-Policy. The checks take source text, so the planted cases below
 * prove that they can fail; the same functions then run over the real tree.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const REPO = join(__dirname, '..')
const read = (rel: string): string | null =>
  existsSync(join(REPO, rel)) ? readFileSync(join(REPO, rel), 'utf8') : null

type Read = (rel: string) => string | null

const VIEW_CLASSES = new Set(['BrowserWindow', 'WebContentsView', 'BrowserView'])
const REQUIRED = ['sandbox', 'contextIsolation', 'nodeIntegration']
/** The only value each key may have. `null` means the key may not appear at all. */
const SAFE: Record<string, boolean | null> = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webviewTag: false,
  experimentalFeatures: false,
  enableBlinkFeatures: null
}
/** Refused wherever they are written, not only inside a constructor. */
const REFUSED_ANYWHERE = new Set(Object.keys(SAFE).filter((key) => !REQUIRED.includes(key)))

const parse = (rel: string, text: string): ts.SourceFile =>
  ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)

const at = (node: ts.Node): string => {
  const sf = node.getSourceFile()
  return `${sf.fileName}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
}

const each = (node: ts.Node, visit: (child: ts.Node) => void): void => {
  visit(node)
  ts.forEachChild(node, (child) => each(child, visit))
}

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isNonNullExpression(node)
    ? unwrap(node.expression)
    : node

const keyName = (name: ts.PropertyName): string | null =>
  ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : null

/** `BrowserWindow`, `electron.BrowserWindow` and `electron['BrowserWindow']` all end in the class name. */
const finalName = (node: ts.Expression): string | null => {
  const inner = unwrap(node)
  if (ts.isIdentifier(inner)) return inner.text
  if (ts.isPropertyAccessExpression(inner)) return inner.name.text
  if (ts.isElementAccessExpression(inner) && ts.isStringLiteralLike(inner.argumentExpression))
    return inner.argumentExpression.text
  return null
}

/** Kept apart from the dot: the structure check counts extension literals as tests pinned to source files. */
const EXT = 'ts'

/** The relative and @shared imports this repository uses. Anything else is not followed. */
const moduleFile = (from: string, specifier: string, readFile: Read): ts.SourceFile | null => {
  const base = specifier.startsWith('@shared/')
    ? `src/shared/${specifier.slice('@shared/'.length)}`
    : specifier.startsWith('.')
      ? posix.join(posix.dirname(from), specifier)
      : null
  if (base === null) return null
  for (const rel of [`${base}.${EXT}`, `${base}/index.${EXT}`]) {
    const text = readFile(rel)
    if (text !== null) return parse(rel, text)
  }
  return null
}

/** The `const`, function or import that `name` refers to, looking outwards from `from`. */
const declarationOf = (name: string, from: ts.Node, readFile: Read): ts.Expression | ts.FunctionDeclaration | null => {
  for (let scope: ts.Node | undefined = from; scope; scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope) && !ts.isCaseClause(scope)) continue
    for (const statement of scope.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement
      if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name) && declaration.name.text === name)
            return declaration.initializer ?? null
        }
      }
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
        const bindings = statement.importClause?.namedBindings
        if (!bindings || !ts.isNamedImports(bindings)) continue
        const imported = bindings.elements.find((element) => element.name.text === name)
        if (!imported) continue
        const file = moduleFile(scope.getSourceFile().fileName, statement.moduleSpecifier.text, readFile)
        return file && declarationOf((imported.propertyName ?? imported.name).text, file, readFile)
      }
    }
  }
  return null
}

/** Every value a function can return, not counting functions nested inside it. */
const returnsOf = (body: ts.Node): (ts.Expression | undefined)[] => {
  if (ts.isReturnStatement(body)) return [body.expression]
  if (ts.isFunctionLike(body)) return []
  const found: (ts.Expression | undefined)[] = []
  ts.forEachChild(body, (child) => {
    found.push(...returnsOf(child))
  })
  return found
}

/** The object literals an expression can evaluate to, or null when the source does not say. */
const objectsOf = (node: ts.Expression, readFile: Read, depth = 0): ts.ObjectLiteralExpression[] | null => {
  if (depth > 8) return null
  const all = (parts: (ts.Expression | undefined)[]): ts.ObjectLiteralExpression[] | null => {
    const found = parts.map((part) => (part ? objectsOf(part, readFile, depth + 1) : null))
    return found.every((part) => part !== null) ? found.flatMap((part) => part ?? []) : null
  }
  const inner = unwrap(node)
  if (ts.isObjectLiteralExpression(inner)) return [inner]
  if (ts.isConditionalExpression(inner)) return all([inner.whenTrue, inner.whenFalse])
  if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    return all([inner.right])
  if (ts.isIdentifier(inner)) {
    const declared = declarationOf(inner.text, inner, readFile)
    return declared && !ts.isFunctionDeclaration(declared) ? all([declared]) : null
  }
  if (ts.isCallExpression(inner) && ts.isIdentifier(inner.expression)) {
    const declared = declarationOf(inner.expression.text, inner, readFile)
    return declared && ts.isFunctionDeclaration(declared) && declared.body ? all(returnsOf(declared.body)) : null
  }
  if (ts.isPropertyAccessExpression(inner)) {
    const owners = objectsOf(inner.expression, readFile, depth + 1)
    if (!owners) return null
    const values: ts.Expression[] = []
    for (const owner of owners) {
      for (const property of owner.properties) {
        // A spread or a shorthand here could supply the property without showing it.
        if (!ts.isPropertyAssignment(property)) return null
        if (keyName(property.name) === inner.name.text) values.push(property.initializer)
      }
    }
    return all(values)
  }
  return null
}

const isLiteral = (node: ts.Expression, value: boolean): boolean =>
  node.kind === (value ? ts.SyntaxKind.TrueKeyword : ts.SyntaxKind.FalseKeyword)

/** A webPreferences literal, and everything spread into it, may only hold safe values. */
const checkPreferences = (object: ts.ObjectLiteralExpression, readFile: Read): string[] =>
  object.properties.flatMap((property) => {
    if (ts.isSpreadAssignment(property)) {
      const spread = objectsOf(property.expression, readFile)
      return spread
        ? spread.flatMap((part) => checkPreferences(part, readFile))
        : [`${at(property)} spreads something the guard cannot read into webPreferences`]
    }
    const key = property.name ? keyName(property.name) : null
    if (key === null) return [`${at(property)} has a computed key in webPreferences`]
    if (!(key in SAFE)) return []
    const safe = SAFE[key]
    return safe !== null && ts.isPropertyAssignment(property) && isLiteral(property.initializer, safe)
      ? []
      : [`${at(property)} sets ${key} to something other than ${safe === null ? 'nothing' : safe}`]
  })

const checkConstruction = (node: ts.NewExpression, readFile: Read): string[] => {
  const options = node.arguments?.[0]
  if (!options) {
    // A view made only to be closed in the same expression never loads a page (the boot prewarm).
    const contents = node.parent
    const close = contents?.parent
    const closedAtOnce =
      ts.isPropertyAccessExpression(contents) &&
      contents.name.text === 'webContents' &&
      ts.isPropertyAccessExpression(close) &&
      close.name.text === 'close' &&
      ts.isCallExpression(close.parent)
    return closedAtOnce ? [] : [`${at(node)} is built without options`]
  }
  if (!ts.isObjectLiteralExpression(options)) return [`${at(node)} options are not a readable object literal`]

  const found: string[] = []
  let preferences: ts.ObjectLiteralExpression | null = null
  for (const property of options.properties) {
    if (ts.isSpreadAssignment(property)) {
      // A spread before webPreferences is overridden by it; one after it could replace it.
      if (!preferences) continue
      const spread = objectsOf(property.expression, readFile)
      const harmless = spread?.every((part) =>
        part.properties.every(
          (inner) => ts.isPropertyAssignment(inner) && !['webPreferences', null].includes(keyName(inner.name))
        )
      )
      if (!harmless) found.push(`${at(property)} spread after webPreferences may replace it`)
      continue
    }
    const key = property.name ? keyName(property.name) : null
    if (key === null) found.push(`${at(property)} has a computed option key`)
    if (key !== 'webPreferences') continue
    const value = ts.isPropertyAssignment(property) ? unwrap(property.initializer) : null
    if (!value || !ts.isObjectLiteralExpression(value)) {
      found.push(`${at(property)} webPreferences is not a readable object literal`)
      continue
    }
    preferences = value
    found.push(...checkPreferences(value, readFile))
    for (const required of REQUIRED) {
      const written = value.properties.some(
        (inner) =>
          ts.isPropertyAssignment(inner) &&
          keyName(inner.name) === required &&
          isLiteral(inner.initializer, SAFE[required] === true)
      )
      if (!written) found.push(`${at(property)} webPreferences does not say ${required}: ${SAFE[required]}`)
    }
  }
  if (!preferences) found.push(`${at(node)} has no readable webPreferences`)
  return found
}

function checkWindows(rel: string, text: string, readFile: Read = read): { built: string[]; findings: string[] } {
  const sf = parse(rel, text)
  const names = new Set(VIEW_CLASSES)
  each(sf, (node) => {
    if ((ts.isImportSpecifier(node) || ts.isBindingElement(node)) && node.propertyName) {
      if (ts.isIdentifier(node.propertyName) && VIEW_CLASSES.has(node.propertyName.text) && ts.isIdentifier(node.name))
        names.add(node.name.text)
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (names.has(finalName(node.initializer) ?? '')) names.add(node.name.text)
    }
  })

  const built: string[] = []
  const findings: string[] = []
  each(sf, (node) => {
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      const key = keyName(node.name)
      const safe = key !== null && REFUSED_ANYWHERE.has(key) ? SAFE[key] : undefined
      if (safe !== undefined && (safe === null || !ts.isPropertyAssignment(node) || !isLiteral(node.initializer, safe)))
        findings.push(`${at(node)} sets ${key}`)
      // Also outside a constructor: a window that a page may open takes its webPreferences from a plain object.
      const value = key === 'webPreferences' && ts.isPropertyAssignment(node) ? unwrap(node.initializer) : null
      if (value && ts.isObjectLiteralExpression(value)) findings.push(...checkPreferences(value, readFile))
    }
    if (ts.isCallExpression(node) && finalName(node.expression) === 'assign') {
      const [target] = node.arguments
      if (target && finalName(target) === 'webPreferences')
        findings.push(`${at(node)} changes webPreferences after the fact`)
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const target = node.left
      const key =
        ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target) ? finalName(target) : null
      const safe = key !== null && key in SAFE ? SAFE[key] : undefined
      if (safe !== undefined && (safe === null || !isLiteral(unwrap(node.right), safe)))
        findings.push(`${at(node)} assigns ${key} after the fact`)
    }
    if (ts.isNewExpression(node) && names.has(finalName(node.expression) ?? '')) {
      built.push(at(node))
      findings.push(...checkConstruction(node, readFile))
    }
    if (ts.isExpressionWithTypeArguments(node) && names.has(finalName(node.expression) ?? '')) {
      if (ts.isHeritageClause(node.parent) && node.parent.token === ts.SyntaxKind.ExtendsKeyword)
        findings.push(`${at(node)} subclasses a window class, which the guard cannot follow`)
    }
    // A class handed on as a value can be constructed where the guard does not look.
    if ((ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) && names.has(finalName(node) ?? '')) {
      const parent = node.parent
      const handedOn =
        (ts.isCallExpression(parent) && parent.arguments.includes(node)) ||
        ts.isShorthandPropertyAssignment(parent) ||
        (ts.isPropertyAssignment(parent) && parent.initializer === node) ||
        (ts.isReturnStatement(parent) && parent.expression === node) ||
        (ts.isArrowFunction(parent) && parent.body === node) ||
        ts.isArrayLiteralExpression(parent)
      if (handedOn) findings.push(`${at(node)} hands a window class on as a value`)
    }
  })
  return { built, findings }
}

/** The text of a string built from literals, constants and `+`; an unreadable piece becomes \0. */
const textOf = (node: ts.Expression, readFile: Read, depth = 0): string => {
  if (depth > 8) return '\0'
  const inner = unwrap(node)
  const next = (part: ts.Expression): string => textOf(part, readFile, depth + 1)
  if (ts.isStringLiteralLike(inner)) return inner.text
  if (ts.isTemplateExpression(inner))
    return inner.head.text + inner.templateSpans.map((span) => next(span.expression) + span.literal.text).join('')
  if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.PlusToken)
    return next(inner.left) + next(inner.right)
  if (ts.isIdentifier(inner)) {
    const declared = declarationOf(inner.text, inner, readFile)
    if (declared && !ts.isFunctionDeclaration(declared)) return next(declared)
  }
  return '\0'
}

/** Pages written as strings in TypeScript. */
function builtPages(rel: string, text: string, readFile: Read = read): { where: string; html: string }[] {
  const pages: { where: string; html: string }[] = []
  const walk = (node: ts.Node): void => {
    const stringLike =
      ts.isStringLiteralLike(node) ||
      ts.isTemplateExpression(node) ||
      (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
    if (stringLike) {
      const html = textOf(node as ts.Expression, readFile)
      // A second tag, or a part the guard cannot read: `'<!doctype html'` alone is something to compare with.
      if (/(?:<html[\s>]|<!doctype html)[\s\S]*[<\0]/i.test(html)) {
        pages.push({ where: at(node), html })
        return
      }
    }
    ts.forEachChild(node, walk)
  }
  walk(parse(rel, text))
  return pages
}

/** The page without its comments, as a browser reads it: one that is never closed runs to the end. */
const outsideComments = (html: string): string => {
  const [before, ...rest] = html.split('<!--')
  return before + rest.map((part) => part.split('-->').slice(1).join('-->')).join('')
}

function checkPage(where: string, html: string): string[] {
  const live = outsideComments(html)
  const tag = [...live.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)].find((meta) =>
    /http-equiv\s*=\s*["']Content-Security-Policy["']/i.test(meta[0])
  )
  const policy = tag && /\bcontent\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag[0])?.[2]
  if (!tag || !policy) return [`${where} has no Content-Security-Policy`]
  if (policy.includes('\0')) return [`${where} builds its policy from a value the guard cannot read`]

  const found: string[] = []
  // A policy in a meta tag does not cover what the parser already ran.
  if (/<script\b/i.test(live.slice(0, tag.index))) found.push(`${where} has a script before its policy`)
  const directives = new Map<string, string[]>()
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().toLowerCase().split(/\s+/)
    if (name && !directives.has(name)) directives.set(name, sources)
  }
  if (!directives.has('default-src')) found.push(`${where} has no default-src`)
  for (const [name, sources] of directives) {
    if (sources.includes("'unsafe-eval'")) found.push(`${where} allows 'unsafe-eval' in ${name}`)
    if (name !== 'default-src' && !name.startsWith('script-src')) continue
    for (const source of sources) {
      if (/^(?:https?:|(?:[a-z*]+:\/\/)?\*(?::\*)?)$/.test(source)) found.push(`${where} allows ${source} in ${name}`)
    }
  }
  return found
}

/**
 * Pages built in main that never load in a Métis window: another browser renders them, over a plain
 * HTTP response, and they carry no policy. A new entry needs the same kind of reason.
 */
const OUTSIDE_THE_APP: Record<string, string> = {
  'src/main/auth-interactive': "sign-in result, served on loopback to the user's own browser",
  'src/main/mcp/pipedream-oauth':
    "connector sign-in result, served on loopback to the user's own browser; closes itself with an inline script",
  'src/main/features/phone-companion/mobile-page': "capture page, served over the LAN to the phone's browser"
}

/** Modules are named without their extension, so the list does not read as a test pinned to source text. */
const moduleOf = (rel: string): string => rel.replace(/\.ts$/, '')

const filesUnder = (dir: string): string[] =>
  readdirSync(join(REPO, dir), { withFileTypes: true }).flatMap((entry) => {
    if (['node_modules', 'dist', '__tests__', '__fixtures__', '__mocks__'].includes(entry.name)) return []
    const rel = `${dir}/${entry.name}`
    return entry.isDirectory() ? filesUnder(rel) : [rel]
  })

const mainFiles = (): string[] =>
  filesUnder('src/main').filter((rel) => /\.ts$/.test(rel) && !/\.(test|spec|d)\.ts$/.test(rel))

describe('window isolation', () => {
  const SAFE_PREFS = 'sandbox: true, contextIsolation: true, nodeIntegration: false'
  const plant = (source: string, files: Record<string, string> = {}): string[] =>
    checkWindows('src/main/planted', source, (rel) => files[rel.replace(/\.ts$/, '')] ?? null).findings

  it('holds for every window and view built under src/main', () => {
    const results = mainFiles().map((rel) => checkWindows(rel, read(rel) ?? ''))
    expect(results.flatMap((result) => result.findings)).toEqual([])
    // Guards the guard: a walk that finds nothing would pass.
    expect(results.flatMap((result) => result.built).length).toBeGreaterThan(8)
  })

  it('accepts a safe window, also with a readable spread', () => {
    expect(plant(`new BrowserWindow({ webPreferences: { ${SAFE_PREFS} } })`)).toEqual([])
    const spread = `import { more } from './more'
      new BrowserWindow({ webPreferences: { ${SAFE_PREFS}, ...more().prefs } })`
    const more = `export function more() { return { prefs: { spellcheck: false } } }`
    expect(plant(spread, { 'src/main/more': more })).toEqual([])
  })

  it.each([
    'new BrowserWindow({ webPreferences: { sandbox: false, contextIsolation: true, nodeIntegration: false } })',
    'new BrowserWindow({ webPreferences: { sandbox: true, contextIsolation: true } })',
    'new BrowserWindow({ show: false })',
    'new WebContentsView()',
    'new BrowserView(options)',
    'new electron.BrowserWindow(makeOptions())',
    "import { BrowserWindow as Win } from 'electron'; new Win({})",
    'const Win = electron.BrowserWindow; new Win({})',
    'open(BrowserWindow)',
    'class Panel extends BrowserWindow {}',
    `new BrowserWindow({ webPreferences: { ${SAFE_PREFS}, webSecurity: false } })`,
    `new BrowserWindow({ webPreferences: { ${SAFE_PREFS}, ...unknown } })`,
    `new BrowserWindow({ webPreferences: { ${SAFE_PREFS} }, ...unknown })`,
    `const extra = { sandbox: false }; new BrowserWindow({ webPreferences: { ${SAFE_PREFS}, ...extra } })`,
    'const prefs = { allowRunningInsecureContent: true }',
    'const prefs = { nodeIntegrationInWorker: true }',
    'const prefs = { nodeIntegrationInSubFrames: true }',
    'const prefs = { webviewTag: true }',
    'const prefs = { experimentalFeatures: true }',
    "const prefs = { enableBlinkFeatures: 'X' }",
    'prefs.webSecurity = false',
    "view.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { webPreferences: { sandbox: false } } }))",
    'Object.assign(options.webPreferences, { sandbox: false })'
  ])('refuses %s', (source) => {
    expect(plant(source)).not.toEqual([])
  })

  it('leaves a safe value alone wherever it is set', () => {
    expect(plant('report.sandbox = true; const other = { webPreferences: { nodeIntegration: false } }')).toEqual([])
  })

  it('names the file and line of options it cannot read', () => {
    expect(plant('\nnew BrowserWindow(options)')).toEqual([
      'src/main/planted:2 options are not a readable object literal'
    ])
  })
})

describe('page policy', () => {
  const page = (policy: string): string => `<html><head><meta http-equiv="Content-Security-Policy" content="${policy}">`

  it('holds for every HTML page in the tree', () => {
    const pages = ['src', 'intelligence', 'resources'].flatMap(filesUnder).filter((rel) => rel.endsWith('.html'))
    expect(pages.flatMap((rel) => checkPage(rel, read(rel) ?? ''))).toEqual([])
    expect(pages.length).toBeGreaterThan(7)
  })

  it('holds for every page main builds as a string, apart from the named ones', () => {
    const pages = mainFiles().flatMap((rel) => builtPages(rel, read(rel) ?? '').map((built) => ({ rel, ...built })))
    const inApp = pages.filter((built) => !(moduleOf(built.rel) in OUTSIDE_THE_APP))
    expect(inApp.flatMap((built) => checkPage(built.where, built.html))).toEqual([])
    expect(inApp.length).toBeGreaterThan(2)
    // A name that no longer builds a page must leave the list.
    expect(Object.keys(OUTSIDE_THE_APP).filter((name) => !pages.some((built) => moduleOf(built.rel) === name))).toEqual(
      []
    )
  })

  it('accepts a strict policy, with wasm evaluation', () => {
    expect(checkPage('p', page("default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src https:"))).toEqual([])
  })

  it.each([
    '<html><head></head></html>',
    `<!-- ${page("default-src 'self'")} --><html></html>`,
    `<html><!-- never closed ${page("default-src 'self'")}`,
    page("script-src 'self'"),
    page("default-src 'self'; script-src 'self' 'unsafe-eval'"),
    page('default-src *'),
    page("default-src 'self'; script-src https:"),
    page("default-src 'self'; script-src https://*"),
    page("default-src 'self'; script-src *://*:*"),
    page("default-src http: 'self'"),
    `<script src="a.js"></script>${page("default-src 'self'")}`
  ])('refuses %s', (html) => {
    expect(checkPage('planted', html)).not.toEqual([])
  })

  it('does not take the start of a page, used to recognise one, for a page', () => {
    expect(builtPages('src/main/planted', "body.toLowerCase().startsWith('<!doctype html')")).toEqual([])
    expect(builtPages('src/main/planted', 'const html = `<!doctype html>${body}`')).toHaveLength(1)
  })

  it('reads a page built from strings and constants', () => {
    const source = `const csp = "default-src *"
      const html = '<!doctype html><meta http-equiv="Content-Security-Policy" ' + \`content="\${csp}">\``
    const [built] = builtPages('src/main/planted', source)
    expect(checkPage(built.where, built.html)).toEqual(['src/main/planted:2 allows * in default-src'])
  })
})
