/**
 * Soniox cloud speech is removed. Parakeet stays the on-device default. Cloudflare Nova-3 stays the
 * opt-in direct cloud engine. A stored `cloudSttProvider` of `soniox` is rewritten to `unconfigured`
 * and every other settings key stays.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'
import { IPC } from '../shared/ipc'
import { SpeechEngineIdSchema } from '../shared/contracts/capability'
import { DIRECT_STT_PROVIDER_IDS, STT_CLOUD_PROVIDER_IDS } from '../shared/contracts/stt-provider'
import { resolveCloudSttProvider } from '../shared/cloud-stt-provider'
import { cloudSttStartAcknowledgement } from '../shared/cloud-stt-start'
import {
  CURRENT_SETTINGS_SCHEMA_VERSION,
  planSettingsMigration,
  SETTINGS_VERSION_KEY,
  stampSettingsVersion
} from '../shared/settings-migrations'

vi.mock('electron')

const HERE = __dirname

function source(specifier: string): string {
  return readModuleSource(HERE, specifier).text
}

function doc(): string {
  const path = join(HERE, '../../docs/NETWORK-EGRESS.md')
  const text = ts.sys.readFile(path)
  if (text === undefined) throw new Error('egress doc missing')
  return text
}

describe('Soniox cloud speech is removed', () => {
  it('has no Soniox IPC channel, preload bridge, or main handler', () => {
    expect(Object.values(IPC).some((channel) => String(channel).includes('soniox'))).toBe(false)
    const main = source('./index')
    const preload = source('../preload/index')
    expect(main).not.toContain('cloud-stt:set-soniox-key')
    expect(main).not.toContain('cloud-stt:clear-soniox-key')
    expect(main).not.toContain('setSonioxApiKey')
    expect(main).not.toContain('getSonioxApiKey')
    expect(preload).not.toContain('cloudSttSetSonioxKey')
    expect(preload).not.toContain('cloudSttClearSonioxKey')
  })

  it('does not open stt-rt.soniox.com and does not describe that host', () => {
    for (const specifier of ['./cloud-stt/credentials', './cloud-stt/live-session', './cloud-stt/adapter']) {
      expect(source(specifier), specifier).not.toContain('stt-rt.soniox.com')
    }
    expect(source('./cloud-stt/live-session')).not.toMatch(/soniox/i)
    const egress = doc()
    expect(egress).not.toContain('stt-rt.soniox.com')
    expect(egress).not.toContain('Soniox')
    expect(source('../test-helpers/data-disclosure')).not.toContain('Soniox')
  })

  it('is not a speech provider, and a stored soniox choice cannot start a session', () => {
    expect([...STT_CLOUD_PROVIDER_IDS]).not.toContain('soniox')
    expect([...DIRECT_STT_PROVIDER_IDS]).not.toContain('soniox')
    expect([...SpeechEngineIdSchema.options]).not.toContain('soniox')
    expect(resolveCloudSttProvider('soniox')).toBe('unconfigured')
    expect(resolveCloudSttProvider('cloudflare-nova3')).toBe('cloudflare-nova3')
    expect(cloudSttStartAcknowledgement({ ok: true }, 'soniox')).toEqual({
      ok: false,
      error: 'Cloud speech provider was not acknowledged.',
      code: 'INVALID_PROVIDER'
    })
    expect(cloudSttStartAcknowledgement({ ok: true }, 'cloudflare-nova3')).toEqual({
      ok: true,
      provider: 'cloudflare-nova3'
    })
  })

  it('removes the Settings option and does not start a Soniox timer or process', () => {
    const audio = source('../renderer/src/features/settings/AudioTab')
    expect(audio).not.toMatch(/soniox/i)
    expect(source('../renderer/src/features/settings/audio-tab-keywords')).not.toMatch(/['"]soniox['"]/)
    expect(source('../renderer/src/features/settings/OnDeviceSpeechSettings')).not.toContain('Soniox')
    expect(source('./cloud-stt/live-session')).not.toMatch(/soniox/i)
    expect(source('./index')).not.toMatch(/soniox/i)
  })

  it('rewrites a stored soniox provider to unconfigured and keeps every other key', () => {
    const raw = {
      [SETTINGS_VERSION_KEY]: 1,
      cloudSttProvider: 'soniox',
      temperature: 0.4,
      micDeviceId: String.raw`\\?\SWD#MMDEVAPI#microphone`,
      overlayOpacity: 0.4,
      asrLanguage: 'French',
      retiredLegacyKey: { keep: true },
      usageStats: { meetingsSummarized: 2 }
    }
    const plan = planSettingsMigration(raw)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.changesData).toBe(true)
    expect(plan.raw.cloudSttProvider).toBe('unconfigured')
    expect(plan.raw.temperature).toBe(0.4)
    expect(plan.raw.micDeviceId).toBe(raw.micDeviceId)
    expect(plan.raw.overlayOpacity).toBe(0.4)
    expect(plan.raw.asrLanguage).toBe('French')
    expect(plan.raw.retiredLegacyKey).toEqual({ keep: true })
    expect(plan.raw.usageStats).toEqual({ meetingsSummarized: 2 })
    expect(plan.applied).toContain('drop-retired-soniox-provider')
    expect(raw.cloudSttProvider).toBe('soniox')
  })

  it('does not rewrite a profile that never selected soniox, including hostile values', () => {
    const nova = {
      [SETTINGS_VERSION_KEY]: 1,
      cloudSttProvider: 'cloudflare-nova3',
      temperature: 0.2,
      asrEngine: 'parakeet'
    }
    const novaPlan = planSettingsMigration(nova)
    expect(novaPlan.status).toBe('migrate')
    if (novaPlan.status !== 'migrate') return
    expect(novaPlan.changesData).toBe(false)
    expect(novaPlan.raw.cloudSttProvider).toBe('cloudflare-nova3')
    expect(novaPlan.raw.asrEngine).toBe('parakeet')

    const hostile = {
      cloudSttProvider: null,
      temperature: 0.4,
      overlayOpacity: 0.4,
      extra: ['keep']
    }
    const hostilePlan = planSettingsMigration(hostile)
    expect(hostilePlan.status).toBe('migrate')
    if (hostilePlan.status !== 'migrate') return
    expect(hostilePlan.changesData).toBe(false)
    expect(hostilePlan.raw.cloudSttProvider).toBeNull()
    expect(hostilePlan.raw.temperature).toBe(0.4)
    expect(hostilePlan.raw.extra).toEqual(['keep'])

    for (const cloudSttProvider of ['Soniox', '', 'SONIOX', ['soniox']]) {
      const near = { [SETTINGS_VERSION_KEY]: 1, cloudSttProvider, temperature: 0.4 }
      const nearPlan = planSettingsMigration(near)
      expect(nearPlan.status, String(cloudSttProvider)).toBe('migrate')
      if (nearPlan.status !== 'migrate') return
      expect(nearPlan.changesData, String(cloudSttProvider)).toBe(false)
      expect(nearPlan.raw.cloudSttProvider).toEqual(cloudSttProvider)
      expect(nearPlan.raw.temperature).toBe(0.4)
    }
  })

  it('a version 2 file runs the suggestion step and then drops only an exact soniox provider', () => {
    const stored = {
      [SETTINGS_VERSION_KEY]: 2,
      cloudSttProvider: 'soniox',
      temperature: 0.4,
      micDeviceId: String.raw`\\?\SWD#MMDEVAPI#microphone`,
      asrLanguage: 'French',
      retiredLegacyKey: { keep: true },
      usageStats: { meetingsSummarized: 2 }
    }
    const plan = planSettingsMigration(stored)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.from).toBe(2)
    expect(plan.to).toBe(9)
    expect(CURRENT_SETTINGS_SCHEMA_VERSION).toBe(9)
    expect(plan.changesData).toBe(true)
    expect(plan.applied).toEqual([
      'drop-suggestions-enabled',
      'drop-meeting-participant',
      'teams-notice-default-on',
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds',
      'drop-plane-clickup'
    ])
    expect(plan.raw).not.toHaveProperty('suggestionsEnabled')
    expect(plan.raw).not.toHaveProperty('tapControl')
    expect(plan.raw.cloudSttProvider).toBe('unconfigured')
    expect(plan.raw.temperature).toBe(0.4)
    expect(plan.raw.micDeviceId).toBe(stored.micDeviceId)
    expect(plan.raw.asrLanguage).toBe('French')
    expect(plan.raw.retiredLegacyKey).toEqual({ keep: true })
    expect(plan.raw.usageStats).toEqual({ meetingsSummarized: 2 })
    expect(stored.cloudSttProvider).toBe('soniox')

    const untouched = {
      [SETTINGS_VERSION_KEY]: 2,
      cloudSttProvider: 'cloudflare-nova3',
      temperature: 0.2,
      asrEngine: 'parakeet'
    }
    const novaPlan = planSettingsMigration(untouched)
    expect(novaPlan.status).toBe('migrate')
    if (novaPlan.status !== 'migrate') return
    expect(novaPlan.changesData).toBe(false)
    expect(novaPlan.raw.cloudSttProvider).toBe('cloudflare-nova3')
    expect(novaPlan.raw.asrEngine).toBe('parakeet')

    const missing = { [SETTINGS_VERSION_KEY]: 2, temperature: 0.4, overlayOpacity: 0.4 }
    const missingPlan = planSettingsMigration(missing)
    expect(missingPlan.status).toBe('migrate')
    if (missingPlan.status !== 'migrate') return
    expect(missingPlan.changesData).toBe(false)
    expect(missingPlan.raw).not.toHaveProperty('cloudSttProvider')
    expect(missingPlan.raw.temperature).toBe(0.4)

    for (const cloudSttProvider of [
      'Soniox',
      ' soniox',
      'soniox ',
      '',
      'SONIOX',
      ['soniox'],
      { id: 'soniox' },
      0,
      false,
      null
    ]) {
      const near = { [SETTINGS_VERSION_KEY]: 2, cloudSttProvider, temperature: 0.4 }
      const nearPlan = planSettingsMigration(near)
      expect(nearPlan.status, JSON.stringify(cloudSttProvider)).toBe('migrate')
      if (nearPlan.status !== 'migrate') return
      expect(nearPlan.changesData, JSON.stringify(cloudSttProvider)).toBe(false)
      expect(nearPlan.raw.cloudSttProvider).toEqual(cloudSttProvider)
      expect(nearPlan.raw.temperature).toBe(0.4)
      expect(near.cloudSttProvider).toEqual(cloudSttProvider)
    }
  })

  it('a head version 3 file drops only an exact soniox provider and keeps every other key', () => {
    const stored = {
      [SETTINGS_VERSION_KEY]: 3,
      cloudSttProvider: 'soniox',
      suggestionsEnabled: true,
      providerHint: 'soniox',
      temperature: 0.4,
      micDeviceId: String.raw`\\?\SWD#MMDEVAPI#microphone`,
      inputDeviceLabel: 'Built-in Microphone',
      asrEngine: 'parakeet',
      retiredLegacyKey: { keep: true }
    }
    const snapshot = JSON.parse(JSON.stringify(stored)) as typeof stored
    const plan = planSettingsMigration(stored)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.from).toBe(3)
    expect(plan.to).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(plan.applied).toEqual([
      'drop-meeting-participant',
      'teams-notice-default-on',
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds',
      'drop-plane-clickup'
    ])
    expect(plan.changesData).toBe(true)
    expect(plan.raw.cloudSttProvider).toBe('unconfigured')
    expect(plan.raw.suggestionsEnabled).toBe(true)
    expect(plan.raw.providerHint).toBe('soniox')
    expect(plan.raw.micDeviceId).toBe(stored.micDeviceId)
    expect(plan.raw.inputDeviceLabel).toBe('Built-in Microphone')
    expect(plan.raw.asrEngine).toBe('parakeet')
    expect(plan.raw.temperature).toBe(0.4)
    expect(plan.raw.retiredLegacyKey).toEqual({ keep: true })
    expect(Object.hasOwn(plan.raw, 'cloudSttProvider')).toBe(true)
    expect(stored).toEqual(snapshot)

    const withBoth = {
      [SETTINGS_VERSION_KEY]: 2,
      suggestionsEnabled: 'yes',
      cloudSttProvider: 'soniox',
      temperature: 0.2,
      micDeviceId: String.raw`\\.\usb#vid_046d`
    }
    const bothPlan = planSettingsMigration(withBoth)
    expect(bothPlan.status).toBe('migrate')
    if (bothPlan.status !== 'migrate') return
    expect(bothPlan.applied).toEqual([
      'drop-suggestions-enabled',
      'drop-meeting-participant',
      'teams-notice-default-on',
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds',
      'drop-plane-clickup'
    ])
    expect(bothPlan.changesData).toBe(true)
    expect(bothPlan.raw).not.toHaveProperty('suggestionsEnabled')
    expect(bothPlan.raw.cloudSttProvider).toBe('unconfigured')
    expect(bothPlan.raw.micDeviceId).toBe(withBoth.micDeviceId)
    expect(withBoth.suggestionsEnabled).toBe('yes')
    expect(withBoth.cloudSttProvider).toBe('soniox')

    const quiet = {
      [SETTINGS_VERSION_KEY]: 3,
      cloudSttProvider: 'cloudflare-nova3',
      suggestionsEnabled: false,
      temperature: 0.2,
      asrEngine: 'parakeet'
    }
    const quietPlan = planSettingsMigration(quiet)
    expect(quietPlan.status).toBe('migrate')
    if (quietPlan.status !== 'migrate') return
    expect(quietPlan.changesData).toBe(false)
    expect(quietPlan.applied).toEqual([
      'drop-meeting-participant',
      'teams-notice-default-on',
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds',
      'drop-plane-clickup'
    ])
    expect(quietPlan.raw.cloudSttProvider).toBe('cloudflare-nova3')
    expect(quietPlan.raw.suggestionsEnabled).toBe(false)
    expect(quietPlan.raw.asrEngine).toBe('parakeet')
    expect(stampSettingsVersion(quiet, { ...quiet, overlayOpacity: 0.4 })).toMatchObject({
      [SETTINGS_VERSION_KEY]: 9,
      cloudSttProvider: 'cloudflare-nova3',
      suggestionsEnabled: false,
      overlayOpacity: 0.4
    })
    const held = { ...quiet, cloudSttProvider: 'soniox' }
    expect(stampSettingsVersion(held, { ...held, overlayOpacity: 0.4 })).toEqual({ ...held, overlayOpacity: 0.4 })

    const missing = { [SETTINGS_VERSION_KEY]: 3, temperature: 0.4 }
    const missingPlan = planSettingsMigration(missing)
    expect(missingPlan.status).toBe('migrate')
    if (missingPlan.status !== 'migrate') return
    expect(missingPlan.changesData).toBe(false)
    expect(missingPlan.raw).not.toHaveProperty('cloudSttProvider')

    for (const cloudSttProvider of [
      '',
      ' ',
      ' soniox',
      'soniox ',
      'Soniox',
      'SONIOX',
      'sonoix',
      'soniox\u200b',
      'soniox\n',
      'soniox\u0000',
      null,
      false,
      0,
      ['soniox'],
      { id: 'soniox' }
    ]) {
      const near = {
        [SETTINGS_VERSION_KEY]: 3,
        cloudSttProvider,
        temperature: 0.4,
        micDeviceId: 'Built-in Microphone'
      }
      const nearPlan = planSettingsMigration(near)
      expect(nearPlan.status, JSON.stringify(cloudSttProvider)).toBe('migrate')
      if (nearPlan.status !== 'migrate') return
      expect(nearPlan.changesData, JSON.stringify(cloudSttProvider)).toBe(false)
      expect(nearPlan.raw.cloudSttProvider).toEqual(cloudSttProvider)
      expect(nearPlan.raw.micDeviceId).toBe('Built-in Microphone')
      expect(near.cloudSttProvider).toEqual(cloudSttProvider)
    }

    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: 9, cloudSttProvider: 'soniox' })).toEqual({
      status: 'current'
    })
    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: 10, cloudSttProvider: 'soniox' })).toEqual({
      status: 'future',
      version: 10
    })
    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: '3', cloudSttProvider: 'soniox' }).status).toBe('invalid')
    const versionSix = planSettingsMigration({
      [SETTINGS_VERSION_KEY]: 6,
      cloudSttProvider: 'soniox'
    })
    expect(versionSix.status).toBe('migrate')
    if (versionSix.status === 'migrate') {
      expect(versionSix.applied).toEqual(['drop-metis-command-shortcut', 'drop-home-bounds', 'drop-plane-clickup'])
      expect(versionSix.changesData).toBe(false)
      expect(versionSix.raw.cloudSttProvider).toBe('soniox')
      expect(versionSix.to).toBe(9)
    }
    const atEight = planSettingsMigration({ [SETTINGS_VERSION_KEY]: 8, cloudSttProvider: 'soniox' })
    expect(atEight).toMatchObject({
      status: 'migrate',
      applied: ['drop-plane-clickup'],
      changesData: false,
      to: 9
    })
    if (atEight.status === 'migrate') expect(atEight.raw.cloudSttProvider).toBe('soniox')
  })

  it('drops tap control and an exact soniox provider from one legacy file, in that order', () => {
    const raw = {
      temperature: 0.2,
      tapControl: { enabled: true, profile: null },
      suggestionsEnabled: true,
      cloudSttProvider: 'soniox',
      providerHint: 'soniox',
      retiredLegacyKey: 'keep',
      micDeviceId: String.raw`\\.\usb#vid_046d`
    }
    const plan = planSettingsMigration(raw)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.applied).toEqual([
      'stamp-schema-version',
      'drop-desk-tap-control',
      'drop-suggestions-enabled',
      'drop-meeting-participant',
      'teams-notice-default-on',
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds',
      'drop-plane-clickup'
    ])
    expect(plan.changesData).toBe(true)
    expect(plan.raw).not.toHaveProperty('tapControl')
    expect(plan.raw).not.toHaveProperty('suggestionsEnabled')
    expect(plan.raw.cloudSttProvider).toBe('unconfigured')
    expect(plan.raw.providerHint).toBe('soniox')
    expect(plan.raw.temperature).toBe(0.2)
    expect(plan.raw.retiredLegacyKey).toBe('keep')
    expect(plan.raw.micDeviceId).toBe(raw.micDeviceId)
    expect(raw.tapControl).toEqual({ enabled: true, profile: null })
    expect(raw.suggestionsEnabled).toBe(true)
    expect(raw.cloudSttProvider).toBe('soniox')
  })

  it('does not rewrite a zero-width, broken, or mistyped provider id', () => {
    for (const cloudSttProvider of ['soniox\u200b', 'soniox\n', 'sonoix', 'soniox\u0000']) {
      const near = {
        [SETTINGS_VERSION_KEY]: 2,
        cloudSttProvider,
        temperature: 0.4,
        micDeviceId: 'Built-in Microphone'
      }
      const nearPlan = planSettingsMigration(near)
      expect(nearPlan.status, JSON.stringify(cloudSttProvider)).toBe('migrate')
      if (nearPlan.status !== 'migrate') return
      expect(nearPlan.changesData, JSON.stringify(cloudSttProvider)).toBe(false)
      expect(nearPlan.raw.cloudSttProvider).toEqual(cloudSttProvider)
      expect(nearPlan.raw.micDeviceId).toBe('Built-in Microphone')
      expect(near.cloudSttProvider).toEqual(cloudSttProvider)
    }
  })

  it('keeps macOS and Windows device ids when an exact provider is rewritten', () => {
    const stored = {
      [SETTINGS_VERSION_KEY]: 2,
      cloudSttProvider: 'soniox',
      micDeviceId: String.raw`\\?\SWD#MMDEVAPI#microphone`,
      inputDeviceLabel: 'Built-in Microphone',
      temperature: 0.4
    }
    const plan = planSettingsMigration(stored)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.changesData).toBe(true)
    expect(plan.raw.cloudSttProvider).toBe('unconfigured')
    expect(plan.raw.micDeviceId).toBe(stored.micDeviceId)
    expect(plan.raw.inputDeviceLabel).toBe('Built-in Microphone')
    expect(plan.raw.temperature).toBe(0.4)
    expect(stored.cloudSttProvider).toBe('soniox')
    expect(stored.inputDeviceLabel).toBe('Built-in Microphone')
  })

  it('rewrites an exact provider from managed policy, the saved file, and the next save', () => {
    const store = source('./store')
    expect(store).not.toMatch(/m\.soniox\s*=/)
    expect(store).toContain("managed.cloudSttProvider === 'soniox'")
    expect(store).toContain("raw.cloudSttProvider === 'soniox'")
    expect(store).toContain("next.cloudSttProvider === 'soniox'")
  })

  it('an environment variable does not seat the retired provider', async () => {
    expect(source('./store')).not.toContain('SONIOX_API_KEY')
    expect(source('./store')).not.toMatch(/export function getSonioxApiKey\(/)
    expect(source('./store')).not.toContain('hasSonioxApiKey')
    vi.stubEnv('SONIOX_API_KEY', 'fixture-not-a-real-key')
    const dir = mkdtempSync(join(tmpdir(), 'metis-soniox-env-'))
    try {
      const { app } = await import('electron')
      vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? dir : join(dir, name)))
      const loaded = await import('./store')
      expect(loaded.getEnvKeyProviders()).not.toContain('soniox')
      expect(loaded.getSonioxApiKeyStored()).toBe('')
    } finally {
      vi.unstubAllEnvs()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('drops a leftover key file and leaves every other file, without throwing', async () => {
    expect(source('./store')).toMatch(/try\s*\{\s*clearSonioxApiKey\(\)\s*\}\s*catch/)
    const { app } = await import('electron')
    const loaded = await import('./store')
    const drop = (): void => {
      try {
        loaded.clearSonioxApiKey()
      } catch {
        // Same swallow as boot: a locked file or a directory using the key name stays.
      }
    }
    const dir = mkdtempSync(join(tmpdir(), 'metis-soniox-key-'))
    vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? dir : join(dir, name)))
    try {
      writeFileSync(join(dir, 'key-soniox.bin'), Buffer.from('sealed-fixture'))
      writeFileSync(join(dir, 'key-soniox.bin.tmp'), Buffer.from('partial-fixture'))
      writeFileSync(join(dir, 'key-anthropic.bin'), Buffer.from('keep-provider'))
      writeFileSync(join(dir, 'key-soniox.bin.bak'), Buffer.from('keep-backup'))
      writeFileSync(join(dir, 'settings.json'), Buffer.from('{"temperature":0.4,"asrEngine":"parakeet"}'))
      expect(() => drop()).not.toThrow()
      expect(readFileSync(join(dir, 'key-anthropic.bin')).toString()).toBe('keep-provider')
      expect(readFileSync(join(dir, 'key-soniox.bin.bak')).toString()).toBe('keep-backup')
      expect(readFileSync(join(dir, 'settings.json')).toString()).toContain('"asrEngine":"parakeet"')
      expect(() => readFileSync(join(dir, 'key-soniox.bin'))).toThrow()
      expect(() => readFileSync(join(dir, 'key-soniox.bin.tmp'))).toThrow()
      expect(() => drop()).not.toThrow()

      mkdirSync(join(dir, 'key-soniox.bin'))
      expect(() => drop()).not.toThrow()
      expect(statSync(join(dir, 'key-soniox.bin')).isDirectory()).toBe(true)
      expect(readFileSync(join(dir, 'key-anthropic.bin')).toString()).toBe('keep-provider')
      expect(readFileSync(join(dir, 'key-soniox.bin.bak')).toString()).toBe('keep-backup')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
