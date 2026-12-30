#!/usr/bin/env node
/**
 * Build one TinyASR speech addon into native/tinyasr-core/prebuilt.
 * Offline unless --online is passed. A missing target std exits 2 and writes nothing.
 * Cargo output is installed only after its bytes match that target.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkTinyAsrVendor } from './check-tinyasr-vendor.mjs'
import { cargoTriple } from './lib/ocr-core-targets.mjs'
import { stageTinyAsrAddon, tinyAsrPrebuiltFileName } from './lib/tinyasr-core-targets.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CRATE = join(ROOT, 'native', 'tinyasr-core')
// The Mach-O fix for Node addons is the OCR crate's: one copy for both.
const ALIGN = join(ROOT, 'native', 'ocr-core', 'align-macho.py')

function walkFiles(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'target' || entry.name === 'prebuilt' || entry.name === '.DS_Store') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, out)
    else if (entry.isFile()) out.push(full)
  }
}

function inputHash(target) {
  const files = [ALIGN, fileURLToPath(import.meta.url)]
  walkFiles(CRATE, files)
  files.sort()
  const hash = createHash('sha256')
  hash.update(`${target}\0`)
  for (const file of files) {
    hash.update(relative(ROOT, file).replace(/\\/g, '/'))
    hash.update('\0')
    hash.update(readFileSync(file))
    hash.update('\0')
  }
  return hash.digest('hex')
}

function usage() {
  console.error('usage: node scripts/build-tinyasr-core.mjs --target <darwin-arm64|darwin-x64|win32-x64> [--online]')
  process.exit(1)
}

function parseArgs(argv) {
  const out = { target: '', online: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--online') out.online = true
    else if (arg === '--target') {
      out.target = argv[i + 1] ?? ''
      i += 1
    } else usage()
  }
  if (!out.target) usage()
  return out
}

function targetStdInstalled(triple) {
  const run = spawnSync('rustc', ['--print', 'sysroot'], { cwd: CRATE, encoding: 'utf8' })
  const root = run.status === 0 ? (run.stdout || '').trim() : ''
  return Boolean(root) && existsSync(join(root, 'lib', 'rustlib', triple, 'lib'))
}

const probe = (bytes) => ({ isFile: true, isSymbolicLink: false, size: bytes.byteLength, bytes })

function fail(code, message) {
  console.error(`tinyasr-core: ${message}`)
  process.exit(code)
}

const { target, online } = parseArgs(process.argv.slice(2))
const triple = cargoTriple(target)
if (!triple) fail(1, `unsupported target ${target}`)

const problems = checkTinyAsrVendor()
if (problems.length > 0) fail(1, `the vendored sources were changed: ${problems.join(', ')}`)

// Layer cache: the staged addon is kept when it is a built binary for this target from these very sources.
const destDir = join(CRATE, 'prebuilt')
const finalPrebuilt = join(destDir, tinyAsrPrebuiltFileName(target))
const stampFile = join(ROOT, 'build', `.tinyasr-core-${target}.sha256`)
const hash = inputHash(target)
if (
  process.env.METIS_FORCE_TINYASR_CORE_BUILD !== '1' &&
  existsSync(finalPrebuilt) &&
  existsSync(stampFile) &&
  readFileSync(stampFile, 'utf8').trim() === hash &&
  stageTinyAsrAddon(target, probe(readFileSync(finalPrebuilt))).action === 'copy'
) {
  console.log(`tinyasr-core: ${tinyAsrPrebuiltFileName(target)} up to date (${hash.slice(0, 8)}), skipped`)
  process.exit(0)
}

if (!targetStdInstalled(triple)) {
  fail(2, `cannot build ${target} here (${triple} is not installed). Run: rustup target add ${triple}`)
}

// Cargo runs in the crate, so its .cargo/config.toml (static C runtime on Windows) is read.
const cargoArgs = ['build', '--release', '--locked', '--target', triple]
if (!online) cargoArgs.push('--offline')
const cargo = spawnSync('cargo', cargoArgs, { cwd: CRATE, stdio: 'inherit' })
if (cargo.status !== 0) fail(cargo.status || 1, 'cargo failed. No addon was written.')

const targetDir = resolve(CRATE, process.env.CARGO_TARGET_DIR || 'target')
const libraryName = target.startsWith('win') ? 'tinyasr_core.dll' : 'libtinyasr_core.dylib'
const built = join(targetDir, triple, 'release', libraryName)
if (!existsSync(built)) fail(1, `cargo produced no addon at ${built}. No addon was written.`)

mkdirSync(destDir, { recursive: true })
const partial = join(destDir, `.${tinyAsrPrebuiltFileName(target)}.partial`)
copyFileSync(built, partial)
if (target.startsWith('darwin')) {
  const align = spawnSync('python3', [ALIGN, partial], { stdio: 'inherit' })
  if (align.status !== 0) {
    rmSync(partial, { force: true })
    fail(align.status || 1, 'Mach-O align failed. No addon was written.')
  }
}

const decision = stageTinyAsrAddon(target, probe(readFileSync(partial)))
if (decision.action !== 'copy') {
  rmSync(partial, { force: true })
  fail(1, decision.message)
}
copyFileSync(partial, finalPrebuilt)
rmSync(partial, { force: true })
mkdirSync(dirname(stampFile), { recursive: true })
writeFileSync(stampFile, `${hash}\n`, 'utf8')
console.log(`tinyasr-core: wrote native/tinyasr-core/prebuilt/${tinyAsrPrebuiltFileName(target)}`)
