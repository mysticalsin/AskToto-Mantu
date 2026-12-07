#!/usr/bin/env node
/**
 * Build one on-device OCR addon into native/ocr-core/prebuilt.
 * Offline unless --online is passed. A missing target std exits 2 and writes nothing.
 * Cargo output is installed only after its bytes match that target.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cargoTriple, ocrBuildCommand, prebuiltFileName, stageOcrAddon } from './lib/ocr-core-targets.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

function walkFiles(dir, out) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (entry.name === 'target' || entry.name === 'prebuilt' || entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, out)
    else if (entry.isFile()) out.push(full)
  }
}

function computeOcrCoreInputHash(target) {
  const ocrRoot = join(ROOT, 'native', 'ocr-core')
  const files = []
  walkFiles(ocrRoot, files)
  files.push(fileURLToPath(import.meta.url))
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
  console.error('usage: node scripts/build-ocr-core.mjs --target <darwin-arm64|darwin-x64|win32-x64> [--online]')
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

function rustSysroot() {
  const run = spawnSync('rustc', ['--print', 'sysroot'], { encoding: 'utf8' })
  if (run.status !== 0) return ''
  return (run.stdout || '').trim()
}

function targetStdInstalled(triple) {
  const root = rustSysroot()
  if (!root) return false
  return existsSync(join(root, 'lib', 'rustlib', triple, 'lib'))
}

function artifactPath(target, triple) {
  const dir = join(ROOT, 'native', 'ocr-core', 'target', triple, 'release')
  const name = target.startsWith('win') ? 'ocr_core.dll' : 'libocr_core.dylib'
  return join(dir, name)
}

function failPartial(path, code, message) {
  rmSync(path, { force: true })
  if (message) console.error(message)
  process.exit(code)
}

const { target, online } = parseArgs(process.argv.slice(2))
const triple = cargoTriple(target)
const command = ocrBuildCommand(target)
if (!triple || !command) {
  console.error(`ocr-core: unsupported target ${target}`)
  process.exit(1)
}

// Layer cache: if the staged prebuilt addon exists, passes target magic-byte validation, and matches
// the SHA-256 of native/ocr-core sources, skip Cargo completely (Mac + Windows).
const destDir = join(ROOT, 'native', 'ocr-core', 'prebuilt')
const finalPrebuilt = join(destDir, prebuiltFileName(target))
const stampFile = join(ROOT, 'build', `.ocr-core-${target}.sha256`)
const inputHash = computeOcrCoreInputHash(target)
if (
  process.env.METIS_FORCE_OCR_CORE_BUILD !== '1' &&
  existsSync(finalPrebuilt) &&
  existsSync(stampFile) &&
  readFileSync(stampFile, 'utf8').trim() === inputHash
) {
  const existingBytes = readFileSync(finalPrebuilt)
  const check = stageOcrAddon(target, {
    isFile: true,
    isSymbolicLink: false,
    size: existingBytes.byteLength,
    bytes: existingBytes
  })
  if (check.action === 'copy') {
    console.log(`ocr-core: ${prebuiltFileName(target)} up to date (${inputHash.slice(0, 8)}) — skipped`)
    process.exit(0)
  }
}

if (!targetStdInstalled(triple)) {
  console.error(`ocr-core: cannot build ${target} here (${triple} is not installed).`)
  console.error('Build on that platform with:')
  console.error(`  ${command}`)
  console.error(`Then: node scripts/build-ocr-core.mjs --target ${target}`)
  process.exit(2)
}

const cargoArgs = [
  'build',
  '--release',
  '--target',
  triple,
  '--manifest-path',
  join('native', 'ocr-core', 'Cargo.toml')
]
if (!online) cargoArgs.push('--offline')
const cargo = spawnSync('cargo', cargoArgs, { cwd: ROOT, stdio: 'inherit' })
if (cargo.status !== 0) {
  console.error('ocr-core: cargo failed. No addon was written.')
  process.exit(cargo.status || 1)
}

const built = artifactPath(target, triple)
if (!existsSync(built)) {
  console.error(`ocr-core: cargo produced no addon at ${built}. No addon was written.`)
  process.exit(1)
}

mkdirSync(destDir, { recursive: true })
const partial = join(destDir, `.${prebuiltFileName(target)}.partial`)
copyFileSync(built, partial)
if (target.startsWith('darwin')) {
  const align = spawnSync('python3', [join(ROOT, 'native', 'ocr-core', 'align-macho.py'), partial], {
    stdio: 'inherit'
  })
  if (align.status !== 0) {
    failPartial(partial, align.status || 1, 'ocr-core: Mach-O align failed. No addon was written.')
  }
}

const bytes = readFileSync(partial)
const decision = stageOcrAddon(target, {
  isFile: true,
  isSymbolicLink: false,
  size: bytes.byteLength,
  bytes
})
if (decision.action !== 'copy') {
  failPartial(partial, 1, decision.message || `ocr-core: output is not a built ${target} addon. Refusing to ship it.`)
}
copyFileSync(partial, finalPrebuilt)
rmSync(partial, { force: true })
mkdirSync(dirname(stampFile), { recursive: true })
writeFileSync(stampFile, `${inputHash}\n`, 'utf8')
console.log(`ocr-core: wrote native/ocr-core/prebuilt/${prebuiltFileName(target)}`)
