import { describe, expect, it, vi } from 'vitest'
import type { SpeechPackProgress } from '@shared/speech-pack'
import { createAutoBackup } from './auto-backup'
import type { AutoBackupPorts } from './auto-backup-types'
import { PARAKEET_TDT_V3_INT8 } from './manifest'
import { freshBackupState } from './speech-backup-state'

// Turning the backup off sets 'off', then awaits the state write, then cancels the transfer. Progress that the
// engine delivers during that write must not put the status back on 'downloading'.
function setup() {
  const componentId = PARAKEET_TDT_V3_INT8.id
  let resolveSave!: () => void
  const saveGate = new Promise<void>((resolve) => {
    resolveSave = resolve
  })
  let armed: (() => void) | null = null
  let listener: (progress: SpeechPackProgress) => void = () => undefined
  const statuses: string[] = []
  const emit = (state: SpeechPackProgress['state'], bytesDone: number): void =>
    listener({ componentId, manifestIdentity: 'sha256:test', bytesDone, bytesTotal: 100, state } as SpeechPackProgress)
  const admit = vi.fn(async () => ({ ok: true }) as never)
  const discardPartial = vi.fn(async () => emit('error', 0))
  const ports: AutoBackupPorts = {
    componentId,
    manifestIdentity: 'sha256:test',
    bytesTotal: 100,
    store: {
      load: async () => ({ ...freshBackupState(() => 'scope-1'), manifestIdentity: 'sha256:test' }),
      save: vi.fn(() => saveGate)
    },
    arm: vi.fn((_ms: number, fn: () => void) => {
      armed = fn
      return () => undefined
    }),
    now: () => 1_700_000_000_000,
    random: () => 0.5,
    blockReason: () => null,
    captureActive: () => false,
    admit,
    engineState: () => ({ status: 'error', kind: 'cancelled' }) as never,
    isReady: async () => false,
    freeBytes: async () => Number.MAX_SAFE_INTEGER,
    discardPartial,
    subscribe: (fn) => {
      listener = fn
      return () => undefined
    },
    onStatus: (status) => statuses.push(status.state),
    audit: () => undefined
  }
  const backup = createAutoBackup(ports)
  const runAttempt = async (calls: number): Promise<void> => {
    armed?.()
    await vi.waitFor(() => expect(admit).toHaveBeenCalledTimes(calls))
    await Promise.resolve()
    await Promise.resolve()
  }
  return { backup, emit, resolveSave, statuses, discardPartial, runAttempt }
}

describe('automatic backup turn-off while a transfer reports progress', () => {
  it('stays off when progress lands during the state write, and ignores it afterwards', async () => {
    const { backup, emit, resolveSave, statuses, discardPartial, runAttempt } = setup()
    await backup.start()
    await runAttempt(1)
    emit('downloading', 10)
    emit('downloading', 20)
    expect(backup.status().state).toBe('downloading')
    const turnOff = backup.action('backup-disable')
    expect(backup.status().state).toBe('off')
    emit('downloading', 30)
    emit('verifying', 100)
    resolveSave()
    expect(await turnOff).toEqual({ ok: true })
    expect(backup.status()).toMatchObject({ state: 'off', bytesDone: 0 })
    expect(statuses.at(-1)).toBe('off')
    expect(discardPartial).toHaveBeenCalledTimes(1)
    expect(statuses.filter((state) => state === 'downloading' || state === 'verifying').length).toBe(2)
  })

  it('reports a new transfer as downloading after Enable', async () => {
    const { backup, emit, resolveSave, runAttempt } = setup()
    await backup.start()
    await runAttempt(1)
    emit('downloading', 10)
    const turnOff = backup.action('backup-disable')
    resolveSave()
    await turnOff
    await backup.action('backup-enable')
    await runAttempt(2)
    emit('downloading', 5)
    expect(backup.status().state).toBe('downloading')
  })
})
