import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')

import { IDLE_ORB_OFF_ARG } from '@shared/perf-idle-orb'
import { bootWindowOptions, bootWindowVariant, bootWindowYield, rendererDeviceTier } from './boot-window-rendering'
import { projectEvent } from './infra/observability/projection'

/** BOOT_WINDOW_VARIANT as a fresh import resolves it, under the given build identity and QA variable value. */
async function launchVariant(qaIdentity: boolean, value: string): Promise<string> {
  vi.resetModules()
  vi.doMock('./qa-identity', () => ({ QA_IDENTITY_BUILD: qaIdentity }))
  vi.stubEnv('METIS_QA_WINDOW_VARIANT', value)
  return (await import('./boot-window-rendering')).BOOT_WINDOW_VARIANT
}

describe('the boot window variant (M2-0516)', () => {
  afterEach(() => {
    vi.doUnmock('./qa-identity')
    vi.unstubAllEnvs()
  })

  it('is always shipped in a shipping build, whatever the QA variable says', async () => {
    expect(await launchVariant(false, 'paint-when-hidden')).toBe('shipped')
    expect(await launchVariant(false, 'prewarm-view')).toBe('shipped')
  })

  it('is the variable’s variant in the QA-identity build', async () => {
    expect(await launchVariant(true, 'spellcheck-off')).toBe('spellcheck-off')
    expect(await launchVariant(true, 'prewarm-spellchecker')).toBe('prewarm-spellchecker')
  })

  it('is shipped for an unset, empty or unknown value', () => {
    for (const value of [undefined, '', 'transparent', 'SHIPPED']) expect(bootWindowVariant(value)).toBe('shipped')
    expect(bootWindowVariant('shipped')).toBe('shipped')
  })

  it('reaches the audit trail with the constructor stage, and the navigation stage is admitted too', () => {
    const bootId = '123e4567-e89b-42d3-a456-426614174000'
    const construct = {
      bootId,
      stage: 'createWindow.construct',
      ms: 700,
      transparent: true,
      windowVariant: 'prewarm-spellchecker'
    }
    expect(projectEvent('app.boot.stage', construct)).toEqual(construct)
    expect(projectEvent('app.boot.stage', { ...construct, windowVariant: 'not-a-variant' })).not.toHaveProperty(
      'windowVariant'
    )
    // M2-0519: the view prewarm ships, so it is no longer a variant of its own.
    expect(projectEvent('app.boot.stage', { ...construct, windowVariant: 'prewarm-view' })).not.toHaveProperty(
      'windowVariant'
    )
    expect(projectEvent('app.boot.stage', { bootId, stage: 'createWindow.navigate', ms: 30 })).toEqual({
      bootId,
      stage: 'createWindow.navigate',
      ms: 30
    })
  })

  it('reaches the audit trail with the prewarm stage, its chrome and variant (M2-0519)', () => {
    const prewarm = {
      bootId: '123e4567-e89b-42d3-a456-426614174000',
      stage: 'createWindow.prewarm',
      ms: 93,
      transparent: false,
      windowVariant: 'shipped'
    }
    expect(projectEvent('app.boot.stage', prewarm)).toEqual(prewarm)
  })
})

describe('bootWindowOptions (M2-0516)', () => {
  it('sets no option for shipped or a prewarm variant, so the window is exactly its inline options', () => {
    for (const variant of ['shipped', 'prewarm-spellchecker'] as const) {
      expect(bootWindowOptions(variant)).toEqual({ window: {}, webPreferences: {} })
    }
  })

  it('changes exactly one constructor option per option variant', () => {
    expect(bootWindowOptions('spellcheck-off')).toEqual({ window: {}, webPreferences: { spellcheck: false } })
    expect(bootWindowOptions('paint-when-hidden')).toEqual({
      window: { paintWhenInitiallyHidden: true },
      webPreferences: {}
    })
  })

  it('adds the coach QA launch argument only to an unpackaged run started with the harness flag', () => {
    const qa = { webPreferences: { additionalArguments: ['--metis-coach-qa'] } }
    expect(bootWindowOptions('shipped', { isPackaged: false, flag: '1' })).toMatchObject(qa)
    expect(bootWindowOptions('spellcheck-off', { isPackaged: false, flag: '1' }).webPreferences).toEqual({
      spellcheck: false,
      additionalArguments: ['--metis-coach-qa']
    })
    for (const coach of [
      { isPackaged: true, flag: '1' },
      { isPackaged: false, flag: undefined },
      { isPackaged: false, flag: '0' },
      { isPackaged: false, flag: 'true' },
      { isPackaged: undefined, flag: '1' }
    ]) {
      expect(bootWindowOptions('shipped', coach)).toEqual({ window: {}, webPreferences: {} })
    }
  })

  it('004-US2-AS1: appends the device tier argument after any kill switch, in every variant', () => {
    const shipped = { isPackaged: true, flag: undefined }
    expect(bootWindowOptions('shipped', shipped, undefined, undefined, 'low-end').webPreferences).toEqual({
      additionalArguments: ['--metis-device-tier=low-end']
    })
    expect(bootWindowOptions('spellcheck-off', shipped, '1', undefined, 'ultra-low-end').webPreferences).toEqual({
      spellcheck: false,
      additionalArguments: [IDLE_ORB_OFF_ARG, '--metis-device-tier=ultra-low-end']
    })
    expect(bootWindowOptions('shipped', shipped, undefined, undefined, undefined)).toEqual({
      window: {},
      webPreferences: {}
    })
  })

  it('004-US2-AS1: the renderer is told the tier on win32 only, so other platforms keep the navigator heuristic', () => {
    for (const tier of ['ultra-low-end', 'low-end', 'mid-range', 'high-end'] as const) {
      expect(rendererDeviceTier('win32', tier)).toBe(tier)
      expect(rendererDeviceTier('darwin', tier)).toBeUndefined()
      expect(rendererDeviceTier('linux', tier)).toBeUndefined()
    }
  })

  it('adds the idle-orb kill switch argument only for the exact value 1', () => {
    const shipped = { isPackaged: true, flag: undefined }
    expect(bootWindowOptions('shipped', shipped, '1').webPreferences).toEqual({
      additionalArguments: [IDLE_ORB_OFF_ARG]
    })
    expect(bootWindowOptions('spellcheck-off', shipped, '1').webPreferences).toEqual({
      spellcheck: false,
      additionalArguments: [IDLE_ORB_OFF_ARG]
    })
    expect(bootWindowOptions('paint-when-hidden', shipped, '1')).toEqual({
      window: { paintWhenInitiallyHidden: true },
      webPreferences: { additionalArguments: [IDLE_ORB_OFF_ARG] }
    })
    expect(
      bootWindowOptions('shipped', { isPackaged: false, flag: '1' }, '1').webPreferences.additionalArguments
    ).toEqual(['--metis-coach-qa', IDLE_ORB_OFF_ARG])
    for (const value of [undefined, '', '0', 'true', 'yes', ' 1']) {
      expect(bootWindowOptions('shipped', shipped, value)).toEqual({ window: {}, webPreferences: {} })
    }
  })

  it('adds the onboarding compositor kill switch argument only for the exact value 1', () => {
    const shipped = { isPackaged: true, flag: undefined }
    const arg = '--metis-perf-onboarding-compositor-off'
    expect(bootWindowOptions('shipped', shipped, undefined, '1').webPreferences.additionalArguments).toEqual([arg])
    expect(bootWindowOptions('shipped', shipped, '1', '1').webPreferences.additionalArguments).toEqual([
      IDLE_ORB_OFF_ARG,
      arg
    ])
    for (const value of [undefined, '', '0', 'true', 'yes', ' 1']) {
      expect(bootWindowOptions('shipped', shipped, undefined, value)).toEqual({ window: {}, webPreferences: {} })
    }
  })
})

describe('bootWindowYield (M2-0516)', () => {
  /** A yield that records itself, and prewarms that record themselves, in one shared order. */
  function recorder() {
    const order: string[] = []
    const prewarms = { spellchecker: () => order.push('spellchecker'), view: () => order.push('view') }
    const yieldTask = async (): Promise<void> => {
      order.push('yield')
    }
    return { order, prewarms, yieldTask }
  }

  it('prewarms a bare web contents for shipped and every option variant (M2-0519)', async () => {
    const { order, prewarms, yieldTask } = recorder()
    for (const variant of ['shipped', 'spellcheck-off', 'paint-when-hidden'] as const) {
      await bootWindowYield(variant, prewarms, yieldTask, vi.fn())()
    }
    expect(order).toEqual(['yield', 'view', 'yield', 'yield', 'view', 'yield', 'yield', 'view', 'yield'])
  })

  it('runs the prewarm in a task of its own between the caller’s and the constructor’s, once', async () => {
    const { order, prewarms, yieldTask } = recorder()
    const beforeWindow = bootWindowYield('prewarm-spellchecker', prewarms, yieldTask, vi.fn())
    await beforeWindow()
    expect(order).toEqual(['yield', 'spellchecker', 'yield'])
    await beforeWindow()
    expect(order).toEqual(['yield', 'spellchecker', 'yield', 'yield'])
  })

  it('prewarms a bare web contents for the shipped window, once', async () => {
    const { order, prewarms, yieldTask } = recorder()
    const beforeWindow = bootWindowYield('shipped', prewarms, yieldTask, vi.fn())
    await beforeWindow()
    expect(order).toEqual(['yield', 'view', 'yield'])
    await beforeWindow()
    expect(order).toEqual(['yield', 'view', 'yield', 'yield'])
  })

  it('reports a prewarm that throws and still yields to the constructor', async () => {
    const { order, yieldTask } = recorder()
    const error = new Error('no web contents')
    const fail = vi.fn()
    const throwing = {
      spellchecker: vi.fn(),
      view: () => {
        throw error
      }
    }
    await bootWindowYield('shipped', throwing, yieldTask, fail)()
    expect(fail).toHaveBeenCalledExactlyOnceWith(error)
    expect(order).toEqual(['yield', 'yield'])
  })

  it('hands the prewarm’s own duration to measured, once, thrown or not (M2-0519)', async () => {
    const { yieldTask } = recorder()
    let clock = 1_000
    const now = (): number => clock
    const slowView = { spellchecker: vi.fn(), view: () => void (clock += 93) }
    const measured = vi.fn()
    const beforeWindow = bootWindowYield('shipped', slowView, yieldTask, vi.fn(), measured, now)
    await beforeWindow()
    await beforeWindow()
    expect(measured).toHaveBeenCalledExactlyOnceWith(93)

    const throwing = {
      spellchecker: vi.fn(),
      view: () => {
        clock += 40
        throw new Error('no web contents')
      }
    }
    const measuredThrow = vi.fn()
    await bootWindowYield('shipped', throwing, yieldTask, vi.fn(), measuredThrow, now)()
    expect(measuredThrow).toHaveBeenCalledExactlyOnceWith(40)
  })
})
