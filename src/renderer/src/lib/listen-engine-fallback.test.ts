import { describe, expect, it } from 'vitest'
import { CLOUD_ONLY_LOCAL_FALLBACK_BLOCKED, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { resolveStartEngine, whisperFallbackGate } from './listen-engine-fallback'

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
