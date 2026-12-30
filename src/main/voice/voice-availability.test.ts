import { describe, expect, it, vi } from 'vitest'
import { commandSpeechAvailability, createParakeetPresence } from './voice-availability'

const base = { authenticated: true, localSpeechAllowed: true, asrEngine: 'parakeet', parakeetPresent: false }

describe('commandSpeechAvailability: voice actions no longer depend on the meeting engine', () => {
  it('the Parakeet engine stays available as before, even before the model is confirmed present', () => {
    expect(commandSpeechAvailability(base)).toEqual({ ok: true })
  })

  it('the Apple Speech engine still allows voice actions when the Parakeet model is present', () => {
    expect(commandSpeechAvailability({ ...base, asrEngine: 'apple', parakeetPresent: true })).toEqual({ ok: true })
  })

  it('the Whisper engine still allows voice actions when the Parakeet model is present', () => {
    expect(commandSpeechAvailability({ ...base, asrEngine: 'whisper', parakeetPresent: true })).toEqual({ ok: true })
  })

  it('a non-Parakeet engine without the model is unavailable, never silently ok', () => {
    expect(commandSpeechAvailability({ ...base, asrEngine: 'apple', parakeetPresent: false })).toEqual({
      ok: false,
      reason: 'unsupported_engine'
    })
  })

  it('signed out wins over everything, and managed cloud-only policy wins over the engine', () => {
    expect(commandSpeechAvailability({ ...base, authenticated: false, localSpeechAllowed: false })).toEqual({
      ok: false,
      reason: 'unauthorized'
    })
    expect(
      commandSpeechAvailability({ ...base, localSpeechAllowed: false, asrEngine: 'apple', parakeetPresent: true })
    ).toEqual({ ok: false, reason: 'policy_blocked' })
  })
})

describe('createParakeetPresence', () => {
  it('is false until the first probe resolves, then follows the probe', async () => {
    const probe = vi.fn(async () => true)
    const presence = createParakeetPresence(probe)
    expect(presence.get()).toBe(false)
    await expect(presence.refresh()).resolves.toBe(true)
    expect(presence.get()).toBe(true)
    probe.mockResolvedValueOnce(false)
    await presence.refresh()
    expect(presence.get()).toBe(false)
  })

  it('a probe that throws reads as absent and never rejects', async () => {
    const presence = createParakeetPresence(async () => {
      throw new Error('closure check failed')
    })
    await expect(presence.refresh()).resolves.toBe(false)
    expect(presence.get()).toBe(false)
  })

  it('coalesces concurrent refreshes into one probe', async () => {
    let release!: (value: boolean) => void
    const probe = vi.fn(() => new Promise<boolean>((resolve) => void (release = resolve)))
    const presence = createParakeetPresence(probe)
    const a = presence.refresh()
    const b = presence.refresh()
    release(true)
    await expect(Promise.all([a, b])).resolves.toEqual([true, true])
    expect(probe).toHaveBeenCalledOnce()
  })
})

describe('commandSpeechAvailability on a lean package (the on-device backup is the only Parakeet)', () => {
  it('is ok only when the backup is ready, whatever the selected engine and cached presence say', () => {
    for (const asrEngine of ['parakeet', 'whisper', 'apple']) {
      expect(
        commandSpeechAvailability({ ...base, asrEngine, parakeetPresent: false, parakeetBackup: 'ready' })
      ).toEqual({
        ok: true
      })
    }
  })

  it('reports model_downloading while the backup is on its way', () => {
    expect(commandSpeechAvailability({ ...base, parakeetPresent: false, parakeetBackup: 'downloading' })).toEqual({
      ok: false,
      reason: 'model_downloading'
    })
  })

  it('reports not_installed when the backup failed, is off or is blocked, even if a stale presence says present', () => {
    expect(commandSpeechAvailability({ ...base, parakeetPresent: true, parakeetBackup: 'unavailable' })).toEqual({
      ok: false,
      reason: 'not_installed'
    })
  })

  it('puts policy and authentication first', () => {
    expect(commandSpeechAvailability({ ...base, localSpeechAllowed: false, parakeetBackup: 'ready' })).toEqual({
      ok: false,
      reason: 'policy_blocked'
    })
    expect(commandSpeechAvailability({ ...base, authenticated: false, parakeetBackup: 'ready' })).toEqual({
      ok: false,
      reason: 'unauthorized'
    })
  })

  it('a full package keeps the on-demand Parakeet behaviour', () => {
    expect(commandSpeechAvailability({ ...base, parakeetBackup: 'not-applicable' })).toEqual({ ok: true })
    expect(commandSpeechAvailability(base)).toEqual({ ok: true })
  })
})

describe('voice commands with TinyASR selected', () => {
  it('run on the TinyASR files that are here', () => {
    expect(
      commandSpeechAvailability({
        authenticated: true,
        localSpeechAllowed: true,
        asrEngine: 'tinyasr',
        parakeetPresent: false,
        parakeetBackup: 'unavailable',
        coherePresent: true
      })
    ).toEqual({ ok: true })
  })
})
