import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn()
}))
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  existsSync: () => true
}))
vi.mock('node:fs/promises', () => ({ access: vi.fn(async () => undefined) }))

const client = vi.hoisted(() => ({
  analyzeSpeakerWindow: vi.fn(),
  computeSpeakerEmbedding: vi.fn(),
  speakerEmbeddingAvailable: vi.fn()
}))
vi.mock('./speaker-embedding-client', () => client)

import { createSpeakerId } from './speaker-id'
import { SpeakerHelperLostError } from './speaker-embedding-protocol'

function embedding(axis: number): Float32Array {
  const v = new Float32Array(8)
  v[axis] = 1
  v[7] = 0.1
  return v
}

const window = (): Float32Array => new Float32Array(16_000 * 4).fill(0.5)

function makeId() {
  const dir = mkdtempSync(join(tmpdir(), 'speaker-id-latch-'))
  const id = createSpeakerId({
    storePath: () => join(dir, 'voiceprints.json'),
    ownerVoiceConsented: () => true,
    modelSha: async () => 'a'.repeat(64)
  })
  return { id, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

beforeEach(() => {
  client.analyzeSpeakerWindow.mockReset()
  client.computeSpeakerEmbedding.mockReset().mockResolvedValue(embedding(0))
})

describe('the default extractor after the helper is lost', () => {
  it('stops sending window analysis for the rest of the session after one timeout', async () => {
    client.analyzeSpeakerWindow.mockRejectedValue(new SpeakerHelperLostError('Speaker embedding diarize timed out.'))
    const { id, cleanup } = makeId()
    try {
      expect(await id.labelWindow(window())).toMatchObject({ name: 'Speaker 1' })
      expect(await id.labelWindow(window())).toMatchObject({ name: 'Speaker 1' })
      expect(await id.labelWindow(window())).toMatchObject({ name: 'Speaker 1' })
      expect(client.analyzeSpeakerWindow).toHaveBeenCalledTimes(1)
      expect(client.computeSpeakerEmbedding).toHaveBeenCalledTimes(3)
    } finally {
      cleanup()
    }
  })

  it('tries window analysis again when the next meeting starts', async () => {
    client.analyzeSpeakerWindow.mockRejectedValue(new SpeakerHelperLostError('Speaker embedding diarize timed out.'))
    const { id, cleanup } = makeId()
    try {
      id.createSession('live:1')
      await id.labelSessionWindow('live:1', window(), 'live')
      await id.labelSessionWindow('live:1', window(), 'live')
      expect(client.analyzeSpeakerWindow).toHaveBeenCalledTimes(1)
      id.createSession('live:2')
      await id.labelSessionWindow('live:2', window(), 'live')
      expect(client.analyzeSpeakerWindow).toHaveBeenCalledTimes(2)
    } finally {
      cleanup()
    }
  })

  it('keeps analysing after a failure that does not mean the helper is lost', async () => {
    client.analyzeSpeakerWindow.mockRejectedValue(new Error('Speaker segmentation returned no segments.'))
    const { id, cleanup } = makeId()
    try {
      await id.labelWindow(window())
      await id.labelWindow(window())
      expect(client.analyzeSpeakerWindow).toHaveBeenCalledTimes(2)
    } finally {
      cleanup()
    }
  })
})
