#!/usr/bin/env node
/**
 * Cross-platform (macOS + Windows) SHA-256 layer-cached build for the native Rust OKF organizer
 * (`native/okf-organizer`). Skips Cargo completely in ~15 ms when source inputs are unchanged.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OKF_DIR = join(ROOT, 'native', 'okf-organizer')
const EXE = process.platform === 'win32' ? 'okf-organizer.exe' : 'okf-organizer'
const BIN_PATH = join(OKF_DIR, 'target', 'release', EXE)
const STAMP_PATH = join(ROOT, 'build', `.okf-organizer-${process.platform}-${process.arch}.sha256`)

export function computeOkfOrganizerInputHash(okfDir = OKF_DIR, rootDir = ROOT) {
  const hash = createHash('sha256')
  hash.update(`${process.platform}:${process.arch}\0`)
  const files = [
    join(okfDir, 'Cargo.toml'),
    join(okfDir, 'Cargo.lock'),
    join(okfDir, 'src', 'main.rs'),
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

export function okfOrganizerUpToDate(
  okfDir = OKF_DIR,
  binPath = BIN_PATH,
  stampPath = STAMP_PATH,
  rootDir = ROOT
) {
  if (!existsSync(binPath) || !existsSync(stampPath)) return { upToDate: false, hash: null }
  try {
    if (statSync(binPath).size < 10_000) return { upToDate: false, hash: null }
    const current = computeOkfOrganizerInputHash(okfDir, rootDir)
    const saved = readFileSync(stampPath, 'utf8').trim()
    return { upToDate: saved === current, hash: current }
  } catch {
    return { upToDate: false, hash: null }
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const force = process.env.METIS_FORCE_OKF_BUILD === '1'
  const check = force ? { upToDate: false, hash: null } : okfOrganizerUpToDate()
  if (check.upToDate) {
    console.log(`[build-okf-organizer] up to date (${check.hash.slice(0, 8)}) — skipped`)
    process.exit(0)
  }
  const run = spawnSync('cargo', ['build', '--release'], { cwd: OKF_DIR, stdio: 'inherit' })
  if (run.status !== 0) process.exit(run.status ?? 1)
  const hash = check.hash ?? computeOkfOrganizerInputHash()
  mkdirSync(dirname(STAMP_PATH), { recursive: true })
  writeFileSync(STAMP_PATH, `${hash}\n`, 'utf8')
  console.log(`[build-okf-organizer] built ${BIN_PATH} (${hash.slice(0, 8)})`)
}
