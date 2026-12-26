import { assertMachOArchitectures } from './macho-architecture.mjs'

/** Targets the Rust OCR crate builds. The addon name is ocr-core.<target>.node. */
export const OCR_RUST_TARGETS = ['darwin-arm64', 'darwin-x64', 'win32-x64']

const TRIPLES = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'win32-x64': 'x86_64-pc-windows-msvc'
}

const PE32_PLUS = 0x20b
const PE_AMD64 = 0x8664
/** Smaller than this is a header stub, not a built addon. The shipped addon is hundreds of kilobytes. */
export const MIN_OCR_ADDON_BYTES = 8192

export function cargoTriple(target) {
  return TRIPLES[target] ?? null
}

/** Exact cargo invocation. The build script adds --offline unless CI passes --online. */
export function ocrBuildCommand(target) {
  const triple = cargoTriple(target)
  if (!triple) return null
  return `cargo build --release --target ${triple} --manifest-path native/ocr-core/Cargo.toml`
}

export function prebuiltFileName(target) {
  return `ocr-core.${target}.node`
}

export function prebuiltRelative(target) {
  return `native/ocr-core/prebuilt/${prebuiltFileName(target)}`
}

/**
 * True when the bytes are a built addon for this target.
 * A fat Mach-O, an empty file, or the other architecture is not shipped.
 */
export function addonMatchesTarget(bytes, target) {
  if (!Buffer.isBuffer(bytes) || bytes.byteLength < 8) return false
  if (target === 'darwin-arm64' || target === 'darwin-x64') {
    const arch = target === 'darwin-arm64' ? 'arm64' : 'x64'
    try {
      assertMachOArchitectures(bytes, [arch], 'ocr-core')
      return true
    } catch {
      return false
    }
  }
  if (target === 'win32-x64') return peMachine(bytes) === PE_AMD64
  return false
}

function peMachine(bytes) {
  if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return null
  const lfanew = bytes.readUInt32LE(0x3c)
  if (lfanew < 0x40 || lfanew + 26 > bytes.length) return null
  if (bytes.toString('ascii', lfanew, lfanew + 4) !== 'PE\0\0') return null
  if (bytes.readUInt16LE(lfanew + 24) !== PE32_PLUS) return null
  return bytes.readUInt16LE(lfanew + 4)
}

/**
 * Copy the addon only when it is a regular file of a built binary for this target.
 * Anything else fails the package. The message names the cargo command and no URL.
 */
export function stageOcrAddon(target, probe) {
  const command = ocrBuildCommand(target)
  if (!command) return { action: 'fail', message: `unsupported OCR target ${target}` }
  const file = prebuiltFileName(target)
  const present =
    Boolean(probe?.isFile) &&
    !probe.isSymbolicLink &&
    Number.isFinite(probe.size) &&
    probe.size > 0 &&
    Buffer.isBuffer(probe.bytes) &&
    probe.bytes.byteLength > 0
  if (!present) {
    return {
      action: 'fail',
      message: `required OCR addon is missing: ${file}. Build it with: ${command}`
    }
  }
  const built =
    probe.bytes.byteLength >= MIN_OCR_ADDON_BYTES &&
    probe.size >= MIN_OCR_ADDON_BYTES &&
    addonMatchesTarget(probe.bytes, target)
  if (!built) {
    return {
      action: 'fail',
      message: `OCR addon ${file} is not a built ${target} binary. Refusing to ship it. Build it with: ${command}`
    }
  }
  return { action: 'copy', message: '' }
}
