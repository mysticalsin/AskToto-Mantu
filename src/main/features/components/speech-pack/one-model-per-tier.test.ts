import { describe, expect, it, vi } from 'vitest'
import * as autoBackup from './auto-backup'
import { createAutoBackup, type BackupStatus } from './auto-backup'

// Read through a cast so this file also compiles against the code these cases were written to change.
const rules = autoBackup as unknown as {
  speechBackupIsSecondModel: (settings: object, hardware: object) => boolean
  engineModelSettled: (state: object) => boolean
  speechBackupHoldsForEngine: (settings: object, hardware: object) => boolean
}

const GIB = 1024 ** 3
const hardware = (gb: number, cores: number, freeGb = gb / 2) => ({
  totalMemoryBytes: gb * GIB,
  availableMemoryBytes: freeGb * GIB,
  cpuCount: cores
})
/** Whisper on this PC, on-device route, no voice commands and no dictation: nothing needs Parakeet. */
const onlyWhisper = {
  asrEngine: 'whisper',
  brokerSpeech: { transport: 'legacy' },
  enterpriseLive: { managed: false, inferenceMode: 'legacy' },
  cloudSttProvider: 'unconfigured',
  voiceActions: { enabled: false, dictation: { enabled: false } }
}

function harness(options: {
  secondModel: () => boolean
  engineModelPending?: () => Promise<boolean>
  holdsForEngine?: () => boolean
  nextAttemptAt?: number
  ready?: boolean
  standInReady?: () => Promise<boolean>
}) {
  const published: Array<BackupStatus | null> = []
  const queued: unknown[] = []
  const timers: Array<() => void> = []
  const delays: number[] = []
  const admit = vi.fn(async () => ({ ok: true }) as const)
  const discardPartial = vi.fn(async () => {})
  const ports = {
    componentId: 'asr.parakeet-tdt-0.6b-v3-int8',
    manifestIdentity: 'a'.repeat(64),
    bytesTotal: 100,
    store: {
      load: async () => ({
        manifestIdentity: 'a'.repeat(64),
        resumeScope: 'scope',
        attempts: 0,
        consecutiveTamper: 0,
        lastErrorKind: null,
        nextAttemptAt: options.nextAttemptAt ?? null,
        userDisabled: false
      }),
      save: async () => {}
    } as never,
    arm: (ms: number, fn: () => void) => {
      delays.push(ms)
      timers.push(fn)
      return () => {
        const at = timers.indexOf(fn)
        if (at >= 0) timers.splice(at, 1)
      }
    },
    now: () => 0,
    random: () => 0,
    blockReason: () => null,
    captureActive: () => false,
    secondModel: options.secondModel,
    standInReady: options.standInReady,
    engineModelPending: options.engineModelPending,
    holdsForEngine: options.holdsForEngine,
    admit,
    engineState: () => ({ status: 'not-installed' }),
    isReady: async () => options.ready === true,
    freeBytes: async () => 1e12,
    discardPartial,
    subscribe: () => () => {},
    onStatus: (status: BackupStatus) => published.push(status),
    onDeferred: (waiting?: boolean) => {
      published.push(null)
      queued.push(waiting)
    },
    audit: () => {}
  }
  const backup = createAutoBackup(ports as unknown as Parameters<typeof createAutoBackup>[0])
  const fire = async (): Promise<void> => {
    for (const timer of timers.splice(0)) timer()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { backup, admit, discardPartial, published, queued, delays, fire }
}

describe('when the Parakeet backup is not downloaded at all', () => {
  const skip = (settings: object, pc = hardware(4, 2)) => rules.speechBackupIsSecondModel(settings, pc)

  it('skips it on a weak PC where nothing needs it', () => {
    expect(skip(onlyWhisper)).toBe(true)
    expect(skip({ ...onlyWhisper, asrEngine: 'cohere' }, hardware(8, 4, 4))).toBe(true)
    expect(skip({ ...onlyWhisper, asrEngine: 'tinyasr' }, hardware(4, 2))).toBe(true)
  })

  it('skips it with voice commands or dictation on: they use the model already on a weak PC', () => {
    expect(skip({ ...onlyWhisper, voiceActions: { enabled: null, dictation: { enabled: true } } })).toBe(true)
  })

  // The owner's rule: a PC downloads only what it can handle. On the cloud route the model for this PC stands in.
  it.each([
    ['the broker cloud route', { brokerSpeech: { transport: 'broker-v1' } }],
    [
      'the legacy cloud provider',
      { enterpriseLive: { managed: true, inferenceMode: 'cloud-only' }, cloudSttProvider: 'cloudflare-nova3' }
    ]
  ])('skips it with %s on a weak PC', (_name, change) => {
    expect(skip({ ...onlyWhisper, ...change })).toBe(true)
  })

  it('skips it when Cohere cannot run right now: Whisper Base stands in, never a larger model', () => {
    expect(skip({ ...onlyWhisper, asrEngine: 'cohere' }, hardware(8, 4, 1))).toBe(true)
    expect(skip({ ...onlyWhisper, asrEngine: 'cohere' }, hardware(4, 2))).toBe(true)
  })

  it.each([
    ['Parakeet selected', { asrEngine: 'parakeet' }],
    ['Apple Speech selected', { asrEngine: 'apple' }]
  ])('downloads it with %s', (_name, change) => {
    expect(skip({ ...onlyWhisper, ...change })).toBe(false)
  })

  it('downloads it on a PC that is not weak', () => {
    expect(skip(onlyWhisper, hardware(32, 12))).toBe(false)
  })
})

describe('the model for this PC stands in for the backup', () => {
  it('reports ready once that model is on the PC, without downloading Parakeet', async () => {
    let ready = false
    const h = harness({ secondModel: () => true, standInReady: async () => ready })
    await h.backup.start()
    await h.fire()
    expect(h.published.at(-1)).toBeNull()
    ready = true
    await h.fire()
    expect(h.published.at(-1)?.state).toBe('ready')
    expect(h.admit).not.toHaveBeenCalled()
  })

  it('stays ready when a retry is asked for, as after the network returns', async () => {
    const h = harness({ secondModel: () => true, standInReady: async () => true })
    await h.backup.start()
    await h.fire()
    await h.backup.action('backup-retry')
    expect(h.published.at(-1)?.state).toBe('ready')
  })

  it('never reports ready while the person has the backup turned off', async () => {
    const h = harness({ secondModel: () => true, standInReady: async () => true })
    await h.backup.start()
    await h.fire()
    await h.backup.action('backup-disable')
    await h.fire()
    expect(h.published.at(-1)).toBeNull()
  })
})

describe('the second model waits for the engine model on a weak PC', () => {
  it.each([
    [{ ready: false, status: 'idle', userRemoved: false }, false],
    [{ ready: false, status: 'downloading', userRemoved: false }, false],
    [{ ready: true, status: 'ready', userRemoved: false }, true],
    [{ ready: false, status: 'error', userRemoved: false }, true],
    [{ ready: false, status: 'unavailable', userRemoved: false }, true],
    [{ ready: false, status: 'idle', userRemoved: true }, true]
  ])('engine model %j is settled: %s', (state, expected) => {
    expect(rules.engineModelSettled(state)).toBe(expected)
  })

  it('asks for Parakeet only once the engine model has settled', async () => {
    let pending = true
    const h = harness({ secondModel: () => false, engineModelPending: async () => pending })
    await h.backup.start()
    await h.fire()
    await h.fire()
    expect(h.admit).not.toHaveBeenCalled()
    expect(h.backup.status().state).toBe('waiting')
    pending = false
    await h.fire()
    expect(h.admit).toHaveBeenCalledTimes(1)
  })
})

describe('while the backup waits for the engine model', () => {
  it('publishes no backup, and says it is only queued', async () => {
    const h = harness({ secondModel: () => false, engineModelPending: async () => true })
    await h.backup.start()
    await h.fire()
    expect(h.published.at(-1)).toBeNull()
    expect(h.queued.at(-1)).toBe(true)
  })

  it('says it is not queued when nothing on the PC needs it', async () => {
    const h = harness({ secondModel: () => true })
    await h.backup.start()
    expect(h.published.at(-1)).toBeNull()
    expect(h.queued.at(-1)).toBe(false)
  })

  it('starts soon after Parakeet is selected, without waiting for the next check', async () => {
    let holds = true
    const h = harness({
      secondModel: () => false,
      engineModelPending: async () => holds,
      holdsForEngine: () => holds
    })
    await h.backup.start()
    h.backup.refresh()
    expect(h.published.at(-1)).toBeNull()
    holds = false
    h.backup.refresh()
    expect(h.published.at(-1)?.state).toBe('waiting')
    expect(h.delays.at(-1)).toBe(5_000)
  })

  it('does not wait on the managed cloud route, where the engine model never downloads', () => {
    expect(rules.speechBackupHoldsForEngine(onlyWhisper, hardware(4, 2))).toBe(true)
    const cloud = { ...onlyWhisper, brokerSpeech: { transport: 'broker-v1', engine: 'soniox' } }
    expect(rules.speechBackupHoldsForEngine(cloud, hardware(4, 2))).toBe(false)
  })
})

describe('leaving the deferral', () => {
  it('keeps a model that is already ready and reports it', async () => {
    const h = harness({ secondModel: () => true, ready: true })
    await h.backup.start()
    expect(h.published.at(-1)?.state).toBe('ready')
    expect(h.discardPartial).not.toHaveBeenCalled()
  })

  it('downloads Parakeet once something on the PC needs it', async () => {
    let second = true
    const h = harness({ secondModel: () => second })
    await h.backup.start()
    await h.fire()
    expect(h.admit).not.toHaveBeenCalled()
    second = false
    h.backup.refresh()
    await h.fire()
    expect(h.admit).toHaveBeenCalledTimes(1)
  })

  it('respects the saved next attempt time', async () => {
    let second = true
    const h = harness({ secondModel: () => second, nextAttemptAt: 3_600_000 })
    await h.backup.start()
    second = false
    h.backup.refresh()
    expect(h.delays.at(-1)).toBe(3_600_000)
  })
})
