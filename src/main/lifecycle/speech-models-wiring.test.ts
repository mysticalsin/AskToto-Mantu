import { describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  // Electron's net.fetch cannot hand a redirect back: it throws. The model host answers every file with one.
  fetch: vi.fn(async (_url: string, init?: RequestInit): Promise<Response> => {
    if (init?.redirect === 'manual') throw new Error('Redirect was cancelled')
    return new Response('ok')
  }),
  request: vi.fn(() => {
    const handlers: Record<string, (...args: unknown[]) => void> = {}
    return {
      on: (event: string, handler: (...args: unknown[]) => void) => void (handlers[event] = handler),
      abort: () => undefined,
      end: () => queueMicrotask(() => handlers.redirect?.(302, 'GET', 'https://cdn.example.test/file'))
    }
  }),
  library: null as null | {
    fetchImpl: typeof fetch
    own: (row: { id: string; engine: string; label: string }) => Promise<{ install: () => Promise<unknown> } | null>
  },
  whisper: { status: 'error', available: true, label: 'Whisper Small' },
  cohere: { status: 'idle', available: true },
  canEverRun: vi.fn(async () => true),
  installWhisper: vi.fn(async () => null),
  installCohere: vi.fn(async () => null),
  run: null as null | ((request: { action?: string; id?: string }) => Promise<unknown>),
  settings: {} as { asrEngine?: string; asrLanguage?: string },
  acted: [] as string[],
  tinyAsr: { canRun: true, removed: false },
  present: false,
  loadChecks: [] as string[],
  cards: [] as { id: string; state: string }[],
  installed: false
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/nonexistent/metis-test', getLocale: () => 'en-US' },
  net: { fetch: electron.fetch, request: electron.request }
}))
vi.mock('../speech-model-library', () => ({
  createSpeechModelLibrary: (deps: NonNullable<typeof electron.library>) => {
    electron.library = deps
    return {
      list: async () => electron.cards,
      act: async (action: string, id: string) => void electron.acted.push(`${action} ${id}`),
      present: async () => electron.present,
      finished: async () => undefined,
      busy: () => false
    }
  }
}))
vi.mock('../ipc/speech-models-ipc', () => ({
  registerSpeechModelsIpc: (deps: { run: NonNullable<typeof electron.run> }) => {
    electron.run = deps.run
  }
}))
vi.mock('../store', () => ({ getSettings: () => electron.settings }))
vi.mock('../tiny-asr', () => ({
  TINYASR_MODEL_ID: 'tinyasr-v1',
  tinyAsrCanRun: async () => electron.tinyAsr.canRun,
  tinyAsrUserRemoved: async () => electron.tinyAsr.removed,
  tinyAsrModelTier: (language: string) => ({ root: '/models/tinyasr', baseUrl: language, files: [] }),
  removeTinyAsrModels: async () => undefined,
  onTinyAsrLoadFailure: () => undefined,
  checkTinyAsrLoads: async (language: string) => void electron.loadChecks.push(language),
  installedTinyAsr: async () => (electron.installed ? {} : null)
}))
vi.mock('../speech-downloads-blocked', () => ({
  speechDownloadsBlocked: () => false,
  speechDownloadsBlockedNow: async () => false
}))
vi.mock('../logger', () => ({ mainLog: { info: () => undefined, warn: () => undefined }, auditLog: () => undefined }))
vi.mock('../parakeet', () => ({ parakeetModelReady: async () => false, parakeetRelease: async () => undefined }))
vi.mock('../cohere-device-provisioner', () => ({
  getCohereDeviceState: async () => electron.cohere,
  canEverRunCohere: electron.canEverRun,
  installCohereModel: electron.installCohere,
  stopCohereDownload: async () => undefined
}))
vi.mock('../whisper-device-provisioner', () => ({
  getWhisperDeviceTierState: async () => electron.whisper,
  installRecommendedWhisperTier: electron.installWhisper,
  stopWhisperDownload: () => undefined
}))

import {
  autoInstallTinyAsr,
  fetchChosenSpeechModel,
  registerSpeechModels,
  tinyAsrModelPending
} from './speech-models-wiring'

describe('speech model card downloads', () => {
  it('receives the redirect of the model host instead of failing on it', async () => {
    registerSpeechModels({
      ipcMain: { handle: () => undefined },
      assertMainWindow: () => undefined,
      requireAuth: () => true,
      backup: null
    })
    await electron.run?.({ action: 'download', id: 'whisper-base' })

    const answer = await electron.library?.fetchImpl('https://models.example.test/file', { redirect: 'manual' })

    expect(answer?.status).toBe(302)
    expect(answer?.headers.get('location')).toBe('https://cdn.example.test/file')
  })
})

describe('the models the app fetches by itself', () => {
  const base = { id: 'whisper-base', engine: 'whisper', label: 'Whisper Base' }
  const small = { id: 'whisper-small', engine: 'whisper', label: 'Whisper Small' }
  const cohere = { id: 'cohere-transcribe-2-nano', engine: 'cohere', label: 'Cohere Transcribe 2 Nano' }

  it('are fetched from their card by the installer that fetches them at first start', async () => {
    // The first test of this file built the library.
    const own = electron.library!.own
    await (await own(base))?.install()
    expect(electron.installWhisper).toHaveBeenLastCalledWith({ explicit: false })
    await (await own(cohere))?.install()
    expect(electron.installCohere).toHaveBeenLastCalledWith({ explicit: true })
    await expect(own(small)).resolves.toBeNull()
  })

  it('keeps Cohere with its installer while memory or room is short, with nothing kept yet', async () => {
    const own = electron.library!.own
    electron.cohere = { status: 'unavailable', available: false }
    await expect(own(cohere)).resolves.not.toBeNull()
    // A computer that can never run it keeps the downloader of the card.
    electron.canEverRun.mockResolvedValueOnce(false)
    await expect(own(cohere)).resolves.toBeNull()
  })

  it('never hands Base to an installer busy with another size, and joins the size it is downloading', async () => {
    electron.whisper = { status: 'downloading', available: true, label: 'Whisper Small' }
    await expect(electron.library!.own(base)).resolves.toBeNull()
    await expect(electron.library!.own(small)).resolves.not.toBeNull()
  })
})

describe('TinyASR fetched by itself', () => {
  const run = async (tinyAsr: Partial<typeof electron.tinyAsr> = {}): Promise<string[]> => {
    electron.settings = { asrEngine: 'tinyasr', asrLanguage: 'auto' }
    electron.tinyAsr = { canRun: true, removed: false, ...tinyAsr }
    electron.whisper = { status: 'idle', available: true, label: 'Whisper Base' }
    electron.acted = []
    await autoInstallTinyAsr()
    return electron.acted
  }

  it('downloads its files through the model library, unless the person removed them', async () => {
    expect(await run()).toEqual(['download tinyasr-v1'])
    expect(await run({ removed: true })).toEqual([])
  })

  it('is fetched again when the meeting language changes, and not for another setting', async () => {
    const french = { asrEngine: 'tinyasr', asrLanguage: 'French' }
    electron.settings = french
    electron.tinyAsr = { canRun: true, removed: false }
    electron.acted = []
    fetchChosenSpeechModel(french, french)
    fetchChosenSpeechModel({ asrEngine: 'tinyasr', asrLanguage: 'auto' }, french)
    await vi.waitFor(() => expect(electron.acted).toEqual(['download tinyasr-v1']))
  })

  it('loads its files once they are here, so that a blocked component is known before anyone speaks', async () => {
    electron.present = true
    electron.loadChecks = []
    expect(await run()).toEqual([])
    expect(electron.loadChecks).toEqual(['auto'])
    electron.present = false
  })

  it('downloads Whisper Base instead where TinyASR cannot run', async () => {
    expect(await run({ canRun: false })).toEqual(['download whisper-base'])
  })
})

describe('what the Parakeet backup waits for on a TinyASR computer', () => {
  it('is the TinyASR files, until they are here, removed or not to be had', async () => {
    electron.settings = { asrEngine: 'tinyasr', asrLanguage: 'auto' }
    electron.tinyAsr = { canRun: true, removed: false }
    electron.installed = false
    electron.cards = [{ id: 'tinyasr-v1', state: 'downloading' }]
    expect(await tinyAsrModelPending()).toBe(true)
    electron.cards = [{ id: 'tinyasr-v1', state: 'failed' }]
    expect(await tinyAsrModelPending()).toBe(false)
    electron.installed = true
    expect(await tinyAsrModelPending()).toBe(false)
    electron.installed = false
    electron.tinyAsr = { canRun: true, removed: true }
    expect(await tinyAsrModelPending()).toBe(false)
    electron.tinyAsr = { canRun: false, removed: false }
    expect(await tinyAsrModelPending()).toBeNull()
  })
})
