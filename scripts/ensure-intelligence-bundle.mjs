#!/usr/bin/env node
/**
 * One-shot Intelligence dashboard bundle for `npm run build` / `npm run dev`.
 * The dashboard is a separate Vite app. A forgotten `build:intelligence` left Tony
 * with the red "bundle not found" banner after a normal build.
 *
 * Layer-cached: hashes intelligence inputs into `intelligence/.dist-build-hash`
 * (kept outside `intelligence/dist/` so no extra dotfile ships in extraResources).
 * When the bundle exists and the input hash matches, skips the Vite rebuild cleanly.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const INTELLIGENCE_BUNDLE_INDEX = join(ROOT, 'intelligence', 'dist', 'index.html')
export const INTELLIGENCE_HASH_FILE = join(ROOT, 'intelligence', '.dist-build-hash')

// The dashboard is built with the code it shares with the app, so a change there needs a new bundle as well.
const INPUT_DIRS = ['src', 'public', join('..', 'src', 'shared')]
const INPUT_FILES = [
  'index.html',
  'package.json',
  'package-lock.json',
  'vite.config.ts',
  'vite.config.mts',
  'vite.config.js',
  'tsconfig.json',
  'tsconfig.app.json',
  'tailwind.config.js',
  'tailwind.config.ts',
  'postcss.config.js',
  'postcss.config.cjs'
]

export function intelligenceBundlePresent(path = INTELLIGENCE_BUNDLE_INDEX) {
  try {
    return existsSync(path) && statSync(path).size > 0
  } catch {
    return false
  }
}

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

function walkSortedFiles(dir, out) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__fixtures__' || entry.name === '__mocks__') continue
      walkSortedFiles(full, out)
    } else if (entry.isFile() && !TEST_FILE_RE.test(entry.name) && !DOC_FILE_RE.test(entry.name)) {
      out.push(full)
    }
  }
}

export function computeIntelligenceInputHash(intelligenceRoot = join(ROOT, 'intelligence')) {
  const hash = createHash('sha256')
  const files = []
  for (const name of INPUT_FILES) {
    const full = join(intelligenceRoot, name)
    if (existsSync(full) && statSync(full).isFile()) files.push(full)
  }
  for (const dir of INPUT_DIRS) walkSortedFiles(join(intelligenceRoot, dir), files)
  const sorted = files
    .map((file) => ({ file, relPath: relative(intelligenceRoot, file).replace(/\\/g, '/') }))
    .sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
  for (const { file, relPath } of sorted) {
    hash.update(relPath)
    hash.update('\0')
    hash.update(relPath === 'package.json' ? canonicalPackageJsonBytes(file) : readFileSync(file))
    hash.update('\0')
  }
  return hash.digest('hex')
}

export function intelligenceBundleUpToDate(
  intelligenceRoot = join(ROOT, 'intelligence'),
  indexPath = join(intelligenceRoot, 'dist', 'index.html'),
  hashFile = join(intelligenceRoot, '.dist-build-hash')
) {
  if (!intelligenceBundlePresent(indexPath) || !existsSync(hashFile)) return { upToDate: false, hash: null }
  const current = computeIntelligenceInputHash(intelligenceRoot)
  try {
    const saved = readFileSync(hashFile, 'utf8').trim()
    return { upToDate: saved === current, hash: current }
  } catch {
    return { upToDate: false, hash: current }
  }
}

function isSameScriptPath(argvPath, moduleUrl) {
  if (!argvPath) return false
  const norm = (p) => {
    let resolved = resolve(p)
    try {
      resolved = realpathSync(resolved)
    } catch {
      /* ignore missing/virtual path */
    }
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  return norm(argvPath) === norm(fileURLToPath(moduleUrl))
}

function runNpmScript(scriptName, cwd) {
  const npmExecPath = process.env.npm_execpath
  if (npmExecPath && existsSync(npmExecPath) && /\.[cm]?js$/i.test(npmExecPath)) {
    return spawnSync(process.execPath, [npmExecPath, 'run', scriptName], {
      cwd,
      stdio: 'inherit',
      shell: false
    })
  }
  return spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', scriptName], {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  })
}

const isMain = isSameScriptPath(process.argv[1], import.meta.url)
if (isMain) {
  const force = process.env.METIS_FORCE_INTELLIGENCE_BUILD === '1'
  const intelligenceRoot = join(ROOT, 'intelligence')
  const check = force ? { upToDate: false, hash: null } : intelligenceBundleUpToDate(intelligenceRoot)
  if (check.upToDate) {
    console.log(`[ensure-intelligence-bundle] up to date (${check.hash.slice(0, 8)}) — skipped`)
    process.exit(0)
  }
  // Two-tier layer cache: if intelligence/node_modules exists and package-lock.json hash matches,
  // skip `npm ci` and run only `npm run build` (~260 ms vs ~1.5 s) so small UI edits stay instant.
  const lockPath = join(intelligenceRoot, 'package-lock.json')
  const depsHashFile = join(intelligenceRoot, '.deps-lock-hash')
  const nmDir = join(intelligenceRoot, 'node_modules')
  const lockHash = existsSync(lockPath) ? createHash('sha256').update(readFileSync(lockPath)).digest('hex') : ''
  const savedDepsHash = existsSync(depsHashFile) ? readFileSync(depsHashFile, 'utf8').trim() : ''
  const depsReady = Boolean(lockHash && existsSync(nmDir) && savedDepsHash === lockHash)

  const result = depsReady ? runNpmScript('build', intelligenceRoot) : runNpmScript('build:intelligence', ROOT)
  if (result.error) {
    console.error(`[ensure-intelligence-bundle] failed to run npm: ${result.error.message}`)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
  if (lockHash) {
    try {
      writeFileSync(depsHashFile, `${lockHash}\n`, 'utf8')
    } catch {
      /* non-fatal deps stamp write */
    }
  }
  if (!intelligenceBundlePresent()) {
    console.error('intelligence/dist/index.html missing after build:intelligence')
    process.exit(1)
  }
  const builtHash = check.hash ?? computeIntelligenceInputHash(intelligenceRoot)
  try {
    writeFileSync(INTELLIGENCE_HASH_FILE, `${builtHash}\n`, 'utf8')
  } catch {
    /* non-fatal cache stamp write */
  }
}
