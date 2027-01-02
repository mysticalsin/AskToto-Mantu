#!/usr/bin/env node
/**
 * Per-layer SHA-256 build cache for `electron-vite build` (main, preload, renderer).
 *
 * Minimizes build invalidation so:
 * - Editing a test file (*.test.* / *.spec.*) invalidates ZERO build layers.
 * - Editing a dev-only dependency (e.g. vitest, playwright, @types/*) invalidates ZERO layers.
 * - Editing src/main/** rebuilds ONLY `main` (skipping preload + React/Tailwind renderer).
 * - Editing src/renderer/** rebuilds ONLY `renderer` (skipping main's 7 entries + preload's 7 entries).
 * - Editing a main-only src/shared/** file rebuilds ONLY `main` (via transitive import reachability).
 * - Repeat builds with unchanged inputs exit 0 in < 50 ms.
 *
 * Stamps live under `build/.layer-cache/` (gitignored, outside `out/`).
 * Set `METIS_FORCE_BUILD=1` to bypass the cache unconditionally.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_STAMP_DIR = join(ROOT, 'build', '.layer-cache')

export const BUILD_LAYERS = ['main', 'preload', 'renderer']

const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i
const DOC_FILE_RE = /\.md$/i
const SOURCE_CODE_RE = /\.[cm]?[jt]sx?$/i

const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.d.ts', '.json']
const INDEX_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.d.ts']
const JS_TO_TS_EXTS = {
  '.js': ['.ts', '.tsx', '.d.ts'],
  '.jsx': ['.tsx', '.ts'],
  '.mjs': ['.mts', '.ts'],
  '.cjs': ['.cts', '.ts']
}

const MAIN_BUILD_TOOLS = ['electron', 'electron-vite', 'vite', 'esbuild']
const PRELOAD_DEPS = ['zod', 'electron-vite', 'vite', 'esbuild']
const RENDERER_RUNTIME_DEPS = ['zod', '@huggingface/transformers']

const RENDERER_EXCLUDED_EXACT = new Set([
  'vitest',
  'fast-check',
  'dependency-cruiser',
  'electron-builder',
  'wrangler',
  'miniflare',
  'jsdom',
  'happy-dom',
  'biome',
  '@biomejs/biome'
])

function isExcludedRendererDevDep(name) {
  if (RENDERER_EXCLUDED_EXACT.has(name)) return true
  if (name.startsWith('@vitest/')) return true
  if (name.startsWith('playwright') || name.startsWith('@playwright/')) return true
  if (name.startsWith('@types/')) return true
  if (name.startsWith('eslint') || name.startsWith('@eslint/')) return true
  if (name.startsWith('prettier') || name.startsWith('@prettier/')) return true
  return false
}

const LAYER_SPEC = {
  main: {
    dirs: ['src/main'],
    files: ['electron.vite.config.ts', 'tsconfig.node.json', 'scripts/lib/bytecode-snapshot-policy.mjs'],
    envKeys: [
      'METIS_QA_IDENTITY',
      'METIS_PACKAGE_PROFILE',
      'ASKTOTO_MAC_UNIVERSAL',
      'METIS_QA_STARTUP_SOURCEMAP',
      'METIS_SSO_CLIENT_ID',
      'METIS_SSO_TENANT_ID',
      'METIS_SSO_ALLOWED_DOMAIN'
    ],
    requiredOutputs: [
      'out/main/index.js',
      'out/main/parakeet-asr-host.js',
      'out/main/speaker-embedding-host.js',
      'out/main/parakeet-extract-host.js',
      'out/main/whisper-asr-host.js',
      'out/main/ocr-frame-host.js',
      'out/main/meeting-speech-worker.js',
      'out/main/libraries/openai.js',
      'out/main/libraries/anthropic.js'
    ]
  },
  preload: {
    dirs: ['src/preload'],
    files: ['electron.vite.config.ts', 'tsconfig.node.json'],
    envKeys: ['METIS_QA_IDENTITY'],
    requiredOutputs: [
      'out/preload/index.js',
      'out/preload/intelligence.js',
      'out/preload/import-decoder.js',
      'out/preload/permission-helper.js',
      'out/preload/confirm-window.js',
      'out/preload/dictation-hud.js',
      'out/preload/coach.js'
    ]
  },
  renderer: {
    dirs: ['src/renderer'],
    files: [
      'src/preload/index.d.ts',
      'electron.vite.config.ts',
      'tsconfig.web.json',
      'scripts/design/renderer-inputs.ts'
    ],
    envKeys: ['METIS_FEEDBACK_EMAIL', 'METIS_PACKAGE_PROFILE', 'METIS_DESIGN_CAPTURE'],
    requiredOutputs: ['out/renderer/index.html']
  }
}

function createRunCache() {
  return {
    fileDigestCache: new Map(),
    fileImportsCache: new Map(),
    statIsFileCache: new Map(),
    resolvedImportCache: new Map(),
    pkgMetaByRoot: new Map(),
    allSharedFilesByRoot: new Map()
  }
}

function isFileCached(filePath, cache) {
  let result = cache.statIsFileCache.get(filePath)
  if (result === undefined) {
    try {
      result = statSync(filePath).isFile()
    } catch {
      result = false
    }
    cache.statIsFileCache.set(filePath, result)
  }
  return result
}

function readAndMemoizeDigest(filePath, cache) {
  const buf = readFileSync(filePath)
  if (!cache.fileDigestCache.has(filePath)) {
    cache.fileDigestCache.set(filePath, createHash('sha256').update(buf).digest())
  }
  return buf
}

function fileDigestCached(filePath, cache) {
  let digest = cache.fileDigestCache.get(filePath)
  if (!digest) {
    digest = createHash('sha256').update(readFileSync(filePath)).digest()
    cache.fileDigestCache.set(filePath, digest)
  }
  return digest
}

function loadPackageMeta(rootDir, cache) {
  let meta = cache.pkgMetaByRoot.get(rootDir)
  if (meta !== undefined) return meta

  const pkgPath = join(rootDir, 'package.json')
  let pkg = null
  let pkgRaw = null
  if (isFileCached(pkgPath, cache)) {
    const buf = readFileSync(pkgPath)
    try {
      pkg = JSON.parse(buf.toString('utf8'))
    } catch {
      pkgRaw = buf
    }
  }

  const lockPath = join(rootDir, 'package-lock.json')
  let lockPackages = null
  let lockRaw = null
  if (isFileCached(lockPath, cache)) {
    const buf = readFileSync(lockPath)
    try {
      const parsed = JSON.parse(buf.toString('utf8'))
      if (parsed && typeof parsed === 'object' && parsed.packages && typeof parsed.packages === 'object') {
        lockPackages = parsed.packages
      } else {
        lockRaw = buf
      }
    } catch {
      lockRaw = buf
    }
  }

  meta = { pkg, pkgRaw, lockPackages, lockRaw }
  cache.pkgMetaByRoot.set(rootDir, meta)
  return meta
}

function collectResolvedLockVersions(seedNames, lockPackages) {
  if (!lockPackages) return {}
  const resolved = {}
  const visited = new Set()
  const queue = []

  const enqueueKey = (pkgKey) => {
    if (visited.has(pkgKey)) return
    const entry = lockPackages[pkgKey]
    if (!entry || typeof entry !== 'object') return
    visited.add(pkgKey)
    queue.push([pkgKey, entry])
  }

  for (const name of seedNames) {
    enqueueKey(`node_modules/${name}`)
  }

  for (let i = 0; i < queue.length; i += 1) {
    const [pkgKey, entry] = queue[i]
    resolved[pkgKey] = entry.integrity ? `${entry.version ?? ''}#${entry.integrity}` : `${entry.version ?? ''}`
    const childMaps = [entry.dependencies, entry.optionalDependencies]
    for (const map of childMaps) {
      if (!map || typeof map !== 'object') continue
      for (const childName of Object.keys(map)) {
        const nestedKey = `${pkgKey}/node_modules/${childName}`
        if (lockPackages[nestedKey]) {
          enqueueKey(nestedKey)
        } else {
          enqueueKey(`node_modules/${childName}`)
        }
      }
    }
  }

  const sorted = {}
  for (const key of Object.keys(resolved).sort()) {
    sorted[key] = resolved[key]
  }
  return sorted
}

function computeLayerDependencyBytes(layer, rootDir, cache) {
  const meta = loadPackageMeta(rootDir, cache)
  if (meta.pkgRaw) {
    return meta.lockRaw ? Buffer.concat([meta.pkgRaw, meta.lockRaw]) : meta.pkgRaw
  }
  if (!meta.pkg) {
    return Buffer.alloc(0)
  }

  const deps = meta.pkg.dependencies ?? {}
  const devDeps = meta.pkg.devDependencies ?? {}
  const selected = {}

  const pick = (name, source) => {
    if (source && Object.prototype.hasOwnProperty.call(source, name)) {
      selected[name] = source[name]
    }
  }

  if (layer === 'main') {
    for (const [k, v] of Object.entries(deps)) {
      selected[k] = v
    }
    for (const tool of MAIN_BUILD_TOOLS) {
      if (!Object.prototype.hasOwnProperty.call(selected, tool)) {
        pick(tool, devDeps)
      }
    }
  } else if (layer === 'preload') {
    for (const name of PRELOAD_DEPS) {
      pick(name, deps)
      if (!Object.prototype.hasOwnProperty.call(selected, name)) {
        pick(name, devDeps)
      }
    }
  } else if (layer === 'renderer') {
    for (const name of RENDERER_RUNTIME_DEPS) {
      pick(name, deps)
    }
    for (const [name, ver] of Object.entries(devDeps)) {
      if (!isExcludedRendererDevDep(name)) {
        selected[name] = ver
      }
    }
  }

  const sortedNames = Object.keys(selected).sort()
  const orderedSelected = {}
  for (const name of sortedNames) {
    orderedSelected[name] = selected[name]
  }

  const payload = {
    version: meta.pkg.version ?? '',
    deps: orderedSelected,
    lock: collectResolvedLockVersions(sortedNames, meta.lockPackages)
  }
  const serialized = Buffer.from(JSON.stringify(payload))
  return meta.lockRaw ? Buffer.concat([serialized, meta.lockRaw]) : serialized
}

function walkNonTestFiles(dir, out) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'out' || entry.name.startsWith('.')) {
      continue
    }
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__fixtures__' || entry.name === '__mocks__' || entry.name === 'test-helpers') continue
      walkNonTestFiles(full, out)
    } else if (entry.isFile() && !TEST_FILE_RE.test(entry.name) && !DOC_FILE_RE.test(entry.name)) {
      out.push(full)
    }
  }
}

function getAllSharedFiles(rootDir, cache) {
  let all = cache.allSharedFilesByRoot.get(rootDir)
  if (!all) {
    all = []
    walkNonTestFiles(join(rootDir, 'src', 'shared'), all)
    cache.allSharedFilesByRoot.set(rootDir, all)
  }
  return all
}

function stripCommentsForImportScan(source) {
  // Remove block comments and full-line / whitespace-preceded // comments so commented examples do not trigger fallbacks.
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[\s;])\/\/[^\n]*/g, '$1')
}

function extractImportSpecifiersCached(filePath, cache, onlySharedOrPreload) {
  const cacheKey = `${onlySharedOrPreload ? '1' : '0'}:${filePath}`
  let cached = cache.fileImportsCache.get(cacheKey)
  if (cached !== undefined) return cached

  const buf = readAndMemoizeDigest(filePath, cache)
  // Fast-path on raw Buffer (C++ memmem, zero UTF-8 decode): non-shared files can only reach shared via shared/preload.
  if (onlySharedOrPreload && !buf.includes('shared') && !buf.includes('preload')) {
    cached = { specifiers: [], hasUnresolvedDynamicShared: false }
    cache.fileImportsCache.set(cacheKey, cached)
    return cached
  }
  const source = buf.toString('utf8')

  const specifiers = []
  let hasUnresolvedDynamicShared = false

  const importRe = /(?:\bfrom\s+|\bimport\s+|\b(?:import|require)\s*\(\s*)['"]([^'"]+)['"]/g
  let match
  while ((match = importRe.exec(source)) !== null) {
    const spec = match[1]
    if (onlySharedOrPreload && !/shared|preload/i.test(spec)) continue
    specifiers.push(spec)
  }

  // Only strip comments and inspect dynamic import/require/glob if a dynamic call keyword appears near `shared`.
  if (/\b(?:import|require)\s*\(|\bimport\.meta\.glob\s*\(/.test(source) && /shared/i.test(source)) {
    const cleaned = stripCommentsForImportScan(source)
    const dynCallRe = /\b(?:import|require)\s*\(([^)]+)\)/g
    let dynMatch
    while ((dynMatch = dynCallRe.exec(cleaned)) !== null) {
      const arg = dynMatch[1].trim()
      if (/^['"][^'"]+['"]$/.test(arg)) continue
      if (/shared/i.test(arg)) {
        hasUnresolvedDynamicShared = true
        break
      }
    }
    if (!hasUnresolvedDynamicShared && /\bimport\.meta\.glob\s*\([^)]*shared[^)]*\)/i.test(cleaned)) {
      hasUnresolvedDynamicShared = true
    }
  }

  cached = { specifiers, hasUnresolvedDynamicShared }
  cache.fileImportsCache.set(cacheKey, cached)
  return cached
}

function resolveImportTarget(fromFile, rawSpecifier, rootDir, cache) {
  const cleanSpec = rawSpecifier.split(/[?#]/, 1)[0]
  let basePath = null
  if (cleanSpec.startsWith('@shared/')) {
    basePath = join(rootDir, 'src', 'shared', cleanSpec.slice('@shared/'.length))
  } else if (cleanSpec.startsWith('@/')) {
    basePath = join(rootDir, 'src', 'renderer', 'src', cleanSpec.slice(2))
  } else if (cleanSpec.startsWith('./') || cleanSpec.startsWith('../')) {
    basePath = resolve(dirname(fromFile), cleanSpec)
  } else {
    return null
  }

  const cacheKey = `${rootDir}\0${basePath}`
  if (cache.resolvedImportCache.has(cacheKey)) {
    return cache.resolvedImportCache.get(cacheKey)
  }

  let found = null
  if (isFileCached(basePath, cache)) {
    found = basePath
  } else {
    // Handle TS ESM imports written with .js/.mjs/.cjs extension pointing to .ts/.mts/.cts sources.
    for (const [jsExt, tsExts] of Object.entries(JS_TO_TS_EXTS)) {
      if (basePath.endsWith(jsExt)) {
        const stem = basePath.slice(0, -jsExt.length)
        for (const tsExt of tsExts) {
          const candidate = stem + tsExt
          if (isFileCached(candidate, cache)) {
            found = candidate
            break
          }
        }
        if (found) break
      }
    }
    if (!found) {
      for (const ext of RESOLVE_EXTENSIONS) {
        const candidate = basePath + ext
        if (isFileCached(candidate, cache)) {
          found = candidate
          break
        }
      }
    }
    if (!found) {
      for (const ext of INDEX_EXTENSIONS) {
        const candidate = join(basePath, `index${ext}`)
        if (isFileCached(candidate, cache)) {
          found = candidate
          break
        }
      }
    }
  }

  cache.resolvedImportCache.set(cacheKey, found)
  return found
}

function isUnderDir(filePath, dirPath) {
  const prefix = dirPath.endsWith(sep) ? dirPath : dirPath + sep
  return filePath.startsWith(prefix)
}

export function collectReachableSharedFiles(seedFiles, rootDir = ROOT, cache = createRunCache()) {
  const sharedRoot = resolve(rootDir, 'src', 'shared')
  const preloadRoot = resolve(rootDir, 'src', 'preload')
  const visited = new Set()
  const reachableShared = new Set()
  const queue = []

  for (const f of seedFiles) {
    const abs = resolve(f)
    if (!visited.has(abs)) {
      visited.add(abs)
      queue.push(abs)
    }
  }

  for (let i = 0; i < queue.length; i += 1) {
    const current = queue[i]
    if (!SOURCE_CODE_RE.test(current)) continue
    const inShared = isUnderDir(current, sharedRoot)
    let scanned
    try {
      scanned = extractImportSpecifiersCached(current, cache, !inShared)
    } catch {
      continue
    }
    const { specifiers, hasUnresolvedDynamicShared } = scanned
    if (hasUnresolvedDynamicShared) {
      return { files: getAllSharedFiles(rootDir, cache), fallback: true }
    }
    for (const spec of specifiers) {
      const target = resolveImportTarget(current, spec, rootDir, cache)
      if (!target) {
        continue
      }
      if (isUnderDir(target, sharedRoot)) {
        if (!TEST_FILE_RE.test(target) && !DOC_FILE_RE.test(target)) {
          reachableShared.add(target)
        }
        if (!visited.has(target)) {
          visited.add(target)
          queue.push(target)
        }
      } else if (isUnderDir(target, preloadRoot) && !visited.has(target)) {
        // Walk through preload type/helper modules (e.g. renderer -> preload -> shared).
        visited.add(target)
        queue.push(target)
      }
    }
  }

  return { files: [...reachableShared], fallback: false }
}

export function computeLayerInputHash(layer, rootDir = ROOT, env = process.env, cache = createRunCache()) {
  const spec = LAYER_SPEC[layer]
  if (!spec) throw new Error(`Unknown build layer: ${layer}`)
  const hash = createHash('sha256')
  hash.update(`layer:${layer}\0`)
  for (const key of spec.envKeys) {
    hash.update(`env:${key}=${env[key] ?? ''}\0`)
  }

  hash.update('deps\0')
  hash.update(computeLayerDependencyBytes(layer, rootDir, cache))
  hash.update('\0')

  const files = new Set()
  for (const rel of spec.files) {
    const full = join(rootDir, rel)
    if (isFileCached(full, cache)) files.add(full)
  }
  const layerSourceSeeds = [...files]
  for (const relDir of spec.dirs) {
    const collected = []
    walkNonTestFiles(join(rootDir, relDir), collected)
    for (const f of collected) {
      files.add(f)
      layerSourceSeeds.push(f)
    }
  }

  const { files: sharedFiles } = collectReachableSharedFiles(layerSourceSeeds, rootDir, cache)
  for (const f of sharedFiles) {
    files.add(f)
  }

  const sorted = [...files]
    .map((file) => ({ file, relPath: relative(rootDir, file).replace(/\\/g, '/') }))
    .sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
  for (const { file, relPath } of sorted) {
    hash.update(relPath)
    hash.update('\0')
    hash.update(fileDigestCached(file, cache))
    hash.update('\0')
  }
  return hash.digest('hex')
}

export function planCachedBuildLayers({
  rootDir = ROOT,
  stampDir = DEFAULT_STAMP_DIR,
  env = process.env,
  force = false
} = {}) {
  const cache = createRunCache()
  const hashes = {}
  const dirty = []
  const cached = []

  for (const layer of BUILD_LAYERS) {
    const hash = computeLayerInputHash(layer, rootDir, env, cache)
    hashes[layer] = hash
    const stampPath = join(stampDir, `${layer}.sha256`)
    const outputsOk = LAYER_SPEC[layer].requiredOutputs.every((rel) => {
      const p = join(rootDir, rel)
      try {
        return existsSync(p) && statSync(p).size > 0
      } catch {
        return false
      }
    })
    const saved = existsSync(stampPath) ? readFileSync(stampPath, 'utf8').trim() : ''
    if (!force && outputsOk && saved === hash) {
      cached.push(layer)
    } else {
      dirty.push(layer)
    }
  }

  return { hashes, dirty, cached }
}

export function writeLayerStamps(layers, hashes, stampDir = DEFAULT_STAMP_DIR) {
  mkdirSync(stampDir, { recursive: true })
  for (const layer of layers) {
    writeFileSync(join(stampDir, `${layer}.sha256`), `${hashes[layer]}\n`, 'utf8')
  }
}

export function isSameScriptPath(argvPath, moduleUrl, platform = process.platform) {
  if (!argvPath) return false
  const normalizeForPlatform = (p) => {
    let resolved = resolve(p)
    try {
      resolved = realpathSync(resolved)
    } catch {
      /* path may be virtual or synthetic in tests */
    }
    return platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  return normalizeForPlatform(argvPath) === normalizeForPlatform(fileURLToPath(moduleUrl))
}

export function resolveElectronViteCommand(rootDir = ROOT, platform = process.platform, execPath = process.execPath) {
  const jsEntry = join(rootDir, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')
  if (existsSync(jsEntry)) {
    return { command: execPath, args: [jsEntry, 'build'], shell: false }
  }
  const bin = join(rootDir, 'node_modules', '.bin', platform === 'win32' ? 'electron-vite.cmd' : 'electron-vite')
  return { command: bin, args: ['build'], shell: platform === 'win32' }
}

const isMain = isSameScriptPath(process.argv[1], import.meta.url)
if (isMain) {
  const t0 = Date.now()
  const force = process.env.METIS_FORCE_BUILD === '1'
  const plan = planCachedBuildLayers({ force })
  if (plan.dirty.length === 0) {
    console.log(
      `[build-layer-cached] all layers up to date (${plan.cached.map((l) => `${l}:${plan.hashes[l].slice(0, 8)}`).join(', ')}) - skipped in ${Date.now() - t0} ms`
    )
    process.exit(0)
  }
  console.log(
    `[build-layer-cached] rebuilding [${plan.dirty.join(', ')}]` +
      (plan.cached.length ? ` (cached: ${plan.cached.join(', ')})` : '')
  )
  const cmd = resolveElectronViteCommand(ROOT)
  const run = spawnSync(cmd.command, cmd.args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      METIS_BUILD_LAYERS: plan.dirty.join(',')
    },
    shell: cmd.shell
  })
  if (run.error) {
    console.error(`[build-layer-cached] failed to launch electron-vite: ${run.error.message}`)
    process.exit(1)
  }
  if (run.status !== 0) process.exit(run.status ?? 1)
  writeLayerStamps(plan.dirty, plan.hashes)
  console.log(`[build-layer-cached] done in ${Date.now() - t0} ms`)
}
