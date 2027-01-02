import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DictationCaptureHost } from '../features/dictation'
import { readModuleSource } from '../../test-helpers/module-source'
import type { VoiceActionsRuntimeDeps } from './voice-actions-runtime'

const seen = vi.hoisted(() => ({
  deps: null as VoiceActionsRuntimeDeps | null,
  platforms: [] as unknown[],
  dictionarySubscribers: 0
}))
const hostFor = vi.hoisted(() => ({ host: { tag: 'standalone' } as unknown as DictationCaptureHost | null }))
const heldTurn = vi.hoisted(() => ({ usesParakeet: true }))
const chromeState = vi.hoisted(() => ({
  minimized: false,
  islandResting: false,
  pinned: false,
  settingsSurfaceOpen: false,
  parkLatched: false
}))

vi.mock('../features/overlay-state/overlay-state', () => ({
  readOverlayChrome: () => ({ ...chromeState })
}))
vi.mock('./voice-actions-runtime', () => ({
  createVoiceActionsRuntime: (deps: VoiceActionsRuntimeDeps) => {
    seen.deps = deps
    return {}
  },
  createCommandMicAvailability: () => ({ ok: true })
}))
vi.mock('../features/dictation-capture', () => ({
  createStandaloneDictationCapture: (platform: unknown) => {
    seen.platforms.push(platform)
    return hostFor.host
  },
  standaloneTurnUsesParakeet: async () => heldTurn.usesParakeet,
  createDictationRefiner: () => (text: string) => `refined:${text}`,
  createDictationRescue: () => ({ copy: () => true }),
  // The share is a stand-in with distinct faces, so a test can tell which one each session was given.
  shareCaptureHost: (host: unknown) => ({ dictation: host, voice: { face: 'voice', of: host } })
}))
vi.mock('../features/dictation', () => ({
  currentDictationMemory: () => null,
  onDictionaryChanged: () => {
    seen.dictionarySubscribers += 1
    return () => undefined
  }
}))

import { createVoiceActionsRuntime } from './voice-actions-wiring'

const base = { qaIdentity: true } as unknown as VoiceActionsRuntimeDeps

beforeEach(() => {
  seen.deps = null
  seen.platforms.length = 0
  seen.dictionarySubscribers = 0
  chromeState.minimized = false
  chromeState.islandResting = false
  chromeState.pinned = false
  chromeState.settingsSurfaceOpen = false
  chromeState.parkLatched = false
  hostFor.host = { tag: 'standalone' } as unknown as DictationCaptureHost
})

describe('production wiring of voice actions', () => {
  it('gives dictation the standalone capture and the wording repair', () => {
    createVoiceActionsRuntime(base)
    expect(seen.dictionarySubscribers).toBe(1)
    expect(seen.deps?.dictation?.capture).toBe(hostFor.host)
    expect(seen.deps?.dictation?.refine?.('x')).toBe('refined:x')
    expect(seen.deps?.dictation?.rescue?.copy('x')).toBe(true)
  })

  it('gives hold-to-talk the voice face of the same standalone host, so one window serves both', () => {
    createVoiceActionsRuntime(base)
    expect(seen.deps?.voice?.capture).toEqual({ face: 'voice', of: hostFor.host })
    expect(seen.deps?.dictation?.capture).toBe(hostFor.host)
  })

  it('loads Parakeet for a held turn only where Parakeet does the turn', async () => {
    const ensure = vi.fn(async () => undefined)
    const parakeet = { refreshPresence: async () => true, ensure, release: async () => undefined }
    createVoiceActionsRuntime({ ...base, parakeet })
    heldTurn.usesParakeet = false
    await seen.deps?.parakeet.ensure()
    expect(ensure).not.toHaveBeenCalled()
    heldTurn.usesParakeet = true
    await seen.deps?.parakeet.ensure()
    expect(ensure).toHaveBeenCalledOnce()

    // Without a window of its own the turn is decoded elsewhere, and nothing changes.
    hostFor.host = null
    createVoiceActionsRuntime({ ...base, parakeet })
    expect(seen.deps?.parakeet).toBe(parakeet)
  })

  it('leaves hold-to-talk on the renderer where there is no standalone host, or the caller brought its own dictation host', () => {
    hostFor.host = null
    createVoiceActionsRuntime(base)
    expect(seen.deps?.voice?.capture).toBeUndefined()
    hostFor.host = { tag: 'standalone' } as unknown as DictationCaptureHost
    createVoiceActionsRuntime({ ...base, dictation: { capture: { tag: 'own' } as unknown as DictationCaptureHost } })
    expect(seen.deps?.voice?.capture).toBeUndefined()
  })

  it('keeps a voice capture the caller chose', () => {
    const own = { tag: 'voice-own' } as unknown as DictationCaptureHost
    createVoiceActionsRuntime({ ...base, voice: { capture: own } })
    expect(seen.deps?.voice?.capture).toBe(own)
  })

  it('keeps a capture or repair the caller chose, and the other dictation deps with them', () => {
    const own = { tag: 'own' } as unknown as DictationCaptureHost
    const refine = (text: string): string => text
    createVoiceActionsRuntime({ ...base, dictation: { capture: own, refine } })
    expect(seen.deps?.dictation?.capture).toBe(own)
    expect(seen.deps?.dictation?.refine).toBe(refine)
    expect(seen.platforms).toEqual([])
  })

  it('falls back to the window-bound capture where there is no standalone host (other platforms)', () => {
    hostFor.host = null
    createVoiceActionsRuntime(base)
    expect(seen.deps?.dictation?.capture).toBeUndefined()
  })

  it('asks for the standalone host of the runtime platform', () => {
    createVoiceActionsRuntime({ ...base, platform: 'win32' })
    expect(seen.platforms).toEqual(['win32'])
  })

  it('treats parked Hide/Island, minimized Circle, and open Settings sheets as not showing the voice pill', () => {
    let visible = true
    let destroyed = false
    createVoiceActionsRuntime({
      ...base,
      window: () => ({
        isDestroyed: () => destroyed,
        isVisible: () => visible,
        webContents: { send: () => undefined }
      })
    })
    const windowShown = (seen.deps as { windowShown?: () => boolean } | null)?.windowShown
    expect(typeof windowShown).toBe('function')
    expect(windowShown?.()).toBe(true)

    chromeState.islandResting = true
    expect(windowShown?.()).toBe(false)
    chromeState.islandResting = false

    chromeState.minimized = true
    expect(windowShown?.()).toBe(false)
    chromeState.minimized = false

    chromeState.settingsSurfaceOpen = true
    expect(windowShown?.()).toBe(false)
    chromeState.settingsSurfaceOpen = false

    visible = false
    expect(windowShown?.()).toBe(false)
    visible = true
    destroyed = true
    expect(windowShown?.()).toBe(false)
  })

  it('sends command-mic transcription on the dictation priority lane', () => {
    const index = readModuleSource(__dirname, '../index').text
    const at = index.indexOf('commandSpeechCapture = new CommandSpeechCapture')
    expect(at).toBeGreaterThan(-1)
    const block = index.slice(at, index.indexOf('conversation.init', at))
    // The wiring picks the model (live model on a weak PC, else Parakeet); the lane stays the dictation one.
    expect(block).toContain("return commandSpeech.transcribeCommandSpeech(samples, { priority: 'dictation' })")
    expect(block).not.toContain('transcribeCommandSpeech(samples)\n')
  })
})
