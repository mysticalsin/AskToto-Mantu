import { describe, expect, it, vi } from 'vitest'
import { CLOUD_ONLY_LOCAL_FALLBACK_BLOCKED, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { ON_DEVICE_FALLBACK_NOTE } from './listen-notes'
import { loadParakeet, noteAfterCapture, resolveStartEngine, whisperFallbackGate } from './listen-engine-fallback'

const legacy = resolveEnterpriseLiveProfile({})
const cloudOnly = resolveEnterpriseLiveProfile({ managed: true, inferenceMode: 'cloud-only' })

describe('resolveStartEngine', () => {
  it('keeps the requested engine under the legacy profile', () => {
    for (const engine of ['whisper', 'parakeet', 'apple', 'cloud'] as const) {
      expect(resolveStartEngine(engine, legacy, undefined)).toEqual({ ok: true, engine })
    }
  })

  it('prefers the cloud adapter over a local engine under a managed cloud-only profile', () => {
    expect(resolveStartEngine('parakeet', cloudOnly, undefined)).toEqual({ ok: true, engine: 'cloud' })
    expect(resolveStartEngine('whisper', cloudOnly, 'soniox')).toEqual({ ok: true, engine: 'cloud' })
  })

  it('always admits the cloud engine', () => {
    expect(resolveStartEngine('cloud', cloudOnly, undefined)).toEqual({ ok: true, engine: 'cloud' })
  })
})

describe('whisperFallbackGate', () => {
  it('allows the Whisper fallback unless the managed profile is cloud-only', () => {
    expect(whisperFallbackGate(undefined)).toEqual({ ok: true })
    expect(whisperFallbackGate(legacy)).toEqual({ ok: true })
    expect(whisperFallbackGate(cloudOnly)).toEqual({ ok: false, error: CLOUD_ONLY_LOCAL_FALLBACK_BLOCKED })
  })
})

describe('loadParakeet', () => {
  const bridge = (status: { ready: boolean }, ensure: () => Promise<{ ok?: boolean; error?: string } | undefined>) => {
    const off = vi.fn()
    const progress: Array<(pct: number) => void> = []
    return {
      off,
      progress,
      bridge: {
        parakeetStatus: async () => status,
        parakeetEnsure: ensure,
        onParakeetProgress: (callback: (pct: number) => void) => {
          progress.push(callback)
          return off
        }
      }
    }
  }

  it('is ready at once when the engine already is', async () => {
    const fake = bridge({ ready: true }, async () => ({ ok: true }))
    await expect(
      loadParakeet(
        fake.bridge,
        () => true,
        () => {}
      )
    ).resolves.toBe('ready')
    expect(fake.progress).toHaveLength(0)
  })

  it('fetches with progress when it is not ready, and stops listening afterwards', async () => {
    const seen: number[] = []
    const fake = bridge({ ready: false }, async () => {
      fake.progress[0]?.(40)
      return { ok: true }
    })
    await expect(
      loadParakeet(
        fake.bridge,
        () => true,
        (pct) => seen.push(pct)
      )
    ).resolves.toBe('ready')
    expect(seen).toEqual([40])
    expect(fake.off).toHaveBeenCalledOnce()
  })

  it('carries the failure back, with the engine message, when the model is unavailable', async () => {
    const fake = bridge({ ready: false }, async () => ({ ok: false, error: 'model missing' }))
    const result = await loadParakeet(
      fake.bridge,
      () => true,
      () => {}
    )
    expect(result).toEqual({ failed: new Error('model missing') })
    expect(fake.off).toHaveBeenCalledOnce()
    const empty = bridge({ ready: false }, async () => undefined)
    expect(
      await loadParakeet(
        empty.bridge,
        () => true,
        () => {}
      )
    ).toEqual({
      failed: new Error('parakeet model unavailable')
    })
  })

  it('says closed, never failed, when the capture ended while it loaded', async () => {
    let open = true
    const fake = bridge({ ready: false }, async () => {
      open = false
      throw new Error('late failure')
    })
    await expect(
      loadParakeet(
        fake.bridge,
        () => open,
        () => {}
      )
    ).resolves.toBe('closed')
    const early = bridge({ ready: true }, async () => ({ ok: true }))
    await expect(
      loadParakeet(
        early.bridge,
        () => false,
        () => {}
      )
    ).resolves.toBe('closed')
  })
})

describe('noteAfterCapture', () => {
  it('takes the new note for cloud and local engines other than Whisper', () => {
    expect(noteAfterCapture('parakeet', 'old', null)).toBeNull()
    expect(noteAfterCapture('cloud', 'old', 'new')).toBe('new')
  })

  it('keeps a Whisper failure note and falls back to the missing-side note', () => {
    expect(noteAfterCapture('whisper', 'offline', 'missing side')).toBe('offline')
    expect(noteAfterCapture('whisper', null, 'missing side')).toBe('missing side')
  })

  it('keeps the on-device fallback note instead of wiping it with an empty missing-side note', () => {
    expect(noteAfterCapture('parakeet', ON_DEVICE_FALLBACK_NOTE, null)).toBe(ON_DEVICE_FALLBACK_NOTE)
  })

  it('shows the on-device note for a meeting that started on the backup', () => {
    expect(noteAfterCapture('parakeet', null, null, true)).toBe(ON_DEVICE_FALLBACK_NOTE)
    expect(noteAfterCapture('parakeet', 'something else', null, true)).toBe('something else')
  })
})
