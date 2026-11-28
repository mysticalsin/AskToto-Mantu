import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SPEAKER_MODEL_SHA256,
  SPEAKER_MODEL_URL,
  SpeakerModelChecksumError,
  ensurePinnedSpeakerModel,
  fileMatchesSpeakerPin,
  speakerPrepareRetryAt,
  resetSpeakerModelEnsureState,
  resolveVerifiedSpeakerModel,
  type SpeakerModelFetch
} from './speaker-model'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'speaker-model-'))
  resetSpeakerModelEnsureState()
})
afterEach(() => {
  resetSpeakerModelEnsureState()
  rmSync(dir, { recursive: true, force: true })
})

function locations() {
  return {
    bundled: join(dir, 'bundled', 'embedding.onnx'),
    userData: join(dir, 'user', 'models', 'speaker', 'embedding.onnx')
  }
}

describe('speaker prepare retry', () => {
  it('does not retry a checksum miss, and retries other failures', () => {
    expect(speakerPrepareRetryAt(new SpeakerModelChecksumError('abc'), 1_000)).toBe(Number.POSITIVE_INFINITY)
    expect(speakerPrepareRetryAt(new Error('network'), 1_000)).toBe(31_000)
  })
})

describe('spoken model pin', () => {
  it('uses the same URL and checksum the packaging script and runtime manifest pin', () => {
    const script = readFileSync(join(__dirname, '../../scripts/fetch-speaker-model.mjs'), 'utf8')
    expect(script).toContain(SPEAKER_MODEL_URL)
    expect(script).toContain(SPEAKER_MODEL_SHA256)
    const manifest = JSON.parse(readFileSync(join(__dirname, '../../resources/runtime-assets-manifest.json'), 'utf8')) as {
      assets: Record<string, { sha256: string }>
    }
    expect(manifest.assets['resources/models/speaker/embedding.onnx']?.sha256).toBe(SPEAKER_MODEL_SHA256)
  })
})

describe('resolveVerifiedSpeakerModel', () => {
  it('prefers a checksum-matching bundled file over userData and does not accept a mismatch', () => {
    const locs = locations()
    mkdirSync(join(dir, 'user', 'models', 'speaker'), { recursive: true })
    writeFileSync(locs.userData, 'user-copy')
    expect(fileMatchesSpeakerPin(locs.userData)).toBe(false)
    expect(resolveVerifiedSpeakerModel(locs)).toBeNull()
    const verify = (path: string) => path === locs.bundled
    expect(resolveVerifiedSpeakerModel(locs, verify)).toBe(locs.bundled)
    expect(resolveVerifiedSpeakerModel(locs, (path) => path === locs.userData)).toBe(locs.userData)
  })
})

describe('ensurePinnedSpeakerModel', () => {
  it('does not download when the bundled file already verifies', async () => {
    const locs = locations()
    const fetchImpl = vi.fn<SpeakerModelFetch>()
    const path = await ensurePinnedSpeakerModel(locs, {
      fetchImpl,
      verify: (candidate) => candidate === locs.bundled
    })
    expect(path).toBe(locs.bundled)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('refuses a checksum mismatch and does not install the file', async () => {
    const locs = locations()
    const fetchImpl = vi.fn<SpeakerModelFetch>(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      arrayBuffer: async () => Uint8Array.from([1, 2, 3, 4]).buffer
    }))
    await expect(ensurePinnedSpeakerModel(locs, { fetchImpl })).rejects.toBeInstanceOf(SpeakerModelChecksumError)
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(readdirSync(dir)).not.toContain('user')
    await expect(ensurePinnedSpeakerModel(locs, { fetchImpl })).rejects.toBeInstanceOf(SpeakerModelChecksumError)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})
