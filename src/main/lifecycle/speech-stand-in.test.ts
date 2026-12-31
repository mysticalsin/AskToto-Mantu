import { beforeEach, describe, expect, it, vi } from 'vitest'

const pc = vi.hoisted(() => ({
  engine: 'whisper',
  language: 'auto',
  cores: 2,
  gib: 4,
  parakeet: false,
  cohere: null as null | { files: string },
  whisper: null as null | { files: string },
  policy: null as string | null,
  tinyAsr: null as null | object,
  decoded: [] as Array<{ by: string; language?: string }>
}))

vi.mock('node:os', () => ({
  cpus: () => Array.from({ length: pc.cores }, () => ({})),
  totalmem: () => pc.gib * 1024 ** 3
}))
vi.mock('electron', () => ({ app: { getLocale: () => 'en-US' } }))
vi.mock('../store', () => ({
  getSettings: () => ({ asrEngine: pc.engine, asrLanguage: pc.language }),
  getAdminLocalSpeechPackPolicy: () => pc.policy
}))
vi.mock('../tiny-asr', () => ({
  installedTinyAsr: async () => pc.tinyAsr,
  tinyAsrTranscribe: async (_s: unknown, options?: { language?: string }) => {
    pc.decoded.push({ by: 'tinyasr', language: options?.language })
    return 'tinyasr'
  }
}))
vi.mock('../cohere-device-provisioner', () => ({ bestInstalledCohereTier: async () => pc.cohere }))
vi.mock('../whisper-device-provisioner', () => ({ bestInstalledWhisperTier: async () => pc.whisper }))
vi.mock('../parakeet', () => {
  const decode = (by: string) => async (_s: unknown, a?: { language?: string }, b?: { language?: string }) => {
    pc.decoded.push({ by, language: (by === 'parakeet' ? a : b)?.language })
    return by
  }
  return {
    parakeetModelReady: async () => pc.parakeet,
    ensureParakeetModel: async () => {
      pc.decoded.push({ by: 'parakeet-ensure' })
    },
    parakeetTranscribe: decode('parakeet'),
    whisperSherpaTranscribe: decode('whisper'),
    cohereSherpaTranscribe: decode('cohere')
  }
})

import { ensureMeetingSpeech, meetingSpeechReady, transcribeMeetingSpeech } from './speech-stand-in'

const audio = new Float32Array(16)

describe('the meeting that cloud speech dropped', () => {
  beforeEach(() => {
    Object.assign(pc, { engine: 'whisper', language: 'auto', cores: 2, gib: 4, parakeet: false, policy: null })
    pc.cohere = null
    pc.tinyAsr = null
    pc.whisper = { files: 'base' }
    pc.decoded = []
  })

  it('is decoded on a weak PC by the model that PC has, with no Parakeet download', async () => {
    expect(await meetingSpeechReady()).toBe(true)
    await ensureMeetingSpeech()
    expect(await transcribeMeetingSpeech(audio, { language: 'fr' })).toBe('whisper')
    // 'fr' here may come from the computer's locale alone, so Whisper detects for itself.
    expect(pc.decoded).toEqual([{ by: 'whisper', language: undefined }])
  })

  it('uses Cohere where it loads, and Whisper where it cannot', async () => {
    Object.assign(pc, { engine: 'cohere', cores: 4, gib: 8, language: 'French' })
    pc.cohere = { files: 'nano' }
    expect(await transcribeMeetingSpeech(audio)).toBe('cohere')
    pc.cohere = null
    expect(await transcribeMeetingSpeech(audio)).toBe('whisper')
  })

  it('uses TinyASR where it can run, and Whisper where it cannot', async () => {
    Object.assign(pc, { engine: 'tinyasr', language: 'French' })
    pc.tinyAsr = {}
    expect(await transcribeMeetingSpeech(audio)).toBe('tinyasr')
    pc.tinyAsr = null
    expect(await transcribeMeetingSpeech(audio)).toBe('whisper')
  })

  it.each([
    ['Parakeet is already on the PC', { parakeet: true }],
    ['the PC is not weak', { cores: 12, gib: 32 }],
    ['Parakeet is the selected engine', { engine: 'parakeet' }],
    ['the organization blocked on-device speech', { policy: 'blocked' }]
  ])('stays with Parakeet when %s', async (_name, change) => {
    Object.assign(pc, change)
    await transcribeMeetingSpeech(audio)
    expect(pc.decoded.map((entry) => entry.by)).toEqual(['parakeet'])
  })
})
