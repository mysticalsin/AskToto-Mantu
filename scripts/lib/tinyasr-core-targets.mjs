import { addonMatchesTarget, cargoTriple, MIN_OCR_ADDON_BYTES } from './ocr-core-targets.mjs'

/** Targets the TinyASR speech addon is built for: the same three as the OCR addon. */
export const TINYASR_RUST_TARGETS = ['darwin-arm64', 'darwin-x64', 'win32-x64']

export function tinyAsrPrebuiltFileName(target) {
  return `tinyasr-core.${target}.node`
}

export function tinyAsrPrebuiltRelative(target) {
  return `native/tinyasr-core/prebuilt/${tinyAsrPrebuiltFileName(target)}`
}

/** The command a failed stage names. */
export function tinyAsrBuildCommand(target) {
  return cargoTriple(target) ? `node scripts/build-tinyasr-core.mjs --target ${target} --online` : null
}

/** Copy the addon only when it is a regular file of a built binary for this target. Anything else fails the package. */
export function stageTinyAsrAddon(target, probe) {
  const command = tinyAsrBuildCommand(target)
  if (!command) return { action: 'fail', message: `unsupported TinyASR target ${target}` }
  const file = tinyAsrPrebuiltFileName(target)
  const present =
    Boolean(probe?.isFile) &&
    !probe.isSymbolicLink &&
    Number.isFinite(probe.size) &&
    probe.size > 0 &&
    Buffer.isBuffer(probe.bytes) &&
    probe.bytes.byteLength > 0
  if (!present) {
    return { action: 'fail', message: `required TinyASR addon is missing: ${file}. Build it with: ${command}` }
  }
  const built =
    probe.bytes.byteLength >= MIN_OCR_ADDON_BYTES &&
    probe.size >= MIN_OCR_ADDON_BYTES &&
    addonMatchesTarget(probe.bytes, target)
  if (!built) {
    return {
      action: 'fail',
      message: `TinyASR addon ${file} is not a built ${target} binary. Refusing to ship it. Build it with: ${command}`
    }
  }
  return { action: 'copy', message: '' }
}
