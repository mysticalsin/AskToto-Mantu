import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountComponent, type Mounted } from '../test-helpers/hook-runtime'
import { useBrainEntityNames } from './entity-names'
import { useSettingsWindowMode } from './overlay-window-effects'
import { useRecoveredDraftCount } from './recovered-draft-count'
import { useOrgCoachingOff } from './live-coach/use-org-coaching'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const windowMode = vi.fn(async () => undefined)
const brainEntityNames = vi.fn(async () => ({ names: [] as string[] }))
const recoveredDraftCount = vi.fn(async () => ({ count: 0, revision: 0 }))
const onTranscriptsRecovered = vi.fn(() => () => undefined)
const orgCoachingOff = vi.fn(async () => false)

let mounted: Mounted<Record<string, never>> | null = null
let names: { refresh: () => void } | null = null
let coachingOff = false

function NamesHarness(): null {
  names = useBrainEntityNames()
  return null
}

function ModeHarness(): null {
  useSettingsWindowMode('answer')
  return null
}

function DraftHarness(): null {
  useRecoveredDraftCount(false, '')
  return null
}

function OrgHarness(): null {
  coachingOff = useOrgCoachingOff()
  return null
}

function boot(search: string, harness: () => null): void {
  vi.stubGlobal('location', { search })
  vi.stubGlobal('window', {
    toto: {
      windowMode,
      brainEntityNames,
      recoveredDraftCount,
      onTranscriptsRecovered,
      liveCoach: { orgCoachingOff }
    }
  })
  mounted = mountComponent(harness, {})
}

afterEach(() => {
  mounted?.unmount()
  mounted = null
  names = null
  vi.unstubAllGlobals()
  windowMode.mockClear()
  brainEntityNames.mockClear()
  recoveredDraftCount.mockClear()
  onTranscriptsRecovered.mockClear()
  orgCoachingOff.mockClear()
})

describe('secondary windows stop calling channels they must not', () => {
  it('the main window calls window:mode', () => {
    boot('', ModeHarness)
    expect(windowMode).toHaveBeenCalledWith('bar')
  })

  it('the onboarding window calls window:mode', () => {
    boot('?exclusiveOnboarding=1', ModeHarness)
    expect(windowMode).toHaveBeenCalledWith('bar')
  })

  it('the coach pin does not call window:mode', () => {
    boot('?surface=coach&exclusiveOnboarding=1', ModeHarness)
    expect(windowMode).not.toHaveBeenCalled()
  })

  it('the main window calls brain:entityNames', () => {
    boot('', NamesHarness)
    names?.refresh()
    expect(brainEntityNames).toHaveBeenCalledTimes(1)
  })

  it('the onboarding window does not call brain:entityNames', () => {
    boot('?exclusiveOnboarding=1', NamesHarness)
    names?.refresh()
    expect(brainEntityNames).not.toHaveBeenCalled()
  })

  it('the coach pin does not call brain:entityNames', () => {
    boot('?surface=coach', NamesHarness)
    names?.refresh()
    expect(brainEntityNames).not.toHaveBeenCalled()
  })

  it('the main window calls transcript:recoveredDraftCount', () => {
    boot('', DraftHarness)
    expect(recoveredDraftCount).toHaveBeenCalledTimes(1)
  })

  it('the onboarding window does not call transcript:recoveredDraftCount', () => {
    boot('?exclusiveOnboarding=1', DraftHarness)
    expect(recoveredDraftCount).not.toHaveBeenCalled()
  })

  it('the coach pin does not call transcript:recoveredDraftCount', () => {
    boot('?surface=coach&exclusiveOnboarding=1', DraftHarness)
    expect(recoveredDraftCount).not.toHaveBeenCalled()
  })

  it('the coach pin still calls live-coach:org-status', async () => {
    boot('?surface=coach', OrgHarness)
    await mounted?.settle()
    expect(orgCoachingOff).toHaveBeenCalledTimes(1)
    expect(coachingOff).toBe(false)
  })

  it('the onboarding window still calls live-coach:org-status', async () => {
    boot('?exclusiveOnboarding=1', OrgHarness)
    await mounted?.settle()
    expect(orgCoachingOff).toHaveBeenCalledTimes(1)
  })
})
