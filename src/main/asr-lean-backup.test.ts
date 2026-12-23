import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'

const paths = vi.hoisted(() => ({ userData: '/user-data' }))
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => paths.userData }, net: { fetch: vi.fn() } }))
vi.mock('./logger', () => ({ mainLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))

import type { BackupState, BackupStatus } from './features/components/speech-pack/auto-backup'
import { PARAKEET_TDT_V3_INT8, WHISPER_BASE_Q8 } from './features/components/speech-pack/manifest'
import * as SpeechPackResolver from './features/components/speech-pack/resolver'
import { componentManifestIdentity } from './features/components/speech-pack/resolver'
import { setSelectedAsrEngineOverride } from './asr-selected-engine'
import {
  AsrSpeechPackNotReadyError,
  asrSpeechBackupMissingMessage,
  leanMissingMessage,
  requireLeanSpeechPack,
  resolveSelectedSpeechPack
} from './asr-lean-pack'
import { parakeetMetadataStatusReady, type AsrMetadataReadinessOptions } from './asr-metadata-readiness'
import {
  onSpeechBackupUsableChange,
  publishSpeechBackupStatus,
  speechBackupAvailability,
  speechBackupUsable
} from './speech-backup-status'

const status = (state: BackupState): BackupStatus => ({ state, bytesDone: 0, bytesTotal: 10, nextAttemptAt: null })
const ready = (component: typeof PARAKEET_TDT_V3_INT8): SpeechPackResolver.SpeechPackReadiness => ({
  status: 'ready',
  componentId: component.id,
  version: component.version,
  manifestIdentity: componentManifestIdentity(component),
  evidence: 'prior-activation-and-size-checked'
})
const lean = { profile: 'lean' as const }
const NOT_USABLE: BackupState[] = [
  'waiting',
  'downloading',
  'verifying',
  'retrying',
  'failed',
  'needs-space',
  'blocked-by-policy',
  'off',
  'not-applicable'
]

let selected: 'whisper' | 'parakeet' | 'apple'
let resolve: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  selected = 'apple'
  setSelectedAsrEngineOverride(() => selected)
  publishSpeechBackupStatus(null)
  resolve = vi
    .spyOn(SpeechPackResolver, 'resolveInstalledSpeechPack')
    .mockImplementation(async (_root, component) => ({ component, readiness: ready(component as never) }))
})
afterEach(() => {
  resolve.mockRestore()
  setSelectedAsrEngineOverride(null)
  publishSpeechBackupStatus(null)
})

describe('lean Parakeet resolves from the backup', () => {
  it.each(['whisper', 'apple', 'parakeet'] as const)('with asrEngine %s once the backup is ready', async (engine) => {
    selected = engine
    publishSpeechBackupStatus(status('ready'))
    await expect(resolveSelectedSpeechPack('parakeet')).resolves.toMatchObject({
      componentId: PARAKEET_TDT_V3_INT8.id,
      readiness: { status: 'ready' },
      path: join(paths.userData, 'speech-packs', PARAKEET_TDT_V3_INT8.id, PARAKEET_TDT_V3_INT8.version)
    })
    await expect(requireLeanSpeechPack('parakeet', lean)).resolves.toContain(PARAKEET_TDT_V3_INT8.id)
  })

  it.each(NOT_USABLE)('is not used while the backup is %s, even if the files are on disk', async (state) => {
    selected = 'parakeet'
    publishSpeechBackupStatus(status(state))
    await expect(resolveSelectedSpeechPack('parakeet')).resolves.toEqual({
      componentId: null,
      readiness: null,
      path: null
    })
    await expect(requireLeanSpeechPack('parakeet', lean)).rejects.toBeInstanceOf(AsrSpeechPackNotReadyError)
    expect(resolve).not.toHaveBeenCalled()
  })

  it('is not used when no backup status exists', async () => {
    await expect(resolveSelectedSpeechPack('parakeet')).resolves.toMatchObject({ path: null })
  })

  it('refuses a non-lean profile and an invalid one', async () => {
    publishSpeechBackupStatus(status('ready'))
    await expect(requireLeanSpeechPack('parakeet', { profile: 'full' })).rejects.toMatchObject({
      reason: 'lean-pack-not-installed'
    })
    await expect(requireLeanSpeechPack('parakeet', { profile: null })).rejects.toMatchObject({
      reason: 'invalid-profile'
    })
  })

  it('does not widen Whisper: it still needs its own selection', async () => {
    publishSpeechBackupStatus(status('ready'))
    selected = 'parakeet'
    await expect(resolveSelectedSpeechPack('whisper')).resolves.toEqual({
      componentId: null,
      readiness: null,
      path: null
    })
    expect(resolve).not.toHaveBeenCalled()
    selected = 'whisper'
    await expect(resolveSelectedSpeechPack('whisper')).resolves.toMatchObject({ componentId: WHISPER_BASE_Q8.id })
    await expect(requireLeanSpeechPack('whisper', lean)).resolves.toContain(WHISPER_BASE_Q8.id)
  })

  it('metadata readiness for Parakeet ignores the selected engine and follows the resolver', async () => {
    const options = (engine: 'whisper' | 'apple', ok: boolean) =>
      ({
        profile: lean,
        selectedEngine: engine,
        resolveLeanComponent: async () => ok
      }) as unknown as AsrMetadataReadinessOptions
    await expect(parakeetMetadataStatusReady(options('apple', true))).resolves.toBe(true)
    await expect(parakeetMetadataStatusReady(options('whisper', true))).resolves.toBe(true)
    await expect(parakeetMetadataStatusReady(options('apple', false))).resolves.toBe(false)
  })
})

describe('a backup that is queued behind the engine model', () => {
  // Read through a cast so this file also compiles against the code this case was written to change.
  const publish = publishSpeechBackupStatus as (status: BackupStatus | null, queued?: boolean) => void

  it('counts as on its way, and says so', () => {
    publish(null, true)
    expect(speechBackupUsable()).toBe(false)
    expect(speechBackupAvailability()).toBe('downloading')
    expect(asrSpeechBackupMissingMessage()).toBe('The on-device speech backup is still downloading.')
  })

  it('is unavailable again once nothing is queued', () => {
    publish(null, true)
    publish(null)
    expect(speechBackupAvailability()).toBe('unavailable')
    expect(asrSpeechBackupMissingMessage()).toContain("isn't available")
  })
})

describe('state-aware missing copy', () => {
  it.each([
    ['waiting', 'The on-device speech backup is still downloading.'],
    ['downloading', 'The on-device speech backup is still downloading.'],
    ['verifying', 'The on-device speech backup is still downloading.'],
    ['off', 'The on-device speech backup is turned off.'],
    ['blocked-by-policy', 'On-device speech is turned off by your organization.'],
    ['failed', "The on-device speech backup isn't available. Métis retries automatically."],
    ['retrying', "The on-device speech backup isn't available. Métis retries automatically."],
    ['needs-space', "The on-device speech backup isn't available. Métis retries automatically."]
  ] as const)('%s', (state, text) => {
    expect(asrSpeechBackupMissingMessage(status(state))).toBe(text)
  })

  it('no missing message says on-device speech is ready or available', () => {
    for (const state of NOT_USABLE) {
      expect(asrSpeechBackupMissingMessage(status(state))).not.toMatch(/\b(ready|is available)\b/i)
    }
    expect(asrSpeechBackupMissingMessage(null)).not.toMatch(/\b(ready|is available)\b/i)
  })

  it('the thrown error and the engine-aware helper use it for Parakeet, and keep the Whisper copy for Whisper', () => {
    publishSpeechBackupStatus(status('downloading'))
    expect(new AsrSpeechPackNotReadyError('lean-pack-not-installed', 'parakeet').message).toBe(
      'The on-device speech backup is still downloading.'
    )
    expect(new AsrSpeechPackNotReadyError('lean-pack-not-installed').message).toMatch(/Download the selected/)
    expect(leanMissingMessage('apple')).toBe('The on-device speech backup is still downloading.')
    expect(leanMissingMessage('whisper')).toMatch(/Download the selected/)
  })
})

describe('the published backup status', () => {
  it('maps states to availability, and only ready is usable', () => {
    const expected: Record<BackupState, string> = {
      ready: 'ready',
      waiting: 'downloading',
      downloading: 'downloading',
      verifying: 'downloading',
      retrying: 'unavailable',
      failed: 'unavailable',
      'needs-space': 'unavailable',
      'blocked-by-policy': 'unavailable',
      off: 'unavailable',
      'not-applicable': 'unavailable'
    }
    for (const [state, availability] of Object.entries(expected)) {
      publishSpeechBackupStatus(status(state as BackupState))
      expect(speechBackupAvailability()).toBe(availability)
      expect(speechBackupUsable()).toBe(state === 'ready')
    }
    publishSpeechBackupStatus(null)
    expect(speechBackupAvailability()).toBe('unavailable')
  })

  it('notifies listeners only when usability flips, so a presence cache refreshes on ready and not on every tick', () => {
    const listener = vi.fn()
    const off = onSpeechBackupUsableChange(listener)
    publishSpeechBackupStatus(status('downloading'))
    publishSpeechBackupStatus({ ...status('downloading'), bytesDone: 5 })
    expect(listener).not.toHaveBeenCalled()
    publishSpeechBackupStatus(status('ready'))
    expect(listener).toHaveBeenCalledTimes(1)
    publishSpeechBackupStatus(status('ready'))
    expect(listener).toHaveBeenCalledTimes(1)
    publishSpeechBackupStatus(status('off'))
    expect(listener).toHaveBeenCalledTimes(2)
    off()
    publishSpeechBackupStatus(status('ready'))
    expect(listener).toHaveBeenCalledTimes(2)
  })
})
