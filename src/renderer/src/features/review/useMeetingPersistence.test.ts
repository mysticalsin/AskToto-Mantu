import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SaveMeeting } from '@shared/ipc'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { mountComponent } from '../../test-helpers/hook-runtime'
import {
  SAVE_RETRY_MAX_DELAY_MS,
  createMeetingSaveRetry,
  publishMeetingSaveRetry,
  retryDelayMs,
  retrySave,
  useMeetingSaveRetry,
  type MeetingSaveRetry
} from './useMeetingPersistence'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const payload: SaveMeeting = {
  title: 'Synthetic meeting',
  mode: 'meeting',
  startedAt: 1_700_000_000_000,
  durationMs: 1_000,
  lines: [{ speaker: 'them', text: 'Synthetic line.', t: 1 }],
  recap: ''
}

const probe: { retry: MeetingSaveRetry | null } = { retry: null }

function Probe(): null {
  probe.retry = useMeetingSaveRetry()
  return null
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

afterEach(() => {
  publishMeetingSaveRetry(null)
  probe.retry = null
  vi.useRealTimers()
})

describe('retrySave', () => {
  it('retries a failing save while the meeting signal stays open', async () => {
    vi.useFakeTimers()
    const save = vi
      .fn<(body: SaveMeeting) => Promise<{ path: string }>>()
      .mockRejectedValueOnce(new Error('ENOSPC synthetic'))
      .mockResolvedValueOnce({ path: 'synthetic/meeting.md' })
    const pending = retrySave(payload, {
      signal: new AbortController().signal,
      maxDelayMs: SAVE_RETRY_MAX_DELAY_MS,
      maxAttempts: 5,
      save
    })
    await flush()
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(payload)
    await vi.advanceTimersByTimeAsync(999)
    expect(save).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await flush()
    await expect(pending).resolves.toEqual({ status: 'saved', path: 'synthetic/meeting.md' })
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('cancels the backoff when the meeting is left and does not save again', async () => {
    vi.useFakeTimers()
    const gate = createMeetingSaveRetry()
    const released: string[] = []
    const save = vi.fn(async () => {
      throw new Error('EBUSY synthetic')
    })
    const pending = retrySave(payload, {
      signal: gate.signal(),
      maxDelayMs: SAVE_RETRY_MAX_DELAY_MS,
      maxAttempts: 5,
      save,
      onAbortSync: () => released.push('claim')
    })
    await flush()
    expect(save).toHaveBeenCalledTimes(1)
    expect(released).toEqual([])
    gate.leaveMeeting()
    expect(released).toEqual(['claim'])
    await expect(pending).resolves.toEqual({ status: 'aborted' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(save).toHaveBeenCalledTimes(1)
    expect(gate.signal().aborted).toBe(false)
  })

  it('cancels the backoff when the owner unmounts', async () => {
    vi.useFakeTimers()
    const mounted = mountComponent(Probe, {})
    const retry = probe.retry
    if (!retry) throw new Error('missing save retry')
    const save = vi.fn(async () => {
      throw new Error('EPERM synthetic')
    })
    const pending = retrySave(payload, {
      signal: retry.signal(),
      maxDelayMs: SAVE_RETRY_MAX_DELAY_MS,
      maxAttempts: 5,
      save
    })
    await flush()
    expect(save).toHaveBeenCalledTimes(1)
    mounted.unmount()
    await expect(pending).resolves.toEqual({ status: 'aborted' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(save).toHaveBeenCalledTimes(1)
    expect(retry.signal().aborted).toBe(true)
    const after = retrySave(payload, {
      signal: retry.signal(),
      maxDelayMs: SAVE_RETRY_MAX_DELAY_MS,
      maxAttempts: 5,
      save
    })
    await expect(after).resolves.toEqual({ status: 'aborted' })
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('stops after the attempt cap and reports the last failure', async () => {
    vi.useFakeTimers()
    const save = vi.fn(async () => {
      throw new Error('ENOSPC synthetic')
    })
    const pending = retrySave(payload, {
      signal: new AbortController().signal,
      maxDelayMs: SAVE_RETRY_MAX_DELAY_MS,
      maxAttempts: 1,
      save
    })
    await flush()
    await vi.advanceTimersByTimeAsync(1_000)
    await flush()
    const result = await pending
    expect(result.status).toBe('failed')
    if (result.status === 'failed') expect(result.error).toBeInstanceOf(Error)
    expect(save).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('does not call save when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const save = vi.fn(async () => ({ path: 'synthetic/meeting.md' }))
    const released: string[] = []
    await expect(
      retrySave(payload, {
        signal: controller.signal,
        maxDelayMs: SAVE_RETRY_MAX_DELAY_MS,
        maxAttempts: 5,
        save,
        onAbortSync: () => released.push('claim')
      })
    ).resolves.toEqual({ status: 'aborted' })
    expect(save).not.toHaveBeenCalled()
    expect(released).toEqual(['claim'])
  })

  it('returns a save that landed even if the signal aborts during that attempt', async () => {
    const gate = createMeetingSaveRetry()
    let finish: (path: { path: string }) => void = () => undefined
    const save = vi.fn(
      () =>
        new Promise<{ path: string }>((resolve) => {
          finish = resolve
        })
    )
    const pending = retrySave(payload, {
      signal: gate.signal(),
      maxDelayMs: SAVE_RETRY_MAX_DELAY_MS,
      maxAttempts: 5,
      save
    })
    await flush()
    gate.leaveMeeting()
    finish({ path: 'synthetic/meeting.md' })
    await expect(pending).resolves.toEqual({ status: 'saved', path: 'synthetic/meeting.md' })
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('does not retry when an in-flight attempt fails after abort', async () => {
    vi.useFakeTimers()
    const gate = createMeetingSaveRetry()
    let fail: (error: unknown) => void = () => undefined
    const save = vi.fn(
      () =>
        new Promise<{ path: string }>((_resolve, reject) => {
          fail = reject
        })
    )
    const pending = retrySave(payload, {
      signal: gate.signal(),
      maxDelayMs: SAVE_RETRY_MAX_DELAY_MS,
      maxAttempts: 5,
      save
    })
    await flush()
    gate.dispose()
    fail('synthetic failure')
    await expect(pending).resolves.toEqual({ status: 'aborted' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('retries a non-Error rejection and an empty transcript payload', async () => {
    vi.useFakeTimers()
    const empty: SaveMeeting = { ...payload, lines: [], recap: '' }
    const save = vi
      .fn<(body: SaveMeeting) => Promise<{ path: string }>>()
      .mockRejectedValueOnce('not signed in')
      .mockResolvedValueOnce({ path: 'synthetic/empty.md' })
    const pending = retrySave(empty, {
      signal: new AbortController().signal,
      maxDelayMs: SAVE_RETRY_MAX_DELAY_MS,
      maxAttempts: 5,
      save
    })
    await flush()
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(pending).resolves.toEqual({ status: 'saved', path: 'synthetic/empty.md' })
    expect(save).toHaveBeenNthCalledWith(1, empty)
    expect(save).toHaveBeenNthCalledWith(2, empty)
  })

  it('waits out the shared cap before the next attempt when resume is set', async () => {
    vi.useFakeTimers()
    const save = vi.fn(async () => ({ path: 'synthetic/meeting.md' }))
    const pending = retrySave(payload, {
      signal: new AbortController().signal,
      maxDelayMs: SAVE_RETRY_MAX_DELAY_MS,
      maxAttempts: 5,
      attempt: 4,
      resume: true,
      save
    })
    await flush()
    expect(save).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(15_999)
    expect(save).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await expect(pending).resolves.toEqual({ status: 'saved', path: 'synthetic/meeting.md' })
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('uses one delay cap for every backoff step', () => {
    expect(SAVE_RETRY_MAX_DELAY_MS).toBe(30_000)
    expect(retryDelayMs(0, SAVE_RETRY_MAX_DELAY_MS)).toBe(1_000)
    expect(retryDelayMs(1, SAVE_RETRY_MAX_DELAY_MS)).toBe(2_000)
    expect(retryDelayMs(2, SAVE_RETRY_MAX_DELAY_MS)).toBe(4_000)
    expect(retryDelayMs(3, SAVE_RETRY_MAX_DELAY_MS)).toBe(8_000)
    expect(retryDelayMs(4, SAVE_RETRY_MAX_DELAY_MS)).toBe(16_000)
    expect(retryDelayMs(5, SAVE_RETRY_MAX_DELAY_MS)).toBe(30_000)
    expect(retryDelayMs(-1, SAVE_RETRY_MAX_DELAY_MS)).toBe(1_000)
    expect(retryDelayMs(4, Number.NaN)).toBe(0)
    expect(retryDelayMs(4, -5)).toBe(0)
  })

  it('lets a later meeting retry after an earlier backoff was cancelled', async () => {
    vi.useFakeTimers()
    const gate = createMeetingSaveRetry()
    const first = vi.fn(async () => {
      throw new Error('first')
    })
    const early = retrySave(payload, {
      signal: gate.signal(),
      maxDelayMs: SAVE_RETRY_MAX_DELAY_MS,
      maxAttempts: 5,
      save: first
    })
    await flush()
    gate.leaveMeeting()
    await expect(early).resolves.toEqual({ status: 'aborted' })
    const second = vi
      .fn<(body: SaveMeeting) => Promise<{ path: string }>>()
      .mockRejectedValueOnce(new Error('again'))
      .mockResolvedValueOnce({ path: 'synthetic/next.md' })
    const nextPayload: SaveMeeting = { ...payload, startedAt: payload.startedAt + 1 }
    const pending = retrySave(nextPayload, {
      signal: gate.signal(),
      maxDelayMs: SAVE_RETRY_MAX_DELAY_MS,
      maxAttempts: 5,
      save: second
    })
    await flush()
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(pending).resolves.toEqual({ status: 'saved', path: 'synthetic/next.md' })
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
  })

  it('clears an armed auto-save timer when the meeting is left', async () => {
    vi.useFakeTimers()
    const gate = createMeetingSaveRetry()
    const ran: string[] = []
    const timer = setTimeout(() => ran.push('fired'), 30_000)
    const detach = gate.armTimer(timer)
    gate.leaveMeeting()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(ran).toEqual([])
    detach()
  })

  it('does not sleep when the delay cap is zero', async () => {
    const save = vi
      .fn<(body: SaveMeeting) => Promise<{ path: string }>>()
      .mockRejectedValueOnce(new Error('synthetic'))
      .mockResolvedValueOnce({ path: 'synthetic/meeting.md' })
    const pending = retrySave(payload, {
      signal: new AbortController().signal,
      maxDelayMs: 0,
      maxAttempts: 5,
      save
    })
    await flush()
    await expect(pending).resolves.toEqual({ status: 'saved', path: 'synthetic/meeting.md' })
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('aborts every backoff that started before the meeting was left', async () => {
    vi.useFakeTimers()
    const gate = createMeetingSaveRetry()
    const save = vi.fn(async () => {
      throw new Error('synthetic')
    })
    const first = retrySave(payload, {
      signal: gate.signal(),
      maxDelayMs: SAVE_RETRY_MAX_DELAY_MS,
      maxAttempts: 5,
      save
    })
    const second = retrySave(
      { ...payload, startedAt: payload.startedAt + 1 },
      { signal: gate.signal(), maxDelayMs: SAVE_RETRY_MAX_DELAY_MS, maxAttempts: 5, save }
    )
    await flush()
    expect(save).toHaveBeenCalledTimes(2)
    gate.leaveMeeting()
    await expect(first).resolves.toEqual({ status: 'aborted' })
    await expect(second).resolves.toEqual({ status: 'aborted' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('dispose clears an armed timer and stays aborted', async () => {
    vi.useFakeTimers()
    const gate = createMeetingSaveRetry()
    const ran: string[] = []
    const timer = setTimeout(() => ran.push('fired'), 1_000)
    gate.armTimer(timer)
    gate.dispose()
    gate.leaveMeeting()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ran).toEqual([])
    expect(gate.signal().aborted).toBe(true)
  })

  it('releases an armed timer once when the meeting is left', () => {
    vi.useFakeTimers()
    const gate = createMeetingSaveRetry()
    const ran: string[] = []
    const timer = setTimeout(() => ran.push('fired'), 1_000)
    let clears = 0
    const detach = gate.armTimer(timer, () => {
      clears += 1
      clearTimeout(timer)
    })
    gate.leaveMeeting()
    detach()
    gate.dispose()
    expect(clears).toBe(1)
    expect(ran).toEqual([])
  })

  it('releases a timer armed after dispose and does not release it again', () => {
    vi.useFakeTimers()
    const gate = createMeetingSaveRetry()
    gate.dispose()
    const timer = setTimeout(() => undefined, 1_000)
    let clears = 0
    const detach = gate.armTimer(timer, () => {
      clears += 1
      clearTimeout(timer)
    })
    detach()
    expect(clears).toBe(1)
    expect(gate.signal().aborted).toBe(true)
  })

  it('drops the published handle on unmount', () => {
    const mounted = mountComponent(Probe, {})
    expect((globalThis as { meetingSaveRetry?: MeetingSaveRetry }).meetingSaveRetry).toBe(probe.retry)
    mounted.unmount()
    expect((globalThis as { meetingSaveRetry?: MeetingSaveRetry }).meetingSaveRetry).toBeUndefined()
  })
})

describe('meeting save retry wiring', () => {
  it('App uses retrySave for the manual ladder and aborts it when the meeting changes', () => {
    const app = readModuleSource(__dirname, '../../App').text.replace(/\r\n/g, '\n')
    const persistence = readModuleSource(__dirname, './useMeetingPersistence').text
    expect(persistence).toMatch(/export async function retrySave/)
    expect(app).toMatch(/retrySave\(/)
    expect(app).toMatch(/SAVE_RETRY_MAX_DELAY_MS/)
    expect(app).not.toMatch(/2 \*\* attempt, 8000/)
    expect(app).toMatch(/meetingSaveRetry\?\.leaveMeeting\(\)/)
    expect(app).toMatch(/meetingSaveRetry\?\.armTimer\(t, release\)/)
    expect(app).toMatch(/useMeetingSaveRetry\(\)/)
  })
})
