/** Find the Parakeet pack the product decodes with. The report stores a label, not a path. */

import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

const FILES = ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']
const PACK = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8'

export function filesReady(dir) {
  return typeof dir === 'string' && dir.length > 0 && FILES.every((name) => existsSync(join(dir, name)))
}

export function modelLabel(dir) {
  const parts = String(dir).split(/[/\\]/).filter(Boolean)
  const named = parts.find((part) => part.startsWith('asr.') || part.startsWith('sherpa-onnx'))
  return named || parts[parts.length - 1] || 'parakeet'
}

function walk(start) {
  const found = []
  let dir = start
  for (let i = 0; i < 8; i += 1) {
    found.push(join(dir, 'resources/asr', PACK))
    found.push(join(dir, 'demo-profile/userdata/speech-packs/asr.parakeet-tdt-0.6b-v3-int8/1'))
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return found
}

/** Env override, then the bundled resources dir, then a speech pack beside the checkout. */
export function resolveModelDir(repoRoot, env = process.env) {
  const fromEnv = (env.ASKTOTO_ASR_MODEL_DIR || env.METIS_PERF_MODEL_DIR || '').trim()
  const candidates = [fromEnv, ...walk(repoRoot)].filter(Boolean)
  for (const dir of candidates) {
    if (filesReady(dir)) return dir
  }
  throw new Error(
    'Parakeet model files are missing. Set ASKTOTO_ASR_MODEL_DIR to the pack with encoder, decoder, joiner, and tokens.'
  )
}
