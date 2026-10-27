import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The lean installer carries exactly one on-device speech runtime (LS-2): the generic `sherpa-onnx-node` loader, the
 * single `sherpa-onnx-<platform>-<arch>` native package of its own target, and the Parakeet host entry. No model
 * weights ship; the pinned model files download after install. Everything else stays forbidden.
 */
const SHERPA_NATIVE = {
  darwin: [
    'libonnxruntime.1.24.4.dylib',
    'libonnxruntime.dylib',
    'libsherpa-onnx-c-api.dylib',
    'libsherpa-onnx-cxx-api.dylib',
    'sherpa-onnx.node'
  ],
  win32: [
    'onnxruntime.dll',
    'onnxruntime_providers_shared.dll',
    'sherpa-onnx-c-api.dll',
    'sherpa-onnx-cxx-api.dll',
    'sherpa-onnx.node'
  ]
}

export const LEAN_SHERPA_GENERIC_PACKAGE = 'sherpa-onnx-node'
export const LEAN_SHERPA_GENERIC_FILES = [
  'addon-static-import.js',
  'addon.js',
  'audio-tagg.js',
  'keyword-spotter.js',
  'non-streaming-asr.js',
  'non-streaming-speaker-diarization.js',
  'non-streaming-speech-denoiser.js',
  'non-streaming-tts.js',
  'online-speech-denoiser.js',
  'package.json',
  'punctuation.js',
  'resampler.js',
  'sherpa-onnx.js',
  'speaker-identification.js',
  'spoken-language-identification.js',
  'streaming-asr.js',
  'types.js',
  'vad.js'
]
/** Every sherpa-onnx platform package npm can offer; a lean build excludes all but its own target. */
export const KNOWN_SHERPA_PLATFORM_PACKAGES = [
  'sherpa-onnx-darwin-arm64',
  'sherpa-onnx-darwin-x64',
  'sherpa-onnx-linux-arm64',
  'sherpa-onnx-linux-x64',
  'sherpa-onnx-win-ia32',
  'sherpa-onnx-win-x64'
]
/** Files electron-builder may drop or keep without changing what loads. */
const OPTIONAL_FILES = new Set(['README.md'])

/** The lean target: macOS arm64/x64 or Windows x64 only. Returns null for anything else. */
export function leanSherpaTarget(platform, arch) {
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) return { platform, arch }
  if (platform === 'win32' && arch === 'x64') return { platform, arch }
  return null
}

export function leanSherpaPlatformPackage(platform, arch) {
  const target = leanSherpaTarget(platform, arch)
  if (!target) throw new Error(`No lean sherpa runtime exists for ${platform}/${arch}`)
  return `sherpa-onnx-${platform === 'win32' ? 'win' : 'darwin'}-${arch}`
}

export function leanSherpaNativeFiles(platform) {
  const files = SHERPA_NATIVE[platform]
  if (!files) throw new Error(`No lean sherpa runtime exists for ${platform}`)
  return files
}

/** electron-builder negations that keep the target's two sherpa packages and drop every foreign platform package. */
export function leanSherpaForeignExcludes(platform, arch) {
  const keep = leanSherpaPlatformPackage(platform, arch)
  return KNOWN_SHERPA_PLATFORM_PACKAGES.filter((name) => name !== keep).map((name) => `!node_modules/${name}{,/**/*}`)
}

function listFiles(directory) {
  const files = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isSymbolicLink()) throw new Error(`Lean sherpa runtime contains a symbolic link: ${path}`)
    if (!entry.isFile()) throw new Error(`Lean sherpa runtime contains a non-file entry: ${path}`)
    files.push(entry.name)
  }
  return files.sort()
}

function requireExactFiles(directory, expected, label) {
  let stat
  try {
    stat = lstatSync(directory)
  } catch {
    throw new Error(`Lean package is missing the ${label} runtime: ${directory}`)
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${label} must be a real directory: ${directory}`)
  const actual = listFiles(directory).filter((name) => !OPTIONAL_FILES.has(name))
  const want = [...expected].sort()
  if (actual.length !== want.length || actual.some((name, index) => name !== want[index])) {
    throw new Error(
      `${label} file list differs from the reviewed list. expected=${want.join(',')} actual=${actual.join(',')}`
    )
  }
}

/**
 * Asserts that the unpacked `node_modules` of a lean package holds exactly the generic loader and the target's
 * native package, with exactly the reviewed files, and no other `sherpa-onnx-*` directory.
 */
export function assertLeanSherpaRuntime(unpackedModules, platform, arch) {
  const nativePackage = leanSherpaPlatformPackage(platform, arch)
  requireExactFiles(
    join(unpackedModules, LEAN_SHERPA_GENERIC_PACKAGE),
    LEAN_SHERPA_GENERIC_FILES,
    LEAN_SHERPA_GENERIC_PACKAGE
  )
  requireExactFiles(
    join(unpackedModules, nativePackage),
    ['index.js', 'package.json', ...leanSherpaNativeFiles(platform)],
    nativePackage
  )
  const present = readdirSync(unpackedModules).filter(
    (name) => name.startsWith('sherpa-onnx-') && name !== LEAN_SHERPA_GENERIC_PACKAGE
  )
  if (present.length !== 1 || present[0] !== nativePackage) {
    throw new Error(`Lean package must carry only ${nativePackage}; found ${present.join(',') || 'none'}`)
  }
}
