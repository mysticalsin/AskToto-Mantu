import { describe, expect, it } from 'vitest'
import type { UpdateCheckResult } from '@shared/ipc'
import type { UpdateLifecycleState } from '@shared/update-lifecycle'
import { followLifecycle, rollbackAdvice, updateRowView, type LifecycleSource } from './update-row-view'

const available: UpdateCheckResult = {
  ok: true,
  current: '1.0.0',
  latest: '1.2.0',
  available: true,
  url: 'https://example.invalid/release'
}
const upToDate: UpdateCheckResult = { ok: true, current: '1.2.0', latest: '1.2.0', available: false }
const phase = (p: UpdateLifecycleState['phase'], version?: string): UpdateLifecycleState =>
  version ? { phase: p, version } : { phase: p }

describe('rollbackAdvice: what a quarantined install is told', () => {
  it('links the previous version, or sends a company-managed PC to IT when main gives no link', () => {
    const rollbackUrl = 'https://github.com/mysticalsin/Metis-Releases/releases/tag/v1.0.0'
    expect(rollbackAdvice({ phase: 'helpers-quarantined', rollbackUrl })).toBe('link')
    expect(rollbackAdvice({ phase: 'helpers-quarantined' })).toBe('ask-it')
    expect(rollbackAdvice({ phase: 'idle' })).toBe('none')
  })

  it('says nothing failed when the check only took too long', () => {
    const helpers = [{ id: 'reverify', result: 'skipped' as const, reason: 'timeout' }]
    expect(rollbackAdvice({ phase: 'helpers-quarantined', helpers })).toBe('none')
  })

  it('points a Store copy at the Store', () => {
    const state = { phase: 'helpers-quarantined' as const, channel: 'store' as const }
    expect(rollbackAdvice(state)).toBe('store')
  })
})

// The row used to keep its own phase, so it disagreed with main's lifecycle after a remount or an event race.
describe('updateRowView: the row is a function of main lifecycle', () => {
  it('a download that finished while Settings was closed offers Install, never Download', () => {
    expect(updateRowView(phase('ready', '1.2.0'), available)).toMatchObject({
      primary: 'install',
      version: '1.2.0',
      link: 'none'
    })
  })

  it('a deferred install still offers Install', () => {
    expect(updateRowView(phase('install-deferred', '1.2.0'), available).primary).toBe('install')
  })

  it('a remount mid-download shows progress, not a second Download button', () => {
    expect(updateRowView(phase('downloading', '1.2.0'), available)).toMatchObject({
      primary: 'progress',
      link: 'none'
    })
  })

  it('verification shows its own state with no download button', () => {
    expect(updateRowView(phase('verifying', '1.2.0'), available)).toMatchObject({ primary: 'verifying', link: 'none' })
  })

  it('after a failed download the download-page fallback stays visible and the row is not downloading', () => {
    const view = updateRowView(phase('error'), available)
    expect(view.primary).not.toBe('progress')
    expect(view.link).toBe('fallback')
  })

  it('a failed verification offers the fallback link and a retry', () => {
    expect(updateRowView(phase('verify-failed', '1.2.0'), available)).toMatchObject({
      primary: 'download',
      link: 'fallback'
    })
  })

  it('an idle lifecycle with a newer release offers Download and the secondary link', () => {
    expect(updateRowView(phase('idle'), available)).toMatchObject({
      primary: 'download',
      version: '1.2.0',
      link: 'secondary',
      upToDate: false
    })
  })

  it('a build that cannot self-install gets only the fallback link', () => {
    expect(updateRowView(phase('available', '1.2.0'), available, true)).toMatchObject({
      primary: 'none',
      link: 'fallback',
      upToDate: false
    })
  })

  it('says up to date only when the check agreed and nothing is staged', () => {
    expect(updateRowView(phase('current'), upToDate).upToDate).toBe(true)
    expect(updateRowView(phase('ready', '1.2.0'), upToDate).upToDate).toBe(false)
    expect(updateRowView(phase('idle'), null).upToDate).toBe(false)
  })

  it('a failed check offers nothing', () => {
    const failed: UpdateCheckResult = { ok: false, current: '1.0.0', error: 'offline' }
    expect(updateRowView(phase('idle'), failed)).toMatchObject({ primary: 'none', link: 'none', upToDate: false })
  })

  it('the lifecycle phase alone selects the fallback: same check result, error shows it, idle does not', () => {
    expect(updateRowView(phase('idle'), available).link).toBe('secondary')
    expect(updateRowView(phase('error'), available).link).toBe('fallback')
    expect(updateRowView(phase('verify-failed', '1.2.0'), available).link).toBe('fallback')
    expect(updateRowView(phase('available', '1.2.0'), available).link).toBe('secondary')
  })

  it('installing offers no control', () => {
    expect(updateRowView(phase('installing', '1.2.0'), available)).toMatchObject({
      primary: 'none',
      link: 'none',
      upToDate: false
    })
  })
})

describe('followLifecycle: an older snapshot never overwrites a newer push', () => {
  const source = (): {
    src: LifecycleSource
    resolveGet: (s: UpdateLifecycleState) => void
    push: (s: UpdateLifecycleState) => void
    unsubscribed: () => boolean
  } => {
    let resolveGet: (s: UpdateLifecycleState) => void = () => {}
    let listener: (s: UpdateLifecycleState) => void = () => {}
    let off = false
    return {
      src: {
        getUpdateState: () => new Promise((res) => (resolveGet = res)),
        onUpdateState: (l) => {
          listener = l
          return () => {
            off = true
          }
        }
      },
      resolveGet: (s) => resolveGet(s),
      push: (s) => listener(s),
      unsubscribed: () => off
    }
  }
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

  it('applies the snapshot when nothing was pushed', async () => {
    const s = source()
    const seen: string[] = []
    followLifecycle(s.src, (st) => seen.push(st.phase))
    s.resolveGet(phase('ready', '1.2.0'))
    await settle()
    expect(seen).toEqual(['ready'])
  })

  it('drops a snapshot that resolves after a push', async () => {
    const s = source()
    const seen: string[] = []
    followLifecycle(s.src, (st) => seen.push(st.phase))
    s.push(phase('downloading', '1.2.0'))
    s.resolveGet(phase('available', '1.2.0'))
    await settle()
    expect(seen).toEqual(['downloading'])
  })

  it('stops listening and drops a late snapshot once unmounted', async () => {
    const s = source()
    const seen: string[] = []
    const stop = followLifecycle(s.src, (st) => seen.push(st.phase))
    stop()
    s.resolveGet(phase('ready', '1.2.0'))
    await settle()
    expect(s.unsubscribed()).toBe(true)
    expect(seen).toEqual([])
  })
})
