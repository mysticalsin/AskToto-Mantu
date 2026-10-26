/**
 * asr-pins.mjs — the commit-pinned download plan for scripts/fetch-models.mjs.
 *
 * Sources: resources/asr-source-pins.json (immutable revisions) and resources/runtime-assets-manifest.json
 * (per-file bytes + sha256, the single source of truth). Nothing here is a mutable ref: a revision that is not
 * a 40-hex commit, or a file with no recorded pin, is refused before any network call.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const COMMIT_RE = /^[0-9a-f]{40}$/
const SHA256_RE = /^[0-9a-f]{64}$/
const PARAKEET_SMOKE_WAVS = ['en.wav', 'fr.wav', 'es.wav', 'de.wav']
const PARAKEET_MODEL_FILES = ['decoder.int8.onnx', 'encoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']

function readJson(root, rel) {
  return JSON.parse(readFileSync(join(root, rel), 'utf8'))
}

export function loadAsrPins(root = REPO_ROOT) {
  return {
    sources: readJson(root, 'resources/asr-source-pins.json'),
    assets: readJson(root, 'resources/runtime-assets-manifest.json').assets
  }
}

/** Throws unless the URL names a 40-hex commit (never main/master/a branch). */
export function assertImmutableHfUrl(url) {
  const m = /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/([^/]+)\/.+$/.exec(url)
  if (!m || !COMMIT_RE.test(m[1])) throw new Error(`refusing mutable or unrecognised model URL: ${url}`)
}

function hfUrl(repo, revision, file) {
  if (!COMMIT_RE.test(revision || '')) throw new Error(`refusing mutable revision for ${repo}: ${revision}`)
  const url = `https://huggingface.co/${repo}/resolve/${revision}/${file}`
  assertImmutableHfUrl(url)
  return url
}

function pinFromAssets(assets, destDir, file) {
  const key = `${destDir}/${file}`
  const pin = assets[key]
  if (!pin || !Number.isInteger(pin.bytes) || pin.bytes <= 0 || !SHA256_RE.test(pin.sha256 || '')) {
    throw new Error(`no sha256/size pin in runtime-assets-manifest.json for ${key}`)
  }
  return { bytes: pin.bytes, sha256: pin.sha256 }
}

/**
 * @param {string} repoDir
 * @param {string} repo
 * @param {string} revision
 * @param {string} destDir
 * @param {string[]} files
 * @param {(file: string) => { bytes: number, sha256: string }} pinOf
 * @returns {{ url: string, dest: string, bytes: number, sha256: string }[]}
 */
function entries(repoDir, repo, revision, destDir, files, pinOf) {
  return files.map((file) => {
    const pin = pinOf(file)
    return {
      url: hfUrl(repo, revision, file),
      dest: join(repoDir, ...destDir.split('/'), ...file.split('/')),
      ...pin
    }
  })
}

/** Whisper-base: every file in the runtime manifest under its destDir. */
export function whisperBasePlan(pins = loadAsrPins(), repoDir = REPO_ROOT) {
  const { whisperBase: w } = pins.sources
  const prefix = `${w.destDir}/`
  const files = Object.keys(pins.assets)
    .filter((k) => k.startsWith(prefix))
    .map((k) => k.slice(prefix.length))
  if (!files.length) throw new Error('runtime-assets-manifest.json lists no whisper-base files')
  return entries(repoDir, w.repo, w.revision, w.destDir, files, (f) => pinFromAssets(pins.assets, w.destDir, f))
}

/** Parakeet: the four model files plus smoke WAVs, each pinned in the runtime manifest. */
export function parakeetPlan(pins = loadAsrPins(), repoDir = REPO_ROOT) {
  const { parakeet: p } = pins.sources
  const files = [...PARAKEET_MODEL_FILES, ...PARAKEET_SMOKE_WAVS.map((n) => `test_wavs/${n}`)]
  return entries(repoDir, p.repo, p.revision, p.destDir, files, (f) => pinFromAssets(pins.assets, p.destDir, f))
}

/** Optional WebGPU large-v3-turbo tier: carries its own per-file pins. */
export function whisperLargeV3TurboPlan(pins = loadAsrPins(), repoDir = REPO_ROOT) {
  const { whisperLargeV3Turbo: t } = pins.sources
  const byPath = new Map(t.files.map((f) => [f.path, f]))
  return entries(repoDir, t.repo, t.revision, t.destDir, [...byPath.keys()], (f) => {
    const { bytes, sha256 } = byPath.get(f)
    if (!Number.isInteger(bytes) || bytes <= 0 || !SHA256_RE.test(sha256 || '')) {
      throw new Error(`invalid pin for ${t.repo}/${f}`)
    }
    return { bytes, sha256 }
  })
}
