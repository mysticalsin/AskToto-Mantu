/**
 * Startup-chunk guard for the overlay renderer.
 * Heavy media and wasm may load on first use. They must not be static imports of the
 * overlay entry, and the built renderer JavaScript must stay within the Gauge budget.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const RENDERER_ROOT = resolve(HERE, '../src/renderer')
export const ENTRY = join(RENDERER_ROOT, 'src/main.tsx')
export const RENDERER_JS_BUDGET_BYTES = 5_207_419
const HEAVY_EXT = /\.(?:mp4|wasm|ogg)(?:\?.*)?$/
const ALIASES = [
  ['@shared/', resolve(HERE, '../src/shared') + '/'],
  ['@/', join(RENDERER_ROOT, 'src') + '/']
]

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

/** Static import/export specifiers. Dynamic import() calls are removed first. */
export function staticSpecifiers(source) {
  const stripped = stripComments(source).replace(/import\s*\(\s*['"][^'"]+['"]\s*\)/g, '""')
  const specs = []
  const patterns = [
    /(?:^|\n)\s*import\s+(?:type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/g,
    /(?:^|\n)\s*export\s+(?:type\s+)?[^'";]*?\sfrom\s+['"]([^'"]+)['"]/g
  ]
  for (const pattern of patterns) {
    let match
    while ((match = pattern.exec(stripped))) specs.push(match[1])
  }
  return specs
}

/** Heavy asset bindings that put bytes on the module that evaluates them. */
export function heavyBindings(source) {
  const stripped = stripComments(source).replace(/import\s*\(\s*['"][^'"]+['"]\s*\)/g, '""')
  const hits = []
  for (const spec of staticSpecifiers(source)) {
    if (HEAVY_EXT.test(spec)) hits.push(`static import ${spec}`)
  }
  const urlRe = /new\s+URL\s*\(([\s\S]{0,320}?)\)/g
  let match
  while ((match = urlRe.exec(stripped))) {
    const arg = match[1]
    if (/\.(?:mp4|wasm|ogg)/.test(arg)) {
      hits.push('new URL of heavy media')
      continue
    }
    for (const name of arg.match(/[A-Z][A-Z0-9_]+/g) ?? []) {
      if (new RegExp(`${name}\\s*=\\s*['"\`][^'"\`]*\\.(?:mp4|wasm|ogg)['"\`]`).test(stripped)) {
        hits.push(`new URL via ${name}`)
      }
    }
  }
  return hits
}

function resolveSpecifier(fromFile, spec) {
  if (spec.startsWith('.')) return resolve(dirname(fromFile), spec)
  for (const [prefix, root] of ALIASES) {
    if (spec.startsWith(prefix)) return join(root, spec.slice(prefix.length))
  }
  return null
}

function withExtension(path) {
  if (existsSync(path) && statSync(path).isFile()) return path
  for (const ext of ['.ts', '.tsx', '.js', '.mjs', '.css']) {
    if (existsSync(path + ext)) return path + ext
  }
  for (const ext of ['.ts', '.tsx']) {
    const index = join(path, 'index' + ext)
    if (existsSync(index)) return index
  }
  return null
}

/** Files statically reachable from the overlay entry, and any heavy binding in them. */
export function startupHeavyAssets(entry = ENTRY) {
  const seen = new Set()
  const hits = []
  const visit = (file) => {
    const abs = resolve(file)
    if (seen.has(abs)) return
    seen.add(abs)
    const source = readFileSync(abs, 'utf8')
    for (const hit of heavyBindings(source)) hits.push(`${abs}: ${hit}`)
    for (const spec of staticSpecifiers(source)) {
      const resolved = resolveSpecifier(abs, spec)
      if (!resolved) continue
      const next = withExtension(resolved)
      if (next && /\.(?:tsx?|jsx?|mjs|css)$/.test(next)) visit(next)
    }
  }
  visit(entry)
  return { files: seen.size, hits }
}

export function builtRendererStartup(outDir) {
  const htmlPath = join(outDir, 'index.html')
  if (!existsSync(htmlPath)) return null
  const html = readFileSync(htmlPath, 'utf8')
  const refs = new Set()
  const entry = html.match(/<script type="module"[^>]*src="(\.\/assets\/[^"]+\.js)"/)
  if (entry) refs.add(entry[1])
  for (const match of html.matchAll(/<link rel="modulepreload"[^>]*href="(\.\/assets\/[^"]+\.js)"/g)) refs.add(match[1])
  const media = []
  const collectMedia = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) collectMedia(path)
      else if (/\.(?:mp4|ogg|wasm)$/.test(name)) media.push(name)
    }
  }
  collectMedia(outDir)
  const heavy = []
  for (const ref of refs) {
    const text = readFileSync(join(outDir, ref), 'utf8')
    const found = media.filter((name) => text.includes(name))
    if (found.length) heavy.push(`${ref} embeds ${found.join(', ')}`)
  }
  let jsBytes = 0
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (name.endsWith('.js')) jsBytes += statSync(path).size
    }
  }
  walk(outDir)
  return {
    startup: [...refs],
    heavy,
    jsBytes,
    budget: RENDERER_JS_BUDGET_BYTES,
    overBudget: jsBytes > RENDERER_JS_BUDGET_BYTES
  }
}
