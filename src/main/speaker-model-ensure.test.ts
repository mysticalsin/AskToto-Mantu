import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  app: { isPackaged: false, getPath: vi.fn(() => '/tmp') },
  net: { fetch: vi.fn() }
}))
vi.mock('electron', () => electron)
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

import {
  SPEAKER_MODEL_BYTES,
  SPEAKER_MODEL_SHA256,
  SPEAKER_MODEL_URL,
  ensureSpeakerEmbeddingModel,
  resolveSpeakerModelPath
} from './speaker-model-ensure'

function streamFromChunks(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    }
  })
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'speaker-model-ensure-'))
  electron.app.getPath.mockReturnValue(dir)
  electron.net.fetch.mockReset()
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('resolveSpeakerModelPath', () => {
  it('prefers bundled resources/models/speaker/embedding.onnx and falls back to userData copy', () => {
    const bundled = join(dir, 'resources', 'models', 'speaker', 'embedding.onnx')
    const userCopy = join(dir, 'userData', 'models', 'speaker', 'embedding.onnx')

    expect(resolveSpeakerModelPath(bundled, userCopy)).toBe(bundled)

    mkdirSync(dirname(userCopy), { recursive: true })
    writeFileSync(userCopy, 'cached')
    expect(resolveSpeakerModelPath(bundled, userCopy)).toBe(userCopy)

    mkdirSync(dirname(bundled), { recursive: true })
    writeFileSync(bundled, 'bundled')
    expect(resolveSpeakerModelPath(bundled, userCopy)).toBe(bundled)
  })
})

describe('ensureSpeakerEmbeddingModel', () => {
  it('pins the exact reviewed Hugging Face CAM++ URL, byte count, and SHA-256', () => {
    expect(SPEAKER_MODEL_URL).toBe(
      'https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/7829dca2f727a909e19d85983779c16db91a8f98/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx'
    )
    expect(SPEAKER_MODEL_BYTES).toBe(29596979)
    expect(SPEAKER_MODEL_SHA256).toBe('98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5')
  })

  it('downloads via net.fetch to .partial, verifies size and sha256, and renames atomically', async () => {
    const payload = Buffer.from('synthetic-cam-plus-plus-model-payload')
    const expectedSha = sha256(payload)
    const bundled = join(dir, 'missing-bundled.onnx')
    const dest = join(dir, 'models', 'speaker', 'embedding.onnx')

    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': String(payload.length) }),
      body: streamFromChunks([payload.subarray(0, 12), payload.subarray(12)])
    })) as unknown as typeof electron.net.fetch

    const result = await ensureSpeakerEmbeddingModel({
      bundledPath: bundled,
      destPath: dest,
      expectedBytes: payload.length,
      expectedSha256: expectedSha,
      headroomBytes: 1024,
      fetchImpl,
      statfsImpl: () => ({ bavail: 10_000, bsize: 4096 })
    })

    expect(result).toEqual({ ok: true, path: dest, source: 'downloaded' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(readFileSync(dest)).toEqual(payload)
    expect(existsSync(`${dest}.partial`)).toBe(false)

    // Subsequent call uses the verified cached file without touching network.
    const second = await ensureSpeakerEmbeddingModel({
      bundledPath: bundled,
      destPath: dest,
      expectedBytes: payload.length,
      expectedSha256: expectedSha,
      fetchImpl,
      statfsImpl: () => ({ bavail: 10_000, bsize: 4096 })
    })
    expect(second).toEqual({ ok: true, path: dest, source: 'cached' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('refuses download before touching network when free disk space is below headroom', async () => {
    const bundled = join(dir, 'missing-bundled.onnx')
    const dest = join(dir, 'models', 'speaker', 'embedding.onnx')
    const fetchImpl = vi.fn() as unknown as typeof electron.net.fetch

    const result = await ensureSpeakerEmbeddingModel({
      bundledPath: bundled,
      destPath: dest,
      expectedBytes: 1_000_000,
      expectedSha256: 'a'.repeat(64),
      headroomBytes: 128 * 1024 * 1024,
      fetchImpl,
      statfsImpl: () => ({ bavail: 10, bsize: 4096 })
    })

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('disk-space')
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(existsSync(dest)).toBe(false)
  })

  it('rejects a SHA-256 mismatch and removes the .partial file without publishing dest', async () => {
    const payload = Buffer.from('tampered-model-bytes')
    const bundled = join(dir, 'missing-bundled.onnx')
    const dest = join(dir, 'models', 'speaker', 'embedding.onnx')

    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': String(payload.length) }),
      body: streamFromChunks([payload])
    })) as unknown as typeof electron.net.fetch

    const result = await ensureSpeakerEmbeddingModel({
      bundledPath: bundled,
      destPath: dest,
      expectedBytes: payload.length,
      expectedSha256: '0'.repeat(64),
      headroomBytes: 1024,
      fetchImpl,
      statfsImpl: () => ({ bavail: 10_000, bsize: 4096 })
    })

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('verify')
    expect(existsSync(dest)).toBe(false)
    expect(existsSync(`${dest}.partial`)).toBe(false)
  })

  it('returns cloud-only without calling fetchImpl when isCloudOnly is true', async () => {
    const bundled = join(dir, 'missing-bundled.onnx')
    const dest = join(dir, 'models', 'speaker', 'embedding.onnx')
    const fetchImpl = vi.fn() as unknown as typeof electron.net.fetch

    const result = await ensureSpeakerEmbeddingModel({
      bundledPath: bundled,
      destPath: dest,
      isCloudOnly: () => true,
      fetchImpl
    })

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('cloud-only')
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(existsSync(dest)).toBe(false)
  })
})
