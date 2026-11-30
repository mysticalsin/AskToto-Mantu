#!/usr/bin/env node
// Provision the Silero VAD v5 ONNX model (~629 KB, MIT, snakers4/silero-vad), redistributed by
// sherpa-onnx's asr-models release. Checksum- and size-pinned like fetch-speaker-model.mjs;
// resources/models/** already ships via extraResources on macOS and Windows.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const SILERO_VAD_URL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx'
export const SILERO_VAD_BYTES = 643_854
export const SILERO_VAD_SHA256 = '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(repoRoot, 'resources', 'models', 'vad')
const outFile = join(outDir, 'silero_vad.onnx')

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

export function verifySileroVadBuffer(buf) {
  if (buf.length !== SILERO_VAD_BYTES) {
    return { ok: false, reason: `size mismatch: expected ${SILERO_VAD_BYTES}, got ${buf.length}` }
  }
  const digest = sha256(buf)
  if (digest !== SILERO_VAD_SHA256) {
    return { ok: false, reason: `checksum mismatch: expected ${SILERO_VAD_SHA256}, got ${digest}` }
  }
  return { ok: true, reason: 'verified' }
}

async function main() {
  if (existsSync(outFile) && verifySileroVadBuffer(readFileSync(outFile)).ok) {
    console.log('[fetch-silero-vad] silero_vad.onnx present and checksum-verified — skipped')
    return
  }

  console.log('[fetch-silero-vad] downloading Silero VAD v5 ONNX model (~629 KB)…')
  const res = await fetch(SILERO_VAD_URL, { redirect: 'follow' })
  if (!res.ok) {
    console.error(`[fetch-silero-vad] download failed: HTTP ${res.status}`)
    process.exit(1)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  const check = verifySileroVadBuffer(buf)
  if (!check.ok) {
    console.error(`[fetch-silero-vad] ${check.reason} — refusing to install`)
    process.exit(1)
  }
  mkdirSync(outDir, { recursive: true })
  const tmp = `${outFile}.tmp`
  writeFileSync(tmp, buf)
  renameSync(tmp, outFile)
  console.log(`[fetch-silero-vad] installed ${outFile} (${(buf.length / 1024).toFixed(1)} KB)`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main()
}
