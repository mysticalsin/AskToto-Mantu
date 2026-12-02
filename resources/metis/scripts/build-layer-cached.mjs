#!/usr/bin/env node
/**
 * Per-layer SHA-256 build cache for `electron-vite build` (main, preload, renderer).
 *
 * Minimizes build invalidation so:
 * - Editing a test file (*.test.* / *.spec.*) invalidates ZERO build layers.
 * - Editing src/main/** rebuilds ONLY `main` (skipping preload + React/Tailwind renderer).
 * - Editing src/renderer/** rebuilds ONLY `renderer` (skipping main's 7 entries + preload's 7 entries).
 * - Repeat builds with unchanged inputs exit 0 in < 50 ms.
 *
 * Stamps live under `build/.layer-cache/` (gitignored, outside `out/`).
 * Set `METIS_FORCE_BUILD=1` to bypass the cache unconditionally.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_STAMP_DIR = join(ROOT, 'build', '.layer-cache')

export const BUILD_LAYERS = ['main', 'preload', 'renderer']

const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i
const DOC_FILE_RE = /\.md$/i

function canonicalPackageJsonBytes(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return Buffer.from(
      JSON.stringify({
        version: parsed.version ?? '',
        dependencies: parsed.dependencies ?? {},
        devDependencies: parsed.devDependencies ?? {}
      })
    )
  } catch {
    return readFileSync(file)
  }
}

const LAYER_SPEC = {
  main: {
    dirs: ['src/main', 'src/shared'],
    files: [
      'electron.vite.config.ts',
      'package.json',
      'package-lock.json',
      'tsconfig.node.json',
      'scripts/lib/bytecode-snapshot-policy.mjs'
    ],
    envKeys: [
      'METIS_QA_IDENTITY',
      'METIS_PACKAGE_PROFILE',
      'ASKTOTO_MAC_UNIVERSAL',
      'METIS_QA_STARTUP_SOURCEMAP'
    ],
    requiredOutputs: [
      'out/main/index.js',
      'out/main/parakeet-asr-host.js',
      'out/main/speaker-embedding-host.js',
      'out/main/parakeet-extract-host.js',
      'out/main/whisper-asr-host.js',
      'out/main/ocr-frame-host.js',
      'out/main/meeting-speech-worker.js'
    ]
  },
  preload: {
    dirs: ['src/preload', 'src/shared'],
    files: ['electron.vite.config.ts', 'package.json', 'package-lock.json', 'tsconfig.node.json'],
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
    dirs: ['src/renderer', 'src/shared'],
    files: [
      'src/preload/index.d.ts',
      'electron.vite.config.ts',
      'package.json',
      'package-lock.json',
      'tsconfig.web.json',
      'scripts/design/renderer-inputs.ts'
    ],
    envKeys: ['METIS_FEEDBACK_EMAIL', 'METIS_PACKAGE_PROFILE', 'METIS_DESIGN_CAPTURE'],
    requiredOutputs: ['out/renderer/index.html']
  }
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

export function computeLayerInputHash(layer, rootDir = ROOT, env = process.env) {
  const spec = LAYER_SPEC[layer]
  if (!spec) throw new Error(`Unknown build layer: ${layer}`)
  const hash = createHash('sha256')
  hash.update(`layer:${layer}\0`)
  for (const key of spec.envKeys) {
    hash.update(`env:${key}=${env[key] ?? ''}\0`)
  }
  const files = new Set()
  for (const rel of spec.files) {
    const full = join(rootDir, rel)
    if (existsSync(full) && statSync(full).isFile()) files.add(full)
  }
  for (const relDir of spec.dirs) {
    const collected = []
    walkNonTestFiles(join(rootDir, relDir), collected)
    for (const f of collected) files.add(f)
  }
  const sorted = [...files]
    .map((file) => ({ file, relPath: relative(rootDir, file).replace(/\\/g, '/') }))
    .sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
  for (const { file, relPath } of sorted) {
    hash.update(relPath)
    hash.update('\0')
    hash.update(relPath === 'package.json' ? canonicalPackageJsonBytes(file) : readFileSync(file))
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
  const hashes = {}
  const dirty = []
  const cached = []

  for (const layer of BUILD_LAYERS) {
    const hash = computeLayerInputHash(layer, rootDir, env)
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
      `[build-layer-cached] all layers up to date (${plan.cached.map((l) => `${l}:${plan.hashes[l].slice(0, 8)}`).join(', ')}) — skipped in ${Date.now() - t0} ms`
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
