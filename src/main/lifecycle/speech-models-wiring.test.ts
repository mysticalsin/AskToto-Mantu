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
  library: null as null | { fetchImpl: typeof fetch },
  run: null as null | ((request: { action?: string; id?: string }) => Promise<unknown>)
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/nonexistent/metis-test', getLocale: () => 'en-US' },
  net: { fetch: electron.fetch, request: electron.request }
}))
vi.mock('../speech-model-library', () => ({
  createSpeechModelLibrary: (deps: { fetchImpl: typeof fetch }) => {
    electron.library = deps
    return { list: async () => [], act: async () => undefined, busy: () => false }
  }
}))
vi.mock('../ipc/speech-models-ipc', () => ({
  registerSpeechModelsIpc: (deps: { run: NonNullable<typeof electron.run> }) => {
    electron.run = deps.run
  }
}))
vi.mock('../store', () => ({ getSettings: () => ({}) }))
vi.mock('../speech-downloads-blocked', () => ({
  speechDownloadsBlocked: () => false,
  speechDownloadsBlockedNow: async () => false
}))
vi.mock('../logger', () => ({ mainLog: { info: () => undefined, warn: () => undefined }, auditLog: () => undefined }))
vi.mock('../parakeet', () => ({ parakeetModelReady: async () => false, parakeetRelease: async () => undefined }))
vi.mock('../cohere-device-provisioner', () => ({}))
vi.mock('../whisper-device-provisioner', () => ({}))

import { registerSpeechModels } from './speech-models-wiring'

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
