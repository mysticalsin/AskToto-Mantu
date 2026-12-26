#!/usr/bin/env node
/**
 * Cross-platform (macOS + Windows) SHA-256 layer-cached build for the native Rust
 * Auto-Ontology engine (`native/ontology-engine`). Skips Cargo in ~15 ms when unchanged.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ENGINE_DIR = join(ROOT, 'native', 'ontology-engine')
const EXE = process.platform === 'win32' ? 'ontology-engine.exe' : 'ontology-engine'
const BIN_PATH = join(ENGINE_DIR, 'target', 'release', EXE)
const STAGE_PATH = join(ROOT, 'resources', 'ontology-engine', EXE)
const STAMP_PATH = join(ROOT, 'build', `.ontology-engine-${process.platform}-${process.arch}.sha256`)

export function computeOntologyEngineInputHash(engineDir = ENGINE_DIR, rootDir = ROOT) {
  const hash = createHash('sha256')
  hash.update(`${process.platform}:${process.arch}\0`)
  // Every Rust source under src/, nested module folders included (sorted), not a hand-kept list: a list once
  // missed hindsight.rs, so edits to it never rebuilt the cached binary.
  const srcDir = join(engineDir, 'src')
  const rustSources = existsSync(srcDir)
    ? readdirSync(srcDir, { recursive: true })
        .map(String)
        .filter((name) => name.endsWith('.rs'))
        .sort()
        .map((name) => join(srcDir, name))
    : []
  const files = [
    join(engineDir, 'Cargo.toml'),
    join(engineDir, 'Cargo.lock'),
    ...rustSources,
    fileURLToPath(import.meta.url)
  ]
  for (const file of files) {
    if (!existsSync(file)) continue
    hash.update(relative(rootDir, file).replace(/\\/g, '/'))
    hash.update('\0')
    hash.update(readFileSync(file))
    hash.update('\0')
  }
  return hash.digest('hex')
}

export function ontologyEngineUpToDate(
  engineDir = ENGINE_DIR,
  binPath = BIN_PATH,
  stampPath = STAMP_PATH,
  rootDir = ROOT
) {
  if (!existsSync(binPath) || !existsSync(stampPath)) return { upToDate: false, hash: null }
  try {
    if (statSync(binPath).size < 10_000) return { upToDate: false, hash: null }
    const current = computeOntologyEngineInputHash(engineDir, rootDir)
    const saved = readFileSync(stampPath, 'utf8').trim()
    return { upToDate: saved === current, hash: current }
  } catch {
    return { upToDate: false, hash: null }
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const force = process.env.METIS_FORCE_ONTOLOGY_BUILD === '1'
  const check = force ? { upToDate: false, hash: null } : ontologyEngineUpToDate()
  if (check.upToDate && existsSync(STAGE_PATH)) {
    console.log(`[build-ontology-engine] up to date (${check.hash.slice(0, 8)}) — skipped`)
    process.exit(0)
  }
  const run = spawnSync('cargo', ['build', '--release'], { cwd: ENGINE_DIR, stdio: 'inherit' })
  if (run.status !== 0) process.exit(run.status ?? 1)
  mkdirSync(dirname(STAGE_PATH), { recursive: true })
  copyFileSync(BIN_PATH, STAGE_PATH)
  if (process.platform !== 'win32') chmodSync(STAGE_PATH, 0o755)
  const hash = check.hash ?? computeOntologyEngineInputHash()
  mkdirSync(dirname(STAMP_PATH), { recursive: true })
  writeFileSync(STAMP_PATH, `${hash}\n`, 'utf8')
  console.log(`[build-ontology-engine] built ${BIN_PATH} & staged ${STAGE_PATH} (${hash.slice(0, 8)})`)
}
