import { describe, expect, it, vi } from 'vitest'
import { preferredFreshAsrEngine } from '@shared/asr-hardware-preference'
import { triggerPostInstallModelProvisioning } from '../../../lifecycle/post-install-models'
import { createAutoBackup, speechBackupIsSecondModel, type BackupStatus } from './auto-backup'

const GIB = 1024 ** 3

function harness(options: { secondModel: () => boolean; ready?: boolean }) {
  const published: Array<BackupStatus | null> = []
  const timers: Array<() => void> = []
  const admit = vi.fn(async () => ({ ok: true }) as const)
  const discardPartial = vi.fn(async () => {})
  const backup = createAutoBackup({
    componentId: 'asr.parakeet-tdt-0.6b-v3-int8',
    manifestIdentity: 'a'.repeat(64),
    bytesTotal: 100,
    store: {
      load: async () => ({
        manifestIdentity: null,
        resumeScope: 'scope',
        attempts: 0,
        consecutiveTamper: 0,
        lastErrorKind: null,
        nextAttemptAt: null,
        userDisabled: false
      }),
      save: async () => {}
    } as never,
    arm: (_ms, fn) => {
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
    admit,
    engineState: () => ({ status: 'not-installed' }),
    isReady: async () => options.ready === true,
    freeBytes: async () => 1e12,
    discardPartial,
    subscribe: () => () => {},
    onStatus: (status) => published.push(status),
    onDeferred: () => published.push(null),
    audit: () => {}
  })
  const fire = async (): Promise<void> => {
    for (const timer of timers.splice(0)) timer()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { backup, admit, discardPartial, published, fire }
}

describe('one speech model per tier', () => {
  it('asks for one model only on an ultra-low PC', async () => {
    const engine = preferredFreshAsrEngine(4 * GIB, 2)
    const installWhisper = vi.fn(async () => null)
    const installCohere = vi.fn(async () => null)
    triggerPostInstallModelProvisioning({
      getSettings: () => ({ asrEngine: engine, localLlm: { enabled: false } }) as never,
      getAllowedProviders: () => null,
      installWhisper,
      installCohere,
      ensureLocalModel: async () => true,
      ensureSpeakerEmbedding: async () => null,
      ensureSpeakerSegmentation: async () => null
    })
    const h = harness({ secondModel: () => speechBackupIsSecondModel(engine, 4 * GIB, 2) })
    await h.backup.start()
    await h.fire()
    expect(installWhisper).toHaveBeenCalledTimes(1)
    expect(installCohere).not.toHaveBeenCalled()
    expect(h.admit).not.toHaveBeenCalled()
    expect(h.discardPartial).not.toHaveBeenCalled()
    // No backup is published, so no screen offers or waits for a download that will not happen.
    expect(h.published.at(-1)).toBeNull()
  })

  it.each([
    ['whisper', 4, 2, true],
    ['cohere', 8, 4, true],
    ['parakeet', 4, 2, false],
    ['apple', 4, 2, false],
    ['whisper', 32, 12, false]
  ])('selected %s with %i GB and %i cores: Parakeet is a second model = %s', (engine, gb, cores, expected) => {
    expect(speechBackupIsSecondModel(engine, gb * GIB, cores)).toBe(expected)
  })

  it('keeps a model that is already ready and reports it', async () => {
    const h = harness({ secondModel: () => true, ready: true })
    await h.backup.start()
    expect(h.backup.status().state).toBe('ready')
    expect(h.published.at(-1)?.state).toBe('ready')
    expect(h.discardPartial).not.toHaveBeenCalled()
  })

  it('downloads Parakeet once the person on a weak PC selects it', async () => {
    let second = true
    const h = harness({ secondModel: () => second })
    await h.backup.start()
    second = false
    h.backup.refresh()
    await h.fire()
    expect(h.admit).toHaveBeenCalledTimes(1)
  })
})
