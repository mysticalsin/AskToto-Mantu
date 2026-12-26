import { describe, expect, it, vi } from 'vitest'
import { DATA_DISCLOSURES } from '../../../../test-helpers/data-disclosure'
import { AUTO_BACKUP_HOST } from './service-auto-backup'
import type { SpeechPackEngine, SpeechPackEngineOptions, SpeechPackState } from './engine'
import { PARAKEET_TDT_V3_INT8, WHISPER_BASE_Q8, SPEECH_PACK_COMPONENTS, type SpeechPackComponentId } from './manifest'
import type { PackageRuntimeContract } from './package-contract'
import { componentManifestIdentity } from './resolver'
import { createSpeechPackService } from '../index'

vi.mock('electron', () => ({
  utilityProcess: {
    fork: () => {
      throw new Error('Unexpected real utility host in injected-engine test')
    }
  }
}))

const PARAKEET = PARAKEET_TDT_V3_INT8
const IDENTITY = componentManifestIdentity(PARAKEET)
const request = (over: Record<string, unknown> = {}) => ({
  componentId: PARAKEET.id,
  manifestIdentity: IDENTITY,
  resumeScope: 'persisted-scope',
  ...over
})
const lean: PackageRuntimeContract = {
  status: 'verified',
  profile: 'lean',
  inventory: {
    schema: 1,
    profile: 'lean',
    platform: 'darwin',
    arch: 'arm64',
    appVersion: '2.12.0',
    electronVersion: '43.8.3',
    sourceCommit: 'a'.repeat(40),
    coreFiles: [],
    identity: 'b'.repeat(64)
  }
}

function fakeEngine() {
  const states = new Map(SPEECH_PACK_COMPONENTS.map((c) => [c.id, { status: 'not-installed' } as SpeechPackState]))
  const listeners = new Set<(event: { id: SpeechPackComponentId; state: SpeechPackState }) => void>()
  const update = (id: SpeechPackComponentId, state: SpeechPackState): void => {
    states.set(id, state)
    for (const listener of listeners) listener({ id, state })
  }
  const engine = {
    initialise: async () => undefined,
    getState: (id: SpeechPackComponentId) => states.get(id) as SpeechPackState,
    states: () => Object.fromEntries(states),
    subscribe(listener: (event: { id: SpeechPackComponentId; state: SpeechPackState }) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    enqueue: vi.fn((ids: readonly SpeechPackComponentId[]) => {
      for (const id of ids) update(id, { status: 'queued' })
    }),
    repair: vi.fn(),
    pause: vi.fn((id: SpeechPackComponentId) => update(id, { status: 'paused' })),
    cancel: vi.fn((id: SpeechPackComponentId) => update(id, { status: 'error', kind: 'cancelled' })),
    whenIdle: async () => undefined,
    evict: vi.fn()
  } as unknown as SpeechPackEngine
  return { engine, update }
}

interface Controls {
  selected: 'whisper' | 'parakeet' | 'apple'
  policyAllowed: boolean
  capture: boolean
  captureId: string
  runtimeReady: boolean
  egressAllowed: boolean
  featureOn: boolean
}

function setup(contract: PackageRuntimeContract | undefined = lean, over: Partial<Controls> = {}) {
  const controls: Controls = {
    selected: 'whisper',
    policyAllowed: true,
    capture: false,
    captureId: 'capture-0',
    runtimeReady: true,
    egressAllowed: true,
    featureOn: false,
    ...over
  }
  const { engine } = fakeEngine()
  const createEngine = vi.fn((_options: SpeechPackEngineOptions) => engine)
  const service = createSpeechPackService({
    resourcesRoot: '/missing-resources',
    packaged: true,
    rootDir: '/speech-packs',
    selectedEngine: () => controls.selected,
    selectionIdentity: () => `selection:${controls.selected}`,
    policyAllowsTransfer: () => controls.policyAllowed,
    featureEnabled: () => controls.featureOn,
    captureActive: () => controls.capture,
    captureIdentity: () => controls.captureId,
    fixtureWavPath: '/fixture.wav',
    createEngine: createEngine as never,
    packageRuntimeContract: contract ? async () => contract : undefined,
    engineRuntimeReady: async () => controls.runtimeReady,
    hostAllowed: () => controls.egressAllowed
  })
  return { service, engine, createEngine, controls }
}

describe('admitAutoBackup', () => {
  it('admits the pinned Parakeet backup on a verified lean package, whatever engine is selected and with the flag off', async () => {
    const { service, engine, createEngine } = setup()
    await expect(service.admitAutoBackup(request())).resolves.toEqual({ ok: true })
    expect(engine.enqueue).toHaveBeenCalledWith([PARAKEET.id], PARAKEET.id, expect.any(Symbol))
    expect(createEngine).toHaveBeenCalledTimes(1)
    expect((await service.snapshot()).progress).toMatchObject({ componentId: PARAKEET.id, state: 'queued' })
  })

  it('releases the lease and answers busy when the engine declines the enqueue, so the next attempt is admitted', async () => {
    const { service, engine } = setup()
    vi.mocked(engine.enqueue).mockImplementationOnce(() => undefined)
    await expect(service.admitAutoBackup(request())).resolves.toEqual({ ok: false, reason: 'busy' })
    expect((await service.snapshot()).progress?.state).not.toBe('queued')
    await expect(service.admitAutoBackup(request())).resolves.toEqual({ ok: true })
    expect(engine.enqueue).toHaveBeenCalledTimes(2)
  })

  it('refuses every other component, a wrong manifest identity and a malformed request', async () => {
    const { service, engine } = setup()
    await expect(service.admitAutoBackup(request({ componentId: WHISPER_BASE_Q8.id }))).resolves.toEqual({
      ok: false,
      reason: 'not-parakeet'
    })
    await expect(service.admitAutoBackup(request({ manifestIdentity: 'another-manifest' }))).resolves.toEqual({
      ok: false,
      reason: 'stale-manifest'
    })
    await expect(service.admitAutoBackup(request({ url: 'https://attacker.invalid' }))).resolves.toEqual({
      ok: false,
      reason: 'invalid-request'
    })
    await expect(service.admitAutoBackup({})).resolves.toEqual({ ok: false, reason: 'invalid-request' })
    expect(engine.enqueue).not.toHaveBeenCalled()
  })

  it.each([
    ['full', { status: 'legacy-full', profile: 'full', inventory: null } as PackageRuntimeContract],
    ['verified full', { ...lean, profile: 'full' } as PackageRuntimeContract],
    ['development', { status: 'development', profile: 'development', inventory: null } as PackageRuntimeContract],
    [
      'invalid',
      { status: 'invalid', reason: 'profile-invalid', profile: null, inventory: null } as PackageRuntimeContract
    ]
  ])('refuses a %s package', async (_name, contract) => {
    const { service, createEngine } = setup(contract)
    await expect(service.admitAutoBackup(request())).resolves.toEqual({ ok: false, reason: 'not-lean' })
    expect(createEngine).not.toHaveBeenCalled()
  })

  it('refuses when the sherpa runtime is not ready, policy blocks, egress denies or a meeting is running', async () => {
    const cases: Array<[Partial<Controls>, string]> = [
      [{ runtimeReady: false }, 'runtime-not-ready'],
      [{ policyAllowed: false }, 'policy-blocked'],
      [{ egressAllowed: false }, 'egress-blocked'],
      [{ capture: true }, 'capture-active']
    ]
    for (const [over, reason] of cases) {
      const { service, createEngine } = setup(lean, over)
      await expect(service.admitAutoBackup(request())).resolves.toEqual({ ok: false, reason })
      expect(createEngine).not.toHaveBeenCalled()
    }
  })

  it('refuses a refreshed authority that now blocks', async () => {
    const createEngine = vi.fn()
    const service = createSpeechPackService({
      resourcesRoot: '/missing-resources',
      packaged: true,
      rootDir: '/speech-packs',
      selectedEngine: () => 'apple',
      policyAllowsTransfer: () => true,
      refreshAuthority: async () => false,
      fixtureWavPath: '/fixture.wav',
      createEngine: createEngine as never,
      packageRuntimeContract: async () => lean,
      engineRuntimeReady: async () => true,
      hostAllowed: () => true
    })
    await expect(service.admitAutoBackup(request())).resolves.toEqual({ ok: false, reason: 'policy-blocked' })
    expect(createEngine).not.toHaveBeenCalled()
  })

  it('fails closed when no egress check is supplied', async () => {
    const { service } = setup()
    const bare = createSpeechPackService({
      resourcesRoot: '/missing-resources',
      packaged: true,
      rootDir: '/speech-packs',
      selectedEngine: () => 'apple',
      policyAllowsTransfer: () => true,
      fixtureWavPath: '/fixture.wav',
      createEngine: (() => fakeEngine().engine) as never,
      packageRuntimeContract: async () => lean,
      engineRuntimeReady: async () => true
    })
    await expect(bare.admitAutoBackup(request())).resolves.toEqual({ ok: false, reason: 'egress-blocked' })
    await expect(service.admitAutoBackup(request())).resolves.toEqual({ ok: true })
  })

  it('refuses a second admission while the first still owns the component', async () => {
    const { service, engine } = setup()
    await expect(service.admitAutoBackup(request())).resolves.toEqual({ ok: true })
    await expect(service.admitAutoBackup(request())).resolves.toEqual({ ok: false, reason: 'busy' })
    expect(engine.enqueue).toHaveBeenCalledTimes(1)
  })

  it('refuses while the service is closing', async () => {
    const { service } = setup()
    await service.shutdown()
    await expect(service.admitAutoBackup(request())).resolves.toEqual({ ok: false, reason: 'closing' })
  })

  it('hands the persisted resume scope to the engine, and a random one when nothing was admitted', async () => {
    const { service, createEngine } = setup()
    await service.admitAutoBackup(request({ resumeScope: 'persisted-scope' }))
    const engineOptions = createEngine.mock.calls[0][0]
    expect(engineOptions.resumeScope).toBe('persisted-scope')
    const other = setup()
    await other.service.evictSpeechComponent(WHISPER_BASE_Q8.id)
    expect(other.createEngine.mock.calls[0][0].resumeScope).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('passes the engine timing option through (the lean byte-rate cap)', async () => {
    const createEngine = vi.fn(() => fakeEngine().engine)
    const service = createSpeechPackService({
      resourcesRoot: '/missing-resources',
      packaged: false,
      rootDir: '/speech-packs',
      selectedEngine: () => 'whisper',
      policyAllowsTransfer: () => true,
      fixtureWavPath: '/fixture.wav',
      createEngine: createEngine as never,
      engineTiming: { maxBytesPerSecond: 2 * 1024 * 1024 }
    })
    await service.evictSpeechComponent(WHISPER_BASE_Q8.id)
    expect((createEngine.mock.calls[0] as unknown as [SpeechPackEngineOptions])[0].timing).toEqual({
      maxBytesPerSecond: 2 * 1024 * 1024
    })
  })
})

describe('the auto-backup authority', () => {
  const authorize = async (over: Partial<Controls> = {}) => {
    const context = setup(lean, over)
    await context.service.admitAutoBackup(request())
    const options = context.createEngine.mock.calls[0][0]
    return { ...context, options }
  }

  it('ignores the selected engine, unlike a reviewed install', async () => {
    const { service, controls, options } = await authorize()
    expect(options.authorizeTransfer?.(PARAKEET.id)).toBe(true)
    controls.selected = 'apple'
    service.selectionChanged()
    expect(options.authorizeTransfer?.(PARAKEET.id)).toBe(true)
    controls.selected = 'parakeet'
    service.selectionChanged()
    expect(options.authorizeTransfer?.(PARAKEET.id)).toBe(true)
    expect(await options.authorizeActivation?.(PARAKEET.id)).toBe(true)
  })

  it('a selection change does not stop the backup', async () => {
    const { service, engine, controls } = await authorize()
    controls.selected = 'apple'
    service.selectionChanged()
    expect(engine.cancel).not.toHaveBeenCalled()
    expect(engine.pause).not.toHaveBeenCalled()
  })

  // The 1 s authority poll calls policyChanged() on every tick. The lean install never turns the install flag on, so a
  // flag-off tick must not read as a policy change: it paused the transfer after one second, every 15 s, for hours.
  it('keeps downloading across authority polls while the install flag is off and nothing changed', async () => {
    const { service, engine, controls } = await authorize()
    expect(controls.featureOn).toBe(false)
    service.policyChanged()
    service.policyChanged()
    service.policyChanged()
    expect(engine.pause).not.toHaveBeenCalled()
    expect(engine.cancel).not.toHaveBeenCalled()
  })

  it('stops on a policy change by pausing, so the partial survives', async () => {
    const { service, engine, controls, options } = await authorize()
    controls.policyAllowed = false
    expect(options.authorizeTransfer?.(PARAKEET.id)).toBe(false)
    service.policyChanged()
    expect(engine.pause).toHaveBeenCalledWith(PARAKEET.id)
    expect(engine.cancel).not.toHaveBeenCalled()
  })

  it('stops when a meeting starts', async () => {
    const { service, engine, controls, options } = await authorize()
    controls.capture = true
    controls.captureId = 'capture-1'
    expect(options.authorizeTransfer?.(PARAKEET.id)).toBe(false)
    service.captureActivityChanged(true)
    expect(engine.pause).toHaveBeenCalledWith(PARAKEET.id)
  })

  it('stops when the capture identity changes even though no meeting is active now', async () => {
    const { controls, options } = await authorize()
    controls.captureId = 'capture-2'
    expect(options.authorizeTransfer?.(PARAKEET.id)).toBe(false)
  })

  it('shutdown pauses the backup instead of cancelling it', async () => {
    const { service, engine } = await authorize()
    await service.shutdown()
    expect(engine.pause).toHaveBeenCalledWith(PARAKEET.id)
    expect(engine.cancel).not.toHaveBeenCalledWith(PARAKEET.id)
  })

  it('exposes the engine state for the orchestrator', async () => {
    const { service, engine } = await authorize()
    expect(service.autoBackupEngineState()).toEqual({ status: 'queued' })
    expect(engine.getState(PARAKEET.id)).toEqual({ status: 'queued' })
    expect(setup().service.autoBackupEngineState()).toEqual({ status: 'not-installed' })
  })
})

describe('the reviewed install path stays closed on lean', () => {
  it('still refuses to plan Parakeet on lean, with or without a running backup', async () => {
    const { service } = setup(lean, { selected: 'parakeet', featureOn: true })
    const plan = {
      componentId: PARAKEET.id,
      action: 'install' as const,
      manifestIdentity: IDENTITY
    }
    await expect(service.planPreview(plan)).resolves.toEqual({ ok: false, reason: 'not-configured' })
    await service.admitAutoBackup(request())
    await expect(service.planPreview(plan)).resolves.toEqual({ ok: false, reason: 'not-configured' })
  })

  it('has no reviewed plan to execute on lean: installWithPlan refuses an unknown plan', async () => {
    const { service, createEngine } = setup(lean, { selected: 'parakeet' })
    await expect(
      service.installWithPlan({ planId: '00000000-0000-4000-8000-000000000000', action: 'install' })
    ).resolves.toEqual({
      ok: false,
      reason: 'plan-expired'
    })
    expect(createEngine).not.toHaveBeenCalled()
  })

  it('does not accept the backup actions through the service action handler', async () => {
    const { service } = setup(lean)
    for (const action of ['backup-disable', 'backup-enable', 'backup-retry'] as const) {
      await expect(service.action({ componentId: PARAKEET.id, action, manifestIdentity: IDENTITY })).resolves.toEqual({
        ok: false,
        reason: 'unavailable'
      })
    }
  })
})

describe('the snapshot backup field', () => {
  const make = (
    backupStatus?: () => { state: 'downloading'; bytesDone: number; bytesTotal: number; nextAttemptAt: null } | null
  ) =>
    createSpeechPackService({
      resourcesRoot: '/missing-resources',
      packaged: true,
      rootDir: '/speech-packs',
      selectedEngine: () => 'apple',
      policyAllowsTransfer: () => true,
      fixtureWavPath: '/fixture.wav',
      createEngine: (() => fakeEngine().engine) as never,
      packageRuntimeContract: async () => lean,
      backupStatus
    })

  it('carries the backup status when one is provided, and is absent otherwise', async () => {
    const status = { state: 'downloading' as const, bytesDone: 3, bytesTotal: 9, nextAttemptAt: null }
    expect((await make(() => status).snapshot()).backup).toEqual(status)
    expect((await make().snapshot()).backup).toBeUndefined()
    expect((await make(() => null).snapshot()).backup).toBeUndefined()
  })
})

describe('data disclosure of the automatic backup download [SEC-4]', () => {
  it('names the download host and its off switches in the app-components row', () => {
    const components = DATA_DISCLOSURES.find((row) => row.id === 'app-components')
    expect(components?.reads).toContain(AUTO_BACKUP_HOST)
    expect(components?.storedAt).toContain('Settings › Audio "Turn off"')
    expect(components?.storedAt).toContain('admin policy')
    expect(components?.storedAt).toContain('egress allowlist')
  })
})
