#!/usr/bin/env node
/**
 * Builds native/win-helper (the small Windows program that answers for the lasting PowerShell scripts) and stages it at
 * resources/win-helper/metis-win-helper.exe. Cargo is skipped when no input changed. Off Windows it does nothing.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CRATE_DIR = join(ROOT, 'native', 'win-helper')
const TARGET = 'x86_64-pc-windows-msvc'
const EXE = 'metis-win-helper.exe'
const BIN_PATH = join(CRATE_DIR, 'target', TARGET, 'release', EXE)
const STAGE_PATH = join(ROOT, 'resources', 'win-helper', EXE)
const STAMP_PATH = join(ROOT, 'build', '.win-helper.sha256')

export function computeWinHelperInputHash(crateDir = CRATE_DIR, rootDir = ROOT) {
  const hash = createHash('sha256')
  // Everything in the crate but Cargo's output and the notes (sources, Cargo.*, .cargo/config.toml), and this script.
  const crateFiles = readdirSync(crateDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith('.md'))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !/^target[\\/]/.test(relative(crateDir, file)))
    .sort()
  for (const file of [...crateFiles, fileURLToPath(import.meta.url)]) {
    hash.update(relative(rootDir, file).replace(/\\/g, '/'))
    hash.update('\0')
    hash.update(readFileSync(file))
    hash.update('\0')
  }
  return hash.digest('hex')
}

/** Why these bytes must not be packaged, or null. A new PC may have no Visual C++ runtime. */
export function winHelperBinaryProblem(bytes) {
  if (bytes.length < 64 || bytes.readUInt16LE(0) !== 0x5a4d) return 'not a Windows program'
  const pe = bytes.readUInt32LE(0x3c)
  if (pe + 6 > bytes.length || bytes.readUInt32LE(pe) !== 0x4550 || bytes.readUInt16LE(pe + 4) !== 0x8664) {
    return 'not an x64 program'
  }
  const runtime = /vcruntime140|api-ms-win-crt/i.exec(bytes.toString('latin1'))
  return runtime ? `needs ${runtime[0]}: the static C runtime (.cargo/config.toml) was not applied` : null
}

function fail(message) {
  console.error(`[build-win-helper] ${message}`)
  process.exit(1)
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  if (process.platform !== 'win32') {
    console.log('[build-win-helper] Windows only: nothing to build on this system')
    process.exit(0)
  }
  const hash = computeWinHelperInputHash()
  if (existsSync(STAGE_PATH) && existsSync(STAMP_PATH) && readFileSync(STAMP_PATH, 'utf8').trim() === hash) {
    console.log(`[build-win-helper] up to date (${hash.slice(0, 8)}), skipped`)
    process.exit(0)
  }
  // An inherited RUSTFLAGS would replace the flags of .cargo/config.toml, and with them the static C runtime.
  // An inherited target folder would leave the program somewhere else.
  const env = { ...process.env }
  for (const name of ['RUSTFLAGS', 'CARGO_ENCODED_RUSTFLAGS', 'CARGO_TARGET_DIR']) delete env[name]
  const run = spawnSync('cargo', ['build', '--release', '--locked', '--target', TARGET], {
    cwd: CRATE_DIR,
    env,
    stdio: 'inherit'
  })
  if (run.status !== 0) fail(`cargo failed (${run.error?.message ?? `exit ${run.status}`})`)
  const problem = winHelperBinaryProblem(readFileSync(BIN_PATH))
  if (problem) fail(`${BIN_PATH}: ${problem}`)
  mkdirSync(dirname(STAGE_PATH), { recursive: true })
  copyFileSync(BIN_PATH, STAGE_PATH)
  mkdirSync(dirname(STAMP_PATH), { recursive: true })
  writeFileSync(STAMP_PATH, `${hash}\n`, 'utf8')
  console.log(`[build-win-helper] built and staged ${STAGE_PATH} (${hash.slice(0, 8)})`)
}
