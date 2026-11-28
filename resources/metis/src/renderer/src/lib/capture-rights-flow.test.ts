import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bindMeetingLiveWatch,
  createRightsWatch,
  meetingIsLive,
  runRightFix,
  setMeetingLive
} from './capture-rights-flow'
import { ADMISSION_DENIED_MSG, ADMISSION_NO_GESTURE_MSG, admissionDeniedMessage } from './listen-notes'
import { createStartDenialTracker } from '../../../preload/meeting-start-denial'
import { CAPTURE_RIGHTS_IPC } from '@shared/capture-rights'

afterEach(() => vi.useRealTimers())

describe('createRightsWatch: re-check on focus and on a 2 s poll while the pane is open', () => {
  function build(settledAfter = Infinity) {
    vi.useFakeTimers()
    let focus: (() => void) | null = null
    let calls = 0
    const refresh = vi.fn(async () => {
      calls += 1
      return calls >= settledAfter
    })
    const watch = createRightsWatch({
      refresh,
      onFocus: (cb) => {
        focus = cb
        return () => {
          focus = null
        }
      }
    })
    return { watch, refresh, fire: () => focus?.() }
  }

  it('re-checks when the app regains focus, with no pane opened', async () => {
    const { watch, refresh, fire } = build()
    watch.start()
    fire()
    expect(refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(refresh).toHaveBeenCalledTimes(1)
    watch.stop()
  })

  it('polls every 2 s once the pane was opened, and stops when everything is settled', async () => {
    const { watch, refresh } = build(3)
    watch.start()
    watch.paneOpened()
    await vi.advanceTimersByTimeAsync(2000)
    expect(refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(4000)
    expect(refresh).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(refresh).toHaveBeenCalledTimes(3)
    watch.stop()
  })

  it('the pane-open poll ends after five minutes even if a right stays off', async () => {
    const { watch, refresh } = build()
    watch.start()
    watch.paneOpened()
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 10_000)
    const calls = refresh.mock.calls.length
    expect(calls).toBeGreaterThanOrEqual(149)
    expect(calls).toBeLessThanOrEqual(151)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(refresh.mock.calls.length).toBe(calls)
    watch.stop()
  })

  it('asked() polls every second for a minute, then stops on its own', async () => {
    const { watch, refresh } = build()
    watch.start()
    watch.asked()
    await vi.advanceTimersByTimeAsync(3000)
    expect(refresh).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(90_000)
    expect(refresh.mock.calls.length).toBeGreaterThanOrEqual(60)
    expect(refresh.mock.calls.length).toBeLessThanOrEqual(61)
    watch.stop()
  })

  it('asked() stops as soon as everything is settled', async () => {
    const { watch, refresh } = build(2)
    watch.start()
    watch.asked()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    watch.stop()
  })

  it('stop() ends the poll and the focus subscription', async () => {
    const { watch, refresh, fire } = build()
    watch.start()
    watch.paneOpened()
    watch.stop()
    fire()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('runRightFix: the one button does the right thing', () => {
  const api = () => ({
    captureRightAsk: vi.fn(async () => ({ outcome: 'opened-settings' })),
    repairScreenPermission: vi.fn(async () => ({ ok: true })),
    relaunch: vi.fn(async () => undefined)
  })

  it('ask and open-settings go through the one ask channel and report whether a pane opened', async () => {
    const toto = api()
    expect(await runRightFix('open-settings', 'screen', toto)).toEqual({ paneOpened: true, prompted: false })
    expect(toto.captureRightAsk).toHaveBeenCalledWith('screen')
    const prompt = api()
    prompt.captureRightAsk.mockResolvedValue({ outcome: 'prompted' })
    expect(await runRightFix('ask', 'microphone', prompt)).toEqual({ paneOpened: false, prompted: true })
  })

  it('reopen relaunches and marks onboarding to resume where it was', async () => {
    const toto = api()
    const storage = { setItem: vi.fn(), removeItem: vi.fn() }
    await runRightFix('reopen', 'screen', toto, { resumeOnboarding: true, storage })
    expect(storage.setItem).toHaveBeenCalledWith('metis.onboarding.resumeSetup', '1')
    expect(toto.relaunch).toHaveBeenCalled()
  })

  it('a failed relaunch is swallowed, never thrown into the click', async () => {
    const toto = api()
    toto.relaunch.mockRejectedValue(new Error('no'))
    await expect(runRightFix('reopen', 'screen', toto)).resolves.toEqual({ paneOpened: false, prompted: false })
  })

  it('repair uses the existing repair path', async () => {
    const toto = api()
    await runRightFix('repair', 'screen', toto)
    expect(toto.repairScreenPermission).toHaveBeenCalled()
  })
})

describe('Start without a trusted click says so, in one specific sentence', () => {
  it('the sentence is specific, has no em dash, and the generic one stays for other denials', () => {
    expect(ADMISSION_NO_GESTURE_MSG).toMatch(/click/i)
    expect(ADMISSION_NO_GESTURE_MSG).not.toMatch(/—/)
    expect(admissionDeniedMessage('no-gesture')).toBe(ADMISSION_NO_GESTURE_MSG)
    expect(admissionDeniedMessage(null)).toBe(ADMISSION_DENIED_MSG)
    expect(admissionDeniedMessage(undefined)).toBe(ADMISSION_DENIED_MSG)
  })

  it('the preload tracker remembers a missing gesture until the next accepted start', () => {
    const t = createStartDenialTracker()
    expect(t.last()).toBeNull()
    t.note(false)
    expect(t.last()).toBe('no-gesture')
    t.note(true)
    expect(t.last()).toBeNull()
  })

  it('Listen shows the specific sentence from the admission failure, and the trusted-click rule is unchanged', () => {
    const root = join(__dirname, '..', '..', '..')
    const listen = readFileSync(join(root, 'renderer', 'src', 'lib', 'listen-broker-transport.ts'), 'utf8')
    expect(listen).toMatch(/failAdmittedCapture\(admissionDeniedMessage\(/)
    const preload = readFileSync(join(root, 'preload', 'index.ts'), 'utf8')
    expect(preload).toMatch(/if \(!event\.isTrusted\) return/)
    expect(preload).toMatch(/lastMeetingStartDenial/)
  })
})

describe('the Listen chip offers the inline one-button fix, not a dead error', () => {
  it('Bar renders the shared fix for a permission-degraded them side', () => {
    const bar = readFileSync(join(__dirname, '..', 'components', 'Bar.tsx'), 'utf8')
    expect(bar).toMatch(/captureDegraded\.permission && <CaptureRightFix right="meetingAudio"/)
  })
})

describe('a live meeting blocks the meeting-audio tone', () => {
  afterEach(() => {
    setMeetingLive(false)
    vi.unstubAllGlobals()
  })

  it('marks the meeting live only after Listen is admitted, and clears it on a successful stop', async () => {
    const inner = vi.fn(async () => true)
    const api = { setListeningState: inner }
    bindMeetingLiveWatch(() => api)
    bindMeetingLiveWatch(() => api)
    expect(meetingIsLive()).toBe(false)
    await api.setListeningState(true, 10)
    expect(meetingIsLive()).toBe(true)
    expect(inner).toHaveBeenCalledTimes(1)
    await api.setListeningState(false, 10)
    expect(meetingIsLive()).toBe(false)
  })

  it('a refused start does not mark the meeting live, and a failed stop leaves it live', async () => {
    const start = { setListeningState: vi.fn(async () => false) }
    bindMeetingLiveWatch(() => start)
    await start.setListeningState(true)
    expect(meetingIsLive()).toBe(false)
    setMeetingLive(true)
    const stop = { setListeningState: vi.fn(async () => false) }
    bindMeetingLiveWatch(() => stop)
    await stop.setListeningState(false)
    expect(meetingIsLive()).toBe(true)
  })

  it('does not wrap a frozen bridge, and still wraps a later writable one', async () => {
    const frozenInner = vi.fn(async () => true)
    const frozen = { setListeningState: frozenInner }
    Object.freeze(frozen)
    bindMeetingLiveWatch(() => frozen)
    await frozen.setListeningState(true)
    expect(meetingIsLive()).toBe(false)
    expect(frozen.setListeningState).toBe(frozenInner)
    const inner = vi.fn(async () => true)
    const api = { setListeningState: inner }
    bindMeetingLiveWatch(() => api)
    await api.setListeningState(true, 4)
    expect(meetingIsLive()).toBe(true)
    expect(inner).toHaveBeenCalledTimes(1)
  })

  it('reads the listening bar or the right-edge meeting controls, and a broken document is not live', () => {
    setMeetingLive(false)
    vi.stubGlobal('document', {
      querySelector: () => {
        throw new Error('no document')
      }
    })
    expect(meetingIsLive()).toBe(false)
    vi.stubGlobal('document', {
      querySelector: (selector: string) => (selector === '[data-bar-listening="true"]' ? {} : null)
    })
    expect(meetingIsLive()).toBe(true)
    setMeetingLive(false)
    vi.stubGlobal('document', {
      querySelector: (selector: string) => (selector === '[aria-label="Meeting controls"]' ? {} : null)
    })
    expect(meetingIsLive()).toBe(true)
  })
})

describe('preload pin', () => {
  it('channel names are the shared contract', () => {
    const src = readFileSync(join(__dirname, '..', '..', '..', 'preload', 'capture-rights.ts'), 'utf8')
    for (const channel of Object.values(CAPTURE_RIGHTS_IPC)) expect(src).toContain(`'${channel}'`)
  })
})
