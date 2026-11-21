#!/usr/bin/env node
/**
 * biome-main-baseline.mjs — METIS-BIOME-MAIN-BASELINE.
 *
 * The changed-file lint ratchet selects only JS and TS. CSS under the same Biome
 * roots is outside those selectors, so a Tailwind parse error on main never fails
 * the ratchet. This check lints that CSS plus the startup User-Agent test, which
 * carries a noSelfAssign the ratchet also misses until the file changes.
 * Exit 0 only when Biome reports no diagnostics.
 *
 * Run: node scripts/ci/biome-main-baseline.mjs
 */
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BIOME_VERSION, lintablePaths } from './lint-ratchet.mjs'

export const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const ROOTS = ['src', 'operator', 'cloudflare-proxy', 'license-server', 'scripts']
const SKIP_DIRS = new Set(['node_modules', 'out', 'dist'])

/** Package-relative path of the test whose self-assign Biome flags on main. */
export const USER_AGENT_TEST = 'src/main/app-user-agent.test.ts'

/**
 * CSS files under the Biome roots that the ratchet selectors drop.
 * @param {string} [root]
 * @returns {string[]}
 */
export function cssOutsideRatchet(root = PACKAGE_ROOT) {
  /** @type {string[]} */
  const found = []
  const walk = (abs) => {
    let entries
    try {
      entries = readdirSync(abs, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue
      const absPath = join(abs, entry.name)
      if (entry.isDirectory()) {
        walk(absPath)
        continue
      }
      if (!entry.name.endsWith('.css') || entry.name.includes('.generated.')) continue
      found.push(relative(root, absPath).split(sep).join('/'))
    }
  }
  for (const name of ROOTS) walk(join(root, name))
  return found.filter((file) => lintablePaths([file]).length === 0).sort()
}

/**
 * The Biome scope this baseline owns: CSS outside the ratchet, then the User-Agent test.
 * @param {string} [root]
 * @returns {string[]}
 */
export function baselineScope(root = PACKAGE_ROOT) {
  return [...cssOutsideRatchet(root), USER_AGENT_TEST]
}

/**
 * @param {string} root
 * @param {string[]} files
 * @returns {Array<{ category?: string, description?: string, location?: { path?: { file?: string } } }>}
 */
export function biomeLint(root, files) {
  if (files.length === 0) return []
  const run = spawnSync(
    'npx',
    ['--yes', `@biomejs/biome@${BIOME_VERSION}`, 'lint', '--reporter=json', '--max-diagnostics=none', '--', ...files],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
  if (run.error || !run.stdout) throw new Error(`biome lint produced no report: ${run.error ?? run.stderr}`)
  const report = JSON.parse(run.stdout)
  return report.diagnostics ?? []
}

/**
 * One line per diagnostic, stable enough to diff a red run against a green one.
 * @param {Array<{ category?: string, description?: string, location?: { path?: { file?: string } } }>} diagnostics
 * @returns {string[]}
 */
export function diagnosticLines(diagnostics) {
  return diagnostics.map((diagnostic) => {
    const file = diagnostic.location?.path?.file ?? '?'
    return `${file}: ${diagnostic.category ?? '?'}: ${diagnostic.description ?? ''}`
  })
}

function main() {
  const files = baselineScope()
  const lines = diagnosticLines(biomeLint(PACKAGE_ROOT, files))
  if (lines.length === 0) {
    console.log(`Biome baseline clean for ${files.length} file(s).`)
    return 0
  }
  for (const line of lines) console.error(line)
  console.error(`${lines.length} diagnostic(s) in the Biome baseline scope.`)
  return 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main()
}
