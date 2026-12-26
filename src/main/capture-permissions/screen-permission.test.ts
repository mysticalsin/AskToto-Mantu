import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PERMISSION_STATE, type PermissionState } from '@shared/screen-permission'
import { createScreenPermission, type ScreenPermissionDeps } from './screen-permission'

// A vi.fn() return value is observed with `.then`, which settles a rejection. openExternal has to be a
// plain function so a refused pane open surfaces as an unhandledRejection when nothing catches it.
const gate = vi.hoisted(() => ({
  openCalls: [] as string[],
  openExternal: (_url: string): Promise<void> => Promise.resolve(),
  getSources: (): Promise<unknown[]> => Promise.resolve([])
}))

vi.mock('electron', () => ({
  app: {
    getVersion: () => '0.0.0-test',
    getName: () => 'Metis',
    getPath: (name: string) => `/tmp/asktoto-test/${name}`,
    isPackaged: false,
    on: () => undefined,
    once: () => undefined,
    isReady: () => true,
    whenReady: () => Promise.resolve()
  },
  shell: { openExternal: (url: string) => gate.openExternal(url), openPath: async () => '' },
  systemPreferences: {
    getMediaAccessStatus: () => 'denied',
    askForMediaAccess: async () => false
  },
  desktopCapturer: { getSources: () => gate.getSources() },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (buffer: Buffer) => buffer.toString()
  }
}))

vi.mock('../store', () => ({
  getSettings: () => ({
    permissionState: {
      screenAskedFor: null,
      screenGrantedFor: null,
      attestedOnAt: 0,
      repairStartedAt: 1,
      repairFailed: false
    }
  }),
  setSettings: () => undefined
}))

vi.mock('../qa-identity', () => ({ QA_IDENTITY_BUILD: false }))

import { resumeScreenRepairOnBoot } from './screen-permission-runtime'

const SCREEN_RECORDING_PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'

async function rejectionReasons(run: () => void): Promise<unknown[]> {
  const reasons: unknown[] = []
  const onRejection = (reason: unknown): void => {
    reasons.push(reason)
  }
  process.on('unhandledRejection', onRejection)
  try {
    run()
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setTimeout(resolve, 0))
  } finally {
    process.off('unhandledRejection', onRejection)
  }
  return reasons
}

function withPlatform(platform: NodeJS.Platform, run: () => void): void {
  const previous = process.platform
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  try {
    run()
  } finally {
    Object.defineProperty(process, 'platform', { value: previous, configurable: true })
  }
}

const CDHASH = 'a'.repeat(40)

function harness(overrides: Partial<ScreenPermissionDeps> = {}, initial: Partial<PermissionState> = {}) {
  let state: PermissionState = { ...DEFAULT_PERMISSION_STATE, ...initial }
  let status = 'denied'
  const writes: PermissionState[] = []
  const deps: ScreenPermissionDeps = {
    platform: 'darwin',
    appVersion: '1.9.7',
    execPath: '/Applications/Metis.app/Contents/MacOS/Metis',
    bundleId: 'com.mantu.asktoto',
    launchedAt: 1_000,
    readStatus: () => status,
    getState: () => state,
    setState: (next) => {
      state = next
      writes.push(next)
    },
    loadIdentity: vi.fn(async () => ({ cdhash: CDHASH, teamId: '', adhoc: true })),
    loadCopies: vi.fn(async () => [
      { path: '/Applications/Metis.app', version: '1.9.7' },
      { path: '/Users/someone/Applications/Metis.app', version: '1.5.4' }
    ]),
    now: () => 5_000,
    ...overrides
  }
  const sp = createScreenPermission(deps)
  return {
    sp,
    deps,
    writes,
    state: () => state,
    setStatus: (s: string) => {
      status = s
    }
  }
}

describe('createScreenPermission', () => {
  it('first ask is let through, then the same build is known to have been asked', () => {
    const h = harness()
    expect(h.sp.diagnose().state).toBe('not-asked')
    h.sp.noteAttempt()
    expect(h.state().screenAskedFor).toEqual({ version: '1.9.7', cdhash: '' })
    expect(h.sp.diagnose().state).toBe('denied')
  })

  it('loads identity and duplicate copies from the helper, excluding the running copy', async () => {
    const h = harness()
    await h.sp.loadInstallFacts()
    expect(h.deps.loadIdentity).toHaveBeenCalledWith('/Applications/Metis.app')
    expect(h.deps.loadCopies).toHaveBeenCalledWith('com.mantu.asktoto')
    expect(h.sp.identity()).toEqual({ version: '1.9.7', cdhash: CDHASH, teamId: '', adhoc: true })
    h.sp.noteAttempt()
    const d = h.sp.diagnose()
    expect(d).toMatchObject({ state: 'not-effective', reasons: ['duplicate-bundles'], action: 'repair' })
    expect(d.duplicates).toEqual([{ path: '/Users/someone/Applications/Metis.app', version: '1.5.4' }])
  })

  it('a success records the build that holds the grant; an update then reads identity-changed', async () => {
    const h = harness()
    await h.sp.loadInstallFacts()
    h.sp.noteOutcome(true)
    expect(h.state().screenGrantedFor).toEqual({ version: '1.9.7', cdhash: CDHASH })

    const next = harness({ appVersion: '1.9.8', loadCopies: async () => [] }, h.state())
    await next.sp.loadInstallFacts()
    expect(next.sp.diagnose()).toMatchObject({
      state: 'not-effective',
      reasons: ['identity-changed'],
      grantedFor: { version: '1.9.7', cdhash: CDHASH }
    })
  })

  it('a repeated success never rewrites the profile', () => {
    const h = harness()
    h.sp.noteOutcome(true)
    h.sp.noteOutcome(true)
    h.sp.noteOutcome(false)
    expect(h.writes).toHaveLength(1)
  })

  it('a status that turns granted mid-process reads needs-relaunch (read at launch)', () => {
    const h = harness()
    h.setStatus('granted')
    expect(h.sp.diagnose().state).toBe('needs-relaunch')
  })

  it('repair forgets per-build facts, so the next attempt asks afresh, and the re-probe is consumed once', () => {
    const h = harness({}, { screenGrantedFor: { version: '1.9.6', cdhash: 'b'.repeat(40) }, attestedOnAt: 10 })
    expect(h.sp.diagnose().state).toBe('not-effective')
    h.sp.noteRepairStarted()
    expect(h.state()).toMatchObject({ screenAskedFor: null, screenGrantedFor: null, attestedOnAt: 0, repairStartedAt: 5_000 })
    expect(h.sp.diagnose().state).toBe('not-asked')
    expect(h.sp.takePendingRepair()).toBe(true)
    expect(h.sp.takePendingRepair()).toBe(false)
  })

  it('a failed repair switches the action to the manual remove-then-add', () => {
    const h = harness({}, { screenGrantedFor: { version: '1.9.6', cdhash: 'b'.repeat(40) } })
    h.sp.noteRepairFailed()
    expect(h.sp.diagnose()).toMatchObject({ state: 'not-effective', action: 'open-settings', repairFailed: true })
  })

  it('attest records the time; after the relaunch a still-denied status is not-effective', () => {
    const h = harness()
    h.sp.attest()
    expect(h.state().attestedOnAt).toBe(5_000)
    const relaunched = harness({ launchedAt: 9_000 }, h.state())
    expect(relaunched.sp.diagnose()).toMatchObject({ state: 'not-effective', reasons: ['attested-then-relaunched'] })
  })

  it('off macOS nothing is loaded or persisted', async () => {
    const h = harness({ platform: 'win32', readStatus: () => 'unknown' })
    await h.sp.loadInstallFacts()
    h.sp.noteAttempt()
    h.sp.noteOutcome(true)
    expect(h.deps.loadIdentity).not.toHaveBeenCalled()
    expect(h.writes).toHaveLength(0)
  })
})

describe('openScreenRecordingPane', () => {
  beforeEach(() => {
    gate.openCalls = []
    gate.openExternal = (url: string) => {
      gate.openCalls.push(url)
      return Promise.resolve()
    }
    gate.getSources = () => Promise.resolve([])
  })

  it('a refused Screen Recording pane open does not become an unhandledRejection', async () => {
    const failure = new Error('no handler')
    gate.openExternal = (url: string) => {
      gate.openCalls.push(url)
      return Promise.reject(failure)
    }
    const reasons = await rejectionReasons(() => withPlatform('darwin', () => resumeScreenRepairOnBoot()))
    expect(gate.openCalls).toEqual([SCREEN_RECORDING_PANE])
    expect(reasons).toEqual([])
  })

  it('a refused pane open whose reason is not an Error does not become an unhandledRejection', async () => {
    gate.openExternal = (url: string) => {
      gate.openCalls.push(url)
      return Promise.reject('refused')
    }
    const reasons = await rejectionReasons(() => withPlatform('darwin', () => resumeScreenRepairOnBoot()))
    expect(gate.openCalls).toEqual([SCREEN_RECORDING_PANE])
    expect(reasons).toEqual([])
  })

  it('a probe that rejects still opens the pane, and that refusal is not an unhandledRejection', async () => {
    const failure = new Error('no handler')
    gate.getSources = () => Promise.reject(new Error('sources unavailable'))
    gate.openExternal = (url: string) => {
      gate.openCalls.push(url)
      return Promise.reject(failure)
    }
    const reasons = await rejectionReasons(() => withPlatform('darwin', () => resumeScreenRepairOnBoot()))
    expect(gate.openCalls).toEqual([SCREEN_RECORDING_PANE])
    expect(reasons).toEqual([])
  })

  it('a pane open that rejects on a later turn does not become an unhandledRejection', async () => {
    const failure = new Error('no handler')
    gate.openExternal = (url: string) => {
      gate.openCalls.push(url)
      return Promise.resolve().then(() => Promise.reject(failure))
    }
    const reasons = await rejectionReasons(() => withPlatform('darwin', () => resumeScreenRepairOnBoot()))
    expect(gate.openCalls).toEqual([SCREEN_RECORDING_PANE])
    expect(reasons).toEqual([])
  })
})
