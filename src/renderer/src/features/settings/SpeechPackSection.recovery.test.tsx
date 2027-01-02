import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpeechPackComponentSnapshot, SpeechPackProgress, SpeechPackSnapshot } from '@shared/speech-pack'
import { SpeechPackSection, type SpeechPackBridge } from './SpeechPackSection'
import { SPEECH_PACK_STATUS_TIMEOUT_MS } from './speech-pack-section-state'

const hooks = vi.hoisted(() => ({
  slots: new Map<number, { current: unknown }>(),
  effects: new Map<number, () => void | (() => void)>(),
  next: 0
}))

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  const take = (): number => hooks.next++
  return {
    ...actual,
    useEffect: (fn: () => void | (() => void)) => {
      hooks.effects.set(take(), fn)
    },
    useLayoutEffect: (fn: () => void | (() => void)) => {
      hooks.effects.set(take(), fn)
    },
    useRef: (init: unknown) => {
      const key = take()
      if (!hooks.slots.has(key)) hooks.slots.set(key, { current: init })
      return hooks.slots.get(key)
    },
    useState: (init: unknown) => {
      const key = take()
      if (!hooks.slots.has(key)) {
        hooks.slots.set(key, { current: typeof init === 'function' ? (init as () => unknown)() : init })
      }
      const slot = hooks.slots.get(key)!
      return [
        slot.current,
        (next: unknown) => {
          slot.current = typeof next === 'function' ? (next as (prev: unknown) => unknown)(slot.current) : next
        }
      ]
    }
  }
})

const WHISPER = 'asr.whisper-base-q8' as const
const IDENTITY = 'a'.repeat(64)
const PROFILE = 'b'.repeat(64)

function row(state: SpeechPackComponentSnapshot['state']): SpeechPackComponentSnapshot {
  return {
    componentId: WHISPER,
    manifestIdentity: IDENTITY,
    version: 'test-v1',
    state,
    downloadBytes: 2_000_000,
    installedBytes: 1_000_000,
    sourceHost: 'models.example.test',
    integrity: 'not-verified',
    requiredBytes: state === 'error' ? 5 * 1024 ** 3 : undefined,
    freeBytes: state === 'error' ? 1 * 1024 ** 3 : undefined
  }
}

function snapshot(
  state: SpeechPackComponentSnapshot['state'],
  readiness: SpeechPackSnapshot['engineReadiness']['state'],
  featureEnabled = true
): SpeechPackSnapshot {
  return {
    featureEnabled,
    profile: 'full',
    profileError: null,
    selectedEngine: 'whisper',
    selectedComponent: WHISPER,
    packageProfile: {
      status: 'verified',
      profile: 'full',
      identity: PROFILE,
      platform: 'darwin',
      arch: 'arm64',
      reason: null
    },
    components: [row(state)],
    progress: null,
    engineReadiness: {
      engine: 'whisper',
      state: readiness,
      modelComponentId: WHISPER,
      runtimeComponentIds: []
    },
    optionalRuntimeReadiness: { speakerEmbedding: 'not-configured', localLlm: 'not-configured' }
  }
}

function bridgeFor(value: SpeechPackSnapshot): SpeechPackBridge {
  return {
    speechPackState: async () => value,
    speechPackAction: async () => ({ ok: true }),
    speechPackPlanPreview: async () => ({ ok: false, reason: 'unavailable' }),
    speechPackInstallWithPlan: async () => ({ ok: true }),
    onSpeechPackProgress: () => () => undefined
  }
}

beforeEach(() => {
  hooks.slots.clear()
  hooks.effects.clear()
  hooks.next = 0
})

async function renderPack(value: SpeechPackSnapshot): Promise<string> {
  const bridge = bridgeFor(value)
  const draw = (): string => {
    hooks.next = 0
    return renderToStaticMarkup(createElement(SpeechPackSection, { bridge, selectedEngine: 'whisper' }))
  }
  draw()
  for (const fn of [...hooks.effects.values()]) fn()
  await new Promise((resolve) => setTimeout(resolve, 0))
  return draw()
}

describe('speech pack settings recovery', () => {
  it.each([
    ['ready without the pack', 'ready', true],
    ['not to be downloaded here', 'model-needed', false]
  ] as const)('names the size of the files the model cards download when the pack is %s', async (_, readiness, on) => {
    const value = snapshot('not-installed', readiness, on)
    value.optionalComponents = [
      { id: 'whisper', installedBytes: 160_609_290 } as NonNullable<SpeechPackSnapshot['optionalComponents']>[number]
    ]
    const html = await renderPack(value)

    expect(html).toContain('161 MB')
    expect(html).not.toContain('2 MB')
  })

  it('shows a failed download as failed, with the free space main already measured', async () => {
    const html = await renderPack(snapshot('error', 'model-needed'))

    expect(html).toContain('Could not finish')
    expect(html).not.toContain('Model needed')
    expect(html).toContain('Needs 5.0 GB of free space. 1.0 GB is free.')
    expect(html).toContain('Review install')
  })

  it('shows a paused download as paused instead of a model that was never started', async () => {
    const html = await renderPack(snapshot('paused', 'model-needed'))

    expect(html).toContain('Paused')
    expect(html).not.toContain('Model needed')
    expect(html).toContain('Cancel')
  })

  it('says why Review install is disabled when downloads are turned off', async () => {
    const html = await renderPack(snapshot('not-installed', 'model-needed', false))

    expect(html).toContain('Downloads are turned off.')
    expect(html).toContain('disabled')
  })

  it('replaces the loading line when status cannot be read', async () => {
    const bridge = bridgeFor(snapshot('not-installed', 'model-needed'))
    bridge.speechPackState = async () => {
      throw new Error('offline')
    }
    const draw = (): string => {
      hooks.next = 0
      return renderToStaticMarkup(createElement(SpeechPackSection, { bridge, selectedEngine: 'whisper' }))
    }
    draw()
    for (const fn of [...hooks.effects.values()]) fn()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const html = draw()

    expect(html).toContain('Speech-pack status is unavailable right now.')
    expect(html).not.toContain('Loading model status')
  })

  it('stops waiting forever when speech-pack status never returns', async () => {
    vi.useFakeTimers()
    try {
      const bridge = bridgeFor(snapshot('not-installed', 'model-needed'))
      bridge.speechPackState = () => new Promise(() => undefined)
      const draw = (): string => {
        hooks.next = 0
        return renderToStaticMarkup(createElement(SpeechPackSection, { bridge, selectedEngine: 'whisper' }))
      }
      draw()
      for (const fn of [...hooks.effects.values()]) fn()
      expect(draw()).toContain('Loading model status')
      await vi.advanceTimersByTimeAsync(SPEECH_PACK_STATUS_TIMEOUT_MS)
      const html = draw()
      expect(html).toContain('Speech-pack status is unavailable right now.')
      expect(html).not.toContain('Loading model status')
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows free space after a live failure and does not reload status on every byte', async () => {
    let calls = 0
    let current = snapshot('downloading', 'model-needed')
    let onProgress: (progress: SpeechPackProgress) => void = () => undefined
    const bridge: SpeechPackBridge = {
      speechPackState: async () => {
        calls += 1
        return current
      },
      speechPackAction: async () => ({ ok: true }),
      speechPackPlanPreview: async () => ({ ok: false, reason: 'unavailable' }),
      speechPackInstallWithPlan: async () => ({ ok: true }),
      onSpeechPackProgress: (callback) => {
        onProgress = callback
        return () => undefined
      }
    }
    const draw = (): string => {
      hooks.next = 0
      return renderToStaticMarkup(createElement(SpeechPackSection, { bridge, selectedEngine: 'whisper' }))
    }
    draw()
    for (const fn of [...hooks.effects.values()]) fn()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toBe(1)
    expect(draw()).not.toContain('Needs 5.0 GB')

    onProgress({
      componentId: WHISPER,
      manifestIdentity: IDENTITY,
      bytesDone: 10,
      bytesTotal: 100,
      state: 'downloading'
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toBe(1)

    current = snapshot('error', 'model-needed')
    onProgress({
      componentId: WHISPER,
      manifestIdentity: IDENTITY,
      bytesDone: 10,
      bytesTotal: 100,
      state: 'error'
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const html = draw()

    expect(calls).toBe(2)
    expect(html).toContain('Could not finish')
    expect(html).toContain('Needs 5.0 GB of free space. 1.0 GB is free.')
    expect(html).not.toContain('Model needed')
  })

  it('does not leave the status-unavailable line up once a live update has loaded the pack', async () => {
    vi.useFakeTimers()
    try {
      let onProgress: (progress: SpeechPackProgress) => void = () => undefined
      let calls = 0
      const bridge: SpeechPackBridge = {
        speechPackState: () => {
          calls += 1
          if (calls === 1) return new Promise(() => undefined)
          return Promise.resolve(snapshot('error', 'model-needed'))
        },
        speechPackAction: async () => ({ ok: true }),
        speechPackPlanPreview: async () => ({ ok: false, reason: 'unavailable' }),
        speechPackInstallWithPlan: async () => ({ ok: true }),
        onSpeechPackProgress: (callback) => {
          onProgress = callback
          return () => undefined
        }
      }
      const draw = (): string => {
        hooks.next = 0
        return renderToStaticMarkup(createElement(SpeechPackSection, { bridge, selectedEngine: 'whisper' }))
      }
      const progress = {
        componentId: WHISPER,
        manifestIdentity: IDENTITY,
        bytesDone: 10,
        bytesTotal: 100,
        state: 'error' as const
      }
      draw()
      for (const fn of [...hooks.effects.values()]) fn()
      await vi.advanceTimersByTimeAsync(SPEECH_PACK_STATUS_TIMEOUT_MS)
      expect(draw()).toContain('Speech-pack status is unavailable right now.')

      onProgress(progress)
      await vi.advanceTimersByTimeAsync(0)
      let html = draw()
      expect(html).toContain('Could not finish')
      expect(html).not.toContain('Speech-pack status is unavailable right now.')

      hooks.slots.clear()
      hooks.effects.clear()
      hooks.next = 0
      calls = 0
      draw()
      for (const fn of [...hooks.effects.values()]) fn()
      onProgress(progress)
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(SPEECH_PACK_STATUS_TIMEOUT_MS)
      html = draw()
      expect(html).toContain('Could not finish')
      expect(html).not.toContain('Speech-pack status is unavailable right now.')
    } finally {
      vi.useRealTimers()
    }
  })
})
