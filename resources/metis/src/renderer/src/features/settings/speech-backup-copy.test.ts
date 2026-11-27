import { describe, expect, it, vi } from 'vitest'
import type { SpeechBackupSnapshot } from '@shared/speech-pack'
import {
  BACKUP_CONTROL_LABEL,
  backupControls,
  appleSpeechOption,
  backupMessage,
  parakeetOptionLabel,
  runBackupControl
} from './speech-backup-copy'

type State = SpeechBackupSnapshot['state']
const STATES: State[] = [
  'not-applicable',
  'waiting',
  'downloading',
  'verifying',
  'ready',
  'retrying',
  'failed',
  'needs-space',
  'blocked-by-policy',
  'off'
]
const backup = (state: State, over: Partial<SpeechBackupSnapshot> = {}): SpeechBackupSnapshot => ({
  state,
  bytesDone: 0,
  bytesTotal: 0,
  nextAttemptAt: null,
  ...over
})
const at = (ms: number): string => `T${ms}`

describe('backup copy (exact)', () => {
  it('downloading shows a percentage and what happens next', () => {
    const text =
      'On-device speech: downloading (42%). Listen starts on this computer once it finishes, ' +
      'and it also covers meetings if cloud speech is ever unavailable.'
    expect(backupMessage(backup('downloading', { bytesDone: 42, bytesTotal: 100 }))).toBe(text)
  })

  it('has the exact copy for every other state', () => {
    expect(backupMessage(backup('verifying'))).toBe('On-device backup: checking the downloaded files.')
    expect(backupMessage(backup('ready'))).toBe(
      "On-device speech: ready. Meetings are transcribed on this computer, offline too."
    )
    expect(backupMessage(backup('retrying', { nextAttemptAt: 5 }), at)).toBe(
      'On-device backup: download paused, retrying at T5.'
    )
    expect(backupMessage(backup('failed', { nextAttemptAt: 9 }), at)).toBe(
      "On-device backup: couldn't finish. Retrying at T9."
    )
    expect(backupMessage(backup('needs-space', { requiredBytes: 1.2 * 1024 ** 3 }))).toBe(
      'On-device backup: needs 1.2 GB of free space.'
    )
    expect(backupMessage(backup('blocked-by-policy'))).toBe('On-device backup is turned off by your organization.')
    expect(backupMessage(backup('off'))).toBe('On-device backup is off.')
    expect(backupMessage(backup('not-applicable'))).toBeNull()
  })

  it('does not invent a time or a size it was not given', () => {
    expect(backupMessage(backup('retrying'), at)).toBe('On-device backup: download paused, retrying soon.')
    expect(backupMessage(backup('needs-space'))).toBe('On-device backup: needs more free space.')
  })

  it('does not call a backup that has not started a download', () => {
    expect(backupMessage(backup('waiting'))).toBe('On-device speech: waiting to download.')
    expect(backupMessage(backup('waiting'))).not.toMatch(/downloading/i)
    const partial = backupMessage(backup('waiting', { bytesDone: 42, bytesTotal: 100 }))
    expect(partial).toBe('On-device speech: waiting to download (42%).')
    expect(partial).not.toMatch(/downloading/i)
  })

  it('says how much space is free when a disk block reports it', () => {
    expect(
      backupMessage(backup('needs-space', { requiredBytes: 1.2 * 1024 ** 3, freeBytes: 0.4 * 1024 ** 3 }))
    ).toBe('On-device backup: needs 1.2 GB of free space. 0.4 GB is free.')
  })

  it('HARD RULE: no state but ready says on-device speech is ready or available', () => {
    for (const state of STATES.filter((s) => s !== 'ready')) {
      const text = backupMessage(backup(state, { requiredBytes: 1, nextAttemptAt: 1 }), at) ?? ''
      expect(text, state).not.toMatch(/\bready\b/i)
      expect(text, state).not.toMatch(/on-device[^.!?]*\bavailable\b/i)
      expect(text, state).not.toMatch(/continue on this computer/i)
    }
    expect(backupMessage(backup('ready'))).toMatch(/ready/)
  })
})

describe('backup controls', () => {
  it('offers Try again on a waiting, paused or failed download, Turn on when off, Turn off otherwise', () => {
    expect(backupControls(backup('retrying'))).toEqual(['backup-retry', 'backup-disable'])
    expect(backupControls(backup('failed'))).toEqual(['backup-retry', 'backup-disable'])
    expect(backupControls(backup('waiting'))).toEqual(['backup-retry', 'backup-disable'])
    expect(backupControls(backup('off'))).toEqual(['backup-enable'])
    expect(backupControls(backup('needs-space'))).toEqual(['backup-retry', 'backup-disable'])
    for (const state of ['downloading', 'verifying', 'ready'] as const)
      expect(backupControls(backup(state))).toEqual(['backup-disable'])
    expect(backupControls(backup('blocked-by-policy'))).toEqual([])
    expect(backupControls(backup('not-applicable'))).toEqual([])
    expect(BACKUP_CONTROL_LABEL).toEqual({
      'backup-retry': 'Try again',
      'backup-enable': 'Turn on',
      'backup-disable': 'Turn off'
    })
  })

  it('sends the control through the existing speech-pack action with the Parakeet identity', async () => {
    const speechPackAction = vi.fn(async () => ({ ok: true as const }))
    const parakeet = { componentId: 'asr.parakeet-tdt-0.6b-v3-int8' as const, manifestIdentity: 'f'.repeat(64) }
    await expect(runBackupControl({ speechPackAction }, parakeet, 'backup-retry')).resolves.toBeNull()
    expect(speechPackAction).toHaveBeenCalledWith({ ...parakeet, action: 'backup-retry' })
  })

  it('reports a refusal or a failure in plain words', async () => {
    const parakeet = { componentId: 'asr.parakeet-tdt-0.6b-v3-int8' as const, manifestIdentity: 'f'.repeat(64) }
    const refused = async () => ({ ok: false as const, reason: 'policy-blocked' as const })
    await expect(runBackupControl({ speechPackAction: refused }, parakeet, 'backup-disable')).resolves.toBe(
      'This is controlled by your organization.'
    )
    const other = async () => ({ ok: false as const, reason: 'unavailable' as const })
    await expect(runBackupControl({ speechPackAction: other }, parakeet, 'backup-enable')).resolves.toBe(
      'This action is not available right now.'
    )
    const broken = async () => {
      throw new Error('ipc')
    }
    await expect(runBackupControl({ speechPackAction: broken }, parakeet, 'backup-enable')).resolves.toBe(
      'Could not update the on-device backup.'
    )
  })
})

describe('engine selector label', () => {
  it('says the backup is not ready yet on lean until it is ready, and is unchanged elsewhere', () => {
    for (const state of STATES.filter((s) => s !== 'ready'))
      expect(parakeetOptionLabel(true, backup(state))).toBe('Parakeet · on-device backup (not ready yet)')
    expect(parakeetOptionLabel(true, undefined)).toBe('Parakeet · on-device backup (not ready yet)')
    expect(parakeetOptionLabel(true, backup('ready'))).toBe('Parakeet · European languages')
    expect(parakeetOptionLabel(false, undefined)).toBe('Parakeet · European languages')
  })
})

describe('appleSpeechOption', () => {
  it('is selectable on a Mac', () => {
    expect(appleSpeechOption('mac')).toEqual({ label: 'Apple Speech · on-device', disabled: false })
  })

  it('is disabled on Windows and Linux and says why in one short sentence', () => {
    for (const platform of ['windows', 'linux'] as const) {
      const option = appleSpeechOption(platform)
      expect(option.disabled).toBe(true)
      expect(option.label).toBe('Apple Speech · only on a Mac')
    }
  })
})
