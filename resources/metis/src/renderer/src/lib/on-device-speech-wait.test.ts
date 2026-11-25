import { describe, expect, it, vi } from 'vitest'
import { downloadingSentence, isOnDeviceWaitNotice, onDeviceStartPlan, waitForOnDeviceSpeech } from './on-device-speech-wait'

const lean = (backup: Record<string, unknown>) =>
  ({ packageProfile: { profile: 'lean' }, backup: { bytesDone: 0, bytesTotal: 670_000_000, nextAttemptAt: null, ...backup } }) as never

describe('onDeviceStartPlan', () => {
  it('says the amount in megabytes and what happens next', () => {
    expect(downloadingSentence(120_400_000, 670_478_772)).toBe(
      'Downloading on-device speech, 120 MB of 670 MB. Listen starts as soon as it is ready.'
    )
    expect(downloadingSentence(0, 0)).toBe('Downloading on-device speech. Listen starts as soon as it is ready.')
  })

  it.each([['ready'], ['not-applicable']])('starts for %s', (state) => {
    expect(onDeviceStartPlan(lean({ state }))).toEqual({ action: 'start' })
  })

  it('starts when the facts cannot be read or the package is not lean', () => {
    expect(onDeviceStartPlan(null)).toEqual({ action: 'start' })
    expect(onDeviceStartPlan({ packageProfile: { profile: 'full' }, backup: { state: 'downloading' } } as never)).toEqual({
      action: 'start'
    })
  })

  it.each(['waiting', 'downloading', 'verifying', 'retrying'])('waits while %s, with a sentence that has no code', (state) => {
    const plan = onDeviceStartPlan(lean({ state }))
    expect(plan.action).toBe('wait')
    expect((plan as { message: string }).message).not.toMatch(/[A-Z]{4,}/)
  })

  it.each([
    ['needs-space', { requiredBytes: 1_400_000_000 }, /needs 1\.4 GB of free disk space/],
    ['blocked-by-policy', {}, /Ask your administrator/],
    ['off', {}, /Turn it on in Settings/],
    ['failed', {}, /Try again/]
  ])('stops for %s and says what to do', (state, extra, text) => {
    const plan = onDeviceStartPlan(lean({ state, ...extra }))
    expect(plan.action).toBe('stop')
    expect((plan as { message: string }).message).toMatch(text)
  })
})

describe('waitForOnDeviceSpeech', () => {
  it('keeps going when the state cannot be read (today\'s behaviour)', async () => {
    const host = { read: vi.fn().mockRejectedValue(new Error('x')), say: vi.fn(), cancelled: () => false, sleep: vi.fn() }
    await expect(waitForOnDeviceSpeech(host)).resolves.toBe('ready')
  })

  it('reports cancelled without saying anything more', async () => {
    let cancelled = false
    const host = {
      read: vi.fn(async () => lean({ state: 'downloading' })),
      say: vi.fn(),
      cancelled: () => cancelled,
      sleep: vi.fn(async () => {
        cancelled = true
      })
    }
    await expect(waitForOnDeviceSpeech(host)).resolves.toBe('cancelled')
    expect(host.say).toHaveBeenCalledTimes(1)
  })
})

describe('isOnDeviceWaitNotice', () => {
  it('recognises every sentence of a held start and none of the refusals', () => {
    for (const state of ['waiting', 'downloading', 'verifying', 'retrying']) {
      const plan = onDeviceStartPlan(lean({ state, bytesDone: 400_000_000 })) as { message: string }
      expect(isOnDeviceWaitNotice(plan.message), state).toBe(true)
    }
    for (const state of ['needs-space', 'blocked-by-policy', 'off', 'failed']) {
      const plan = onDeviceStartPlan(lean({ state })) as { message: string }
      expect(isOnDeviceWaitNotice(plan.message), state).toBe(false)
    }
    expect(isOnDeviceWaitNotice(null)).toBe(false)
  })
})
