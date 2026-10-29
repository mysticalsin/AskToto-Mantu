import { describe, expect, it, vi } from 'vitest'
import { createAutoBackup } from './auto-backup'
import type { AutoBackupPorts } from './auto-backup-types'
import { PARAKEET_TDT_V3_INT8 } from './manifest'

// Audit2 A2: the user's "turn off on-device backup" choice lives in the state file. When that file cannot be read
// (anything but ENOENT) the ~670 MB download must not start and the file must not be overwritten this launch.
function ports(load: () => Promise<never>) {
  const save = vi.fn(async () => undefined)
  const admit = vi.fn(async () => ({ ok: true }) as never)
  const arm = vi.fn(() => () => undefined)
  const base: AutoBackupPorts = {
    componentId: PARAKEET_TDT_V3_INT8.id,
    manifestIdentity: 'sha256:test',
    bytesTotal: 100,
    store: { load, save },
    arm,
    now: () => 1_700_000_000_000,
    random: () => 0.5,
    blockReason: () => null,
    captureActive: () => false,
    admit,
    engineState: () => ({ status: 'idle' }) as never,
    isReady: async () => false,
    freeBytes: async () => Number.MAX_SAFE_INTEGER,
    discardPartial: async () => undefined,
    subscribe: () => () => undefined,
    audit: () => undefined
  }
  return { base, save, admit, arm }
}

describe('automatic backup with an unreadable state file', () => {
  it('does not arm, admit or save when readFile fails with EBUSY', async () => {
    const busy = Object.assign(new Error('resource busy'), { code: 'EBUSY' })
    const { base, save, admit, arm } = ports(async () => {
      throw busy
    })
    const backup = createAutoBackup(base)
    await backup.start()
    expect(arm).not.toHaveBeenCalled()
    expect(admit).not.toHaveBeenCalled()
    expect(backup.status().state).toBe('off')
    expect(await backup.action('backup-retry')).toEqual({ ok: false, reason: 'unavailable' })
    await backup.action('backup-enable')
    await backup.stop()
    expect(save).not.toHaveBeenCalled()
    expect(admit).not.toHaveBeenCalled()
  })
})
