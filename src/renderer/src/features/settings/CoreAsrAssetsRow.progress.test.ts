/**
 * Transcription-file download follows progress events. A status read is only the fallback after 5s of silence.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUNDLE_NETWORK } from '@shared/bundle-response'
import type { AsrAssetsStatus, ImportAssetsProgress } from '@shared/ipc'
import { mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { CoreAsrAssetsRow } from './CoreAsrAssetsRow'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

/** Required silence before a fallback status read. Pinned here so a shorter wait fails these tests. */
const SILENCE_MS = 5_000

type RowProps = { initialStatus?: AsrAssetsStatus | null }
type ProgressListener = (progress: ImportAssetsProgress) => void

const snapshot = (progress: number, status: AsrAssetsStatus['status'] = 'downloading'): AsrAssetsStatus => ({
  ready: status === 'ready',
  status,
  progress,
  label: status === 'ready' ? 'Transcription files ready' : 'Getting transcription files…'
})

let listeners: ProgressListener[] = []
let unsubscribe: ReturnType<typeof vi.fn>
let asrAssetsStatus: ReturnType<typeof vi.fn<() => Promise<AsrAssetsStatus>>>
let mounted: Mounted<RowProps> | null = null

function installWindow(withProgress: boolean): void {
  listeners = []
  unsubscribe = vi.fn()
  asrAssetsStatus = vi.fn<() => Promise<AsrAssetsStatus>>(async () => snapshot(0.1))
  const toto: {
    asrAssetsStatus: typeof asrAssetsStatus
    onImportAssetsProgress?: (cb: ProgressListener) => () => void
  } = { asrAssetsStatus }
  if (withProgress) {
    toto.onImportAssetsProgress = (cb) => {
      listeners.push(cb)
      return () => {
        unsubscribe()
        listeners = listeners.filter((listener) => listener !== cb)
      }
    }
  }
  vi.stubGlobal('window', {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    toto
  })
}

function emit(progress: ImportAssetsProgress): void {
  for (const listener of [...listeners]) listener(progress)
}

function mount(initialStatus: AsrAssetsStatus | null): Mounted<RowProps> {
  mounted?.unmount()
  mounted = mountComponent(CoreAsrAssetsRow as (props: RowProps) => unknown, { initialStatus })
  return mounted
}

function shownPercent(m: Mounted<RowProps>): number {
  const bar = m.one((el) => el.props.role === 'progressbar', 'transcription progress')
  return bar.props['aria-valuenow'] as number
}

/** Mounts an in-flight download and waits until the opening status read has landed. */
async function settled(): Promise<Mounted<RowProps>> {
  asrAssetsStatus.mockResolvedValue(snapshot(0.25))
  const m = mount(snapshot(0.2))
  await m.settle()
  expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
  expect(shownPercent(m)).toBe(25)
  return m
}

beforeEach(() => {
  mounted = null
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  installWindow(true)
})

afterEach(() => {
  mounted?.unmount()
  mounted = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('CoreAsrAssetsRow download progress', () => {
  it('does not poll status on a 1s cadence while progress events arrive', async () => {
    const m = await settled()
    for (let step = 1; step <= 12; step += 1) {
      await vi.advanceTimersByTimeAsync(500)
      emit(snapshot(step / 20))
      await m.settle()
    }
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    expect(shownPercent(m)).toBe(60)
    expect(listeners).toHaveLength(1)
    expect(unsubscribe).not.toHaveBeenCalled()
  })

  it('polls status once when no progress event arrives for 5s', async () => {
    const m = await settled()
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
  })

  it('clears the progress subscription and every timer on unmount', async () => {
    const m = await settled()
    expect(listeners).toHaveLength(1)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    m.unmount()
    mounted = null
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(listeners).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
    emit(snapshot(0.9))
    await vi.advanceTimersByTimeAsync(SILENCE_MS * 2)
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
  })

  it('resets the 5s fallback when a progress event arrives', async () => {
    const m = await settled()
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 100)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    emit(snapshot(0.4))
    await m.settle()
    expect(shownPercent(m)).toBe(40)
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    expect(shownPercent(m)).toBe(40)
    await vi.advanceTimersByTimeAsync(1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
    expect(shownPercent(m)).toBe(25)
  })

  it('polls again after another 5s of silence while the download is still running', async () => {
    const m = await settled()
    await vi.advanceTimersByTimeAsync(SILENCE_MS)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(3)
    expect(shownPercent(m)).toBe(25)
  })

  it('a late status read does not overwrite a newer progress event', async () => {
    let release: (status: AsrAssetsStatus) => void = () => {
      throw new Error('status read was not started')
    }
    asrAssetsStatus.mockImplementation(
      () =>
        new Promise<AsrAssetsStatus>((resolve) => {
          release = resolve
        })
    )
    const m = mount(snapshot(0.1))
    await m.settle()
    expect(shownPercent(m)).toBe(10)
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    emit(snapshot(0.55))
    await m.settle()
    expect(shownPercent(m)).toBe(55)
    release(snapshot(0.1))
    await m.settle()
    expect(shownPercent(m)).toBe(55)
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
  })

  it('a ready progress event ends the watch without a status poll', async () => {
    const m = await settled()
    await vi.advanceTimersByTimeAsync(1_500)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    emit(snapshot(1, 'ready'))
    await m.settle()
    expect(m.text()).toContain('Transcription files ready.')
    expect(listeners).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(SILENCE_MS * 2)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
  })

  it('a silent fallback read that reports ready settles and stops', async () => {
    const m = await settled()
    asrAssetsStatus.mockResolvedValue(snapshot(1, 'ready'))
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
    expect(m.text()).toContain('Transcription files ready.')
    expect(m.all().some((el) => el.props.role === 'progressbar')).toBe(false)
    expect(listeners).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(SILENCE_MS * 2)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
  })

  it('falls back after 5s when the progress subscription is missing', async () => {
    installWindow(false)
    asrAssetsStatus.mockResolvedValue(snapshot(0.25))
    const m = mount(snapshot(0.2))
    await m.settle()
    expect(listeners).toHaveLength(0)
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
  })

  it('arms the fallback only after status becomes downloading', async () => {
    asrAssetsStatus.mockResolvedValue(snapshot(0.25))
    const m = mount(null)
    expect(listeners).toHaveLength(0)
    expect(m.text()).toContain('Checking transcription files…')
    await m.settle()
    expect(listeners).toHaveLength(1)
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    expect(shownPercent(m)).toBe(25)
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
  })

  it('an error progress event stops the watch without a status poll', async () => {
    const m = await settled()
    await vi.advanceTimersByTimeAsync(1_500)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    emit({
      status: 'error',
      progress: 0,
      label: 'Transcription files could not be read. Try again.'
    })
    await m.settle()
    expect(m.text()).toContain('Transcription files could not be read. Try again.')
    expect(m.all().some((el) => el.props.role === 'progressbar')).toBe(false)
    expect(listeners).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(SILENCE_MS * 2)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
  })

  it('a progress value outside 0..1 does not start a 1s poll', async () => {
    const m = await settled()
    emit(snapshot(4))
    await m.settle()
    expect(shownPercent(m)).toBe(100)
    emit(snapshot(-2))
    await m.settle()
    expect(shownPercent(m)).toBe(0)
    emit(snapshot(Number.NaN))
    await m.settle()
    expect(m.all().some((el) => el.props.role === 'progressbar')).toBe(true)
    await vi.advanceTimersByTimeAsync(1_500)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
  })

  it('a ready event in the last millisecond cancels the fallback poll', async () => {
    const m = await settled()
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1)
    emit(snapshot(1, 'ready'))
    await m.settle()
    expect(m.text()).toContain('Transcription files ready.')
    expect(listeners).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(SILENCE_MS)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps a progress event that arrives during the fallback read', async () => {
    const m = await settled()
    let release: (status: AsrAssetsStatus) => void = () => {
      throw new Error('fallback read was not started')
    }
    asrAssetsStatus.mockImplementation(
      () =>
        new Promise<AsrAssetsStatus>((resolve) => {
          release = resolve
        })
    )
    await vi.advanceTimersByTimeAsync(SILENCE_MS)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
    expect(shownPercent(m)).toBe(25)
    emit(snapshot(0.7))
    await m.settle()
    expect(shownPercent(m)).toBe(70)
    release(snapshot(0.25))
    await m.settle()
    expect(shownPercent(m)).toBe(70)
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
  })

  it('a rejected status read shows the failure and stops the watch', async () => {
    const m = await settled()
    asrAssetsStatus.mockRejectedValue(new Error('The reader gave up.'))
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
    expect(m.text()).toContain('The reader gave up.')
    expect(m.text()).toContain('Check again')
    expect(listeners).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(SILENCE_MS * 2)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
  })

  it('an idle fallback read stops the watch', async () => {
    const m = await settled()
    asrAssetsStatus.mockResolvedValue(snapshot(0, 'idle'))
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
    expect(m.text()).toContain('Select Try again')
    expect(listeners).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(SILENCE_MS)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
  })

  it('a hung status read settles once and does not start another poll', async () => {
    const m = await settled()
    asrAssetsStatus.mockImplementation(() => new Promise<AsrAssetsStatus>(() => {}))
    await vi.advanceTimersByTimeAsync(SILENCE_MS)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
    expect(shownPercent(m)).toBe(25)
    await vi.advanceTimersByTimeAsync(1)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
    expect(m.text()).toContain(BUNDLE_NETWORK)
    expect(m.text()).toContain('Try again')
    expect(m.all().some((el) => el.props.role === 'progressbar')).toBe(false)
    expect(listeners).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(SILENCE_MS * 2)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
  })

  it('unmount during the fallback read drops the late result and clears timers', async () => {
    const m = await settled()
    let release: (status: AsrAssetsStatus) => void = () => {
      throw new Error('fallback read was not started')
    }
    asrAssetsStatus.mockImplementation(
      () =>
        new Promise<AsrAssetsStatus>((resolve) => {
          release = resolve
        })
    )
    await vi.advanceTimersByTimeAsync(SILENCE_MS)
    await m.settle()
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
    m.unmount()
    mounted = null
    expect(unsubscribe).toHaveBeenCalled()
    expect(listeners).toHaveLength(0)
    release(snapshot(0.99))
    await vi.advanceTimersByTimeAsync(SILENCE_MS * 2)
    expect(asrAssetsStatus).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })
})
