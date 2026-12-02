import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ONBOARDING_COMPOSITOR_OFF_ARG,
  ONBOARDING_COMPOSITOR_OFF_ENV,
  metisPerfFlags,
  onboardingCompositorOff
} from '@shared/perf-onboarding-compositor'
import { IDLE_ORB_OFF_ARG, IDLE_ORB_OFF_ENV } from '@shared/perf-idle-orb'
import { settleCompletedOnboardingCompositor } from './idle-compositor'

interface Node {
  removed: boolean
  paused: number
  remove: () => void
  pause?: () => void
}

function node(canPause = false): Node {
  const item: Node = {
    removed: false,
    paused: 0,
    remove() {
      this.removed = true
    }
  }
  if (canPause) item.pause = () => {
    item.paused += 1
  }
  return item
}

function fakeDoc() {
  const classes = new Set<string>(['exclusive-onboarding-boot'])
  const byId = new Map<string, Node>([
    ['boot-bed', node()],
    ['act1-boot-chrome', node()]
  ])
  const canvas = node()
  const video = node(true)
  const poster = node()
  return {
    classes,
    canvas,
    video,
    poster,
    doc: {
      documentElement: {
        classList: {
          add: (name: string) => classes.add(name),
          remove: (name: string) => classes.delete(name)
        }
      },
      getElementById: (id: string) => byId.get(id) ?? null,
      querySelectorAll: (selector: string) => {
        if (selector.includes('canvas')) return [canvas]
        if (selector.includes('video')) return [video]
        if (selector.includes('poster')) return [poster]
        return []
      }
    }
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('settleCompletedOnboardingCompositor', () => {
  it('leaves Act 1 mounted when onboarding is done but the exclusive tour is still the page', () => {
    const page = fakeDoc()
    settleCompletedOnboardingCompositor(page.doc, true, true)
    expect(page.canvas.removed).toBe(false)
    expect(page.video.paused).toBe(0)
    expect(page.classes.has('exclusive-onboarding-boot')).toBe(true)
    expect(page.doc.getElementById('act1-boot-chrome')?.removed).toBe(false)
    expect(page.classes.has('metis-onboarding-settled')).toBe(false)
    expect(page.doc.getElementById('boot-bed')?.removed).toBe(true)
  })

  it('does not clear a settled mark or the tour while that exclusive page is still booting', () => {
    const page = fakeDoc()
    page.classes.add('metis-onboarding-settled')
    settleCompletedOnboardingCompositor(page.doc, false, undefined, true)
    expect(page.classes.has('metis-onboarding-settled')).toBe(true)
    expect(page.doc.getElementById('boot-bed')?.removed).toBe(false)
    expect(page.canvas.removed).toBe(false)
    expect(page.video.paused).toBe(0)
    expect(page.classes.has('exclusive-onboarding-boot')).toBe(true)
    expect(page.doc.getElementById('act1-boot-chrome')?.removed).toBe(false)
  })

  it('keeps Act 1 when the poster bed throws during an exclusive boot', () => {
    const page = fakeDoc()
    const bed = page.doc.getElementById('boot-bed')
    if (bed) {
      bed.remove = () => {
        throw new Error('bed')
      }
    }
    expect(() => settleCompletedOnboardingCompositor(page.doc, true, undefined, true)).not.toThrow()
    expect(page.canvas.removed).toBe(false)
    expect(page.video.paused).toBe(0)
    expect(page.classes.has('exclusive-onboarding-boot')).toBe(true)
    expect(page.classes.has('metis-onboarding-settled')).toBe(false)
    expect(page.doc.getElementById('act1-boot-chrome')?.removed).toBe(false)
  })

  it('stops leftover tour layers when onboarding is done', () => {
    const page = fakeDoc()
    settleCompletedOnboardingCompositor(page.doc, true)
    expect(page.classes.has('exclusive-onboarding-boot')).toBe(false)
    expect(page.classes.has('metis-onboarding-settled')).toBe(true)
    expect(page.doc.getElementById('boot-bed')?.removed).toBe(true)
    expect(page.doc.getElementById('act1-boot-chrome')?.removed).toBe(true)
    expect(page.canvas.removed).toBe(true)
    expect(page.video.paused).toBe(1)
    expect(page.video.removed).toBe(false)
  })

  it('does not strip the tour when onboarding is not done, including a replay', () => {
    const page = fakeDoc()
    settleCompletedOnboardingCompositor(page.doc, true)
    settleCompletedOnboardingCompositor(page.doc, false)
    expect(page.classes.has('metis-onboarding-settled')).toBe(false)
    expect(page.classes.has('exclusive-onboarding-boot')).toBe(false)
    const fresh = fakeDoc()
    settleCompletedOnboardingCompositor(fresh.doc, false)
    expect(fresh.doc.getElementById('boot-bed')?.removed).toBe(false)
    expect(fresh.canvas.removed).toBe(false)
    expect(fresh.video.paused).toBe(0)
  })

  it('restores the old poster-only removal when the kill switch is exactly 1', () => {
    const page = fakeDoc()
    settleCompletedOnboardingCompositor(page.doc, true, { envValue: '1' })
    expect(page.doc.getElementById('boot-bed')?.removed).toBe(true)
    expect(page.classes.has('metis-onboarding-settled')).toBe(false)
    expect(page.classes.has('exclusive-onboarding-boot')).toBe(true)
    expect(page.doc.getElementById('act1-boot-chrome')?.removed).toBe(false)
    expect(page.canvas.removed).toBe(false)
    expect(page.video.paused).toBe(0)
    const bridged = fakeDoc()
    settleCompletedOnboardingCompositor(bridged.doc, true, { bridged: true })
    expect(bridged.classes.has('metis-onboarding-settled')).toBe(false)
    expect(bridged.doc.getElementById('boot-bed')?.removed).toBe(true)
    for (const envValue of ['', '0', 'true', 'yes', ' 1']) {
      const again = fakeDoc()
      settleCompletedOnboardingCompositor(again.doc, true, { envValue })
      expect(again.classes.has('metis-onboarding-settled')).toBe(true)
    }
  })

  it('builds the preload perf bridge only for exact kill switches', () => {
    expect(metisPerfFlags({}, [])).toBeNull()
    expect(metisPerfFlags({ [IDLE_ORB_OFF_ENV]: '1' }, [])).toEqual({ idleOrbOff: true })
    expect(metisPerfFlags({ [ONBOARDING_COMPOSITOR_OFF_ENV]: '1' }, [])).toEqual({
      onboardingCompositorOff: true
    })
    expect(metisPerfFlags({
      [IDLE_ORB_OFF_ENV]: '1',
      [ONBOARDING_COMPOSITOR_OFF_ENV]: '1'
    }, [])).toEqual({ idleOrbOff: true, onboardingCompositorOff: true })
    for (const value of ['', '0', 'true', 'yes', ' 1']) {
      expect(metisPerfFlags({ [IDLE_ORB_OFF_ENV]: value, [ONBOARDING_COMPOSITOR_OFF_ENV]: value }, [])).toBeNull()
    }
    expect(metisPerfFlags({}, [IDLE_ORB_OFF_ARG, ONBOARDING_COMPOSITOR_OFF_ARG])).toEqual({
      idleOrbOff: true,
      onboardingCompositorOff: true
    })
    expect(metisPerfFlags({}, [`${ONBOARDING_COMPOSITOR_OFF_ARG}=1`, `${IDLE_ORB_OFF_ARG}=1`])).toBeNull()
  })

  it('reads the launch argument and the preload bridge, and ignores a lookalike argument', () => {
    expect(onboardingCompositorOff({ envValue: '1' })).toBe(true)
    expect(onboardingCompositorOff({ argv: ['app', ONBOARDING_COMPOSITOR_OFF_ARG] })).toBe(true)
    expect(onboardingCompositorOff({ bridged: true })).toBe(true)
    expect(onboardingCompositorOff({ argv: [`${ONBOARDING_COMPOSITOR_OFF_ARG}=1`] })).toBe(false)
    expect(onboardingCompositorOff({})).toBe(false)
    expect(onboardingCompositorOff({ envValue: 'true', bridged: false })).toBe(false)
  })

  it('survives a missing bed, a video without pause, and a reduced-motion page', () => {
    const classes = new Set<string>()
    const bare = node()
    const doc = {
      documentElement: {
        classList: {
          add: (name: string) => classes.add(name),
          remove: (name: string) => classes.delete(name)
        }
      },
      getElementById: () => null,
      querySelectorAll: (selector: string) => (selector.includes('video') ? [bare] : [])
    }
    expect(() => settleCompletedOnboardingCompositor(doc, true)).not.toThrow()
    expect(classes.has('metis-onboarding-settled')).toBe(true)
    expect(bare.removed).toBe(false)
  })
})
