/**
 * Desk Tap Control is removed. Stored `tapControl` is dropped on load, the settings card and the
 * capture runtime are gone, and nothing in the app starts a tap mic, worklet, timer, or process.
 *
 * MQA-083, MQA-084 and MQA-158 were defects in that control. Their regression is this file: the
 * control cannot come back. MQA-082's hide toggle stays in app-audit-fixes.contract.test.ts.
 *
 * The protected worklet suite still imports the onset helper, so that helper and its worklet string
 * stay on disk. No app entry point may import them.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS, IPC, SettingsSchema } from '@shared/ipc'
import { planSettingsMigration, SETTINGS_VERSION_KEY } from '@shared/settings-migrations'
import { isRegisteredSettingKey } from '@shared/settings-registry'
import { readModuleSource } from '../test-helpers/module-source'
import { validSettingsKeysOnly } from './fresh-lean-speech-defaults'

const root = join(__dirname, '../..')
const renderer = join(root, 'src/renderer/src')
const TAP_DIR = join(root, 'src/renderer/src/lib/tap')
const MENTION = /tapControl|TapControlCard|TapCalibration|startTapControl|useTapControl|Desk Tap Control/
const migrationRel = relative(
  root,
  readModuleSource(join(root, 'src/shared'), './settings-migrations').path
).split(sep).join('/')

function isSettingsMigration(file: string): boolean {
  return file === migrationRel
}

function storedTap(): Record<string, unknown> {
  return {
    enabled: true,
    armOnlyWhileListening: false,
    sensitivity: 0.25,
    zoneActions: ['hide'],
    profile: {
      version: 1,
      sampleRate: 48000,
      micDeviceId: 'default',
      mean: [0, 1],
      std: [1, 1],
      zones: [{ name: 'Zone 1', centroid: [0, 1] }],
      negatives: [[1, 0]],
      dAccept: 1.5,
      levelRange: { min: -40, max: -6 },
      createdAt: 1_700_000_000_000
    }
  }
}

function productionSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      if (full === TAP_DIR) continue
      productionSources(full, out)
      continue
    }
    if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) out.push(full)
  }
  return out
}

function mentionsOutsideTap(): string[] {
  return productionSources(join(root, 'src'))
    .map((file) => relative(root, file).split(sep).join('/'))
    .filter((file) => !isSettingsMigration(file))
    .filter((file) => MENTION.test(readFileSync(join(root, file), 'utf8')))
}

describe('Desk Tap Control is removed from settings', () => {
  it('the schema, the defaults, and the registry no longer have tapControl', () => {
    expect(Object.hasOwn(BaseSettingsSchema.shape, 'tapControl')).toBe(false)
    expect(Object.hasOwn(DEFAULT_SETTINGS, 'tapControl')).toBe(false)
    expect(isRegisteredSettingKey('tapControl')).toBe(false)
  })

  it('a valid stored profile is dropped and neighbouring settings stay', () => {
    const parsed = SettingsSchema.parse({
      ...DEFAULT_SETTINGS,
      overlayOpacity: 0.42,
      micDeviceId: 'usb-headset',
      redactSensitive: false,
      asrLanguage: 'fr',
      timeSaved: { writeupRatio: 0.5, floorMin: 4, capMin: 40 },
      usageStats: { meetingsSummarized: 3, conversationMinutes: 12.5, firstMeetingAt: 9 },
      tapControl: storedTap()
    })
    expect(parsed.overlayOpacity).toBe(0.42)
    expect(parsed.micDeviceId).toBe('usb-headset')
    expect(parsed.redactSensitive).toBe(false)
    expect(parsed.asrLanguage).toBe('fr')
    expect(parsed.timeSaved).toEqual({ writeupRatio: 0.5, floorMin: 4, capMin: 40 })
    expect(parsed.usageStats).toEqual({ meetingsSummarized: 3, conversationMinutes: 12.5, firstMeetingAt: 9 })
    expect(parsed.licenseGateEnabled).toBe(DEFAULT_SETTINGS.licenseGateEnabled)
    expect(Object.hasOwn(parsed, 'tapControl')).toBe(false)
  })

  it('a Windows-shaped device id survives while the tap key is dropped', () => {
    const parsed = SettingsSchema.parse({
      ...DEFAULT_SETTINGS,
      micDeviceId: String.raw`\\.\usb#vid_046d`,
      tapControl: storedTap()
    })
    expect(parsed.micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(Object.hasOwn(parsed, 'tapControl')).toBe(false)
  })

  it('malformed, empty, and hostile tap values do not fail the load and do not erase other keys', () => {
    const hostile = [
      null,
      'armed',
      [],
      0,
      true,
      { enabled: 'yes' },
      { enabled: true, sensitivity: 9, zoneActions: ['hide', 'hide', 'hide', 'hide', 'hide'] },
      { profile: { version: 99 } },
      { profile: null },
      {}
    ]
    for (const tapControl of hostile) {
      const parsed = SettingsSchema.safeParse({
        ...DEFAULT_SETTINGS,
        overlayOpacity: 0.33,
        micDeviceId: '',
        tapControl
      })
      expect(parsed.success, JSON.stringify(tapControl)).toBe(true)
      if (!parsed.success) continue
      expect(parsed.data.overlayOpacity).toBe(0.33)
      expect(parsed.data.micDeviceId).toBe('')
      expect(parsed.data.provider).toBe(DEFAULT_SETTINGS.provider)
      expect(Object.hasOwn(parsed.data, 'tapControl')).toBe(false)
    }
  })

  it('a file that only adds tapControl still loads the defaults, with no tap key', () => {
    const parsed = SettingsSchema.parse({ ...DEFAULT_SETTINGS, tapControl: storedTap() })
    expect(parsed).toEqual(DEFAULT_SETTINGS)
    expect(Object.hasOwn(parsed, 'tapControl')).toBe(false)
  })

  it('a settings write drops the key, including a broken value, and keeps the keys it understands', () => {
    const clean = validSettingsKeysOnly({
      overlayOpacity: 0.42,
      micDeviceId: 'usb-headset',
      tapControl: storedTap(),
      notASetting: { secret: true }
    })
    expect(clean).toEqual({ overlayOpacity: 0.42, micDeviceId: 'usb-headset' })

    for (const tapControl of [null, 'armed', [], { enabled: 'yes' }, { profile: null }]) {
      const broken = validSettingsKeysOnly({ overlayOpacity: 0.4, timeSaved: DEFAULT_SETTINGS.timeSaved, tapControl })
      expect(broken.overlayOpacity).toBe(0.4)
      expect(broken.timeSaved).toEqual(DEFAULT_SETTINGS.timeSaved)
      expect(broken.tapControl).toBeUndefined()
    }
  })
})

describe('a stored tapControl key is dropped when the settings file is loaded', () => {
  it('a versioned file loses only tapControl', () => {
    const raw = {
      [SETTINGS_VERSION_KEY]: 1,
      overlayOpacity: 0.42,
      micDeviceId: 'usb-headset',
      someFutureOrRetiredKey: { keep: true },
      tapControl: storedTap()
    }
    const plan = planSettingsMigration(raw)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.raw).not.toHaveProperty('tapControl')
    expect(plan.raw.overlayOpacity).toBe(0.42)
    expect(plan.raw.micDeviceId).toBe('usb-headset')
    expect(plan.raw.someFutureOrRetiredKey).toEqual({ keep: true })
    expect(plan.unknownKeys).toEqual(['someFutureOrRetiredKey'])
    expect(raw.tapControl).toEqual(storedTap())
  })

  it('a legacy file drops a broken tap value and keeps the other keys', () => {
    const usageStats = { meetingsSummarized: 3, conversationMinutes: 12, firstMeetingAt: 5 }
    const raw = { overlayOpacity: 0.2, usageStats, tapControl: null }
    const plan = planSettingsMigration(raw)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.raw).not.toHaveProperty('tapControl')
    expect(plan.raw.overlayOpacity).toBe(0.2)
    expect(plan.raw.usageStats).toEqual(usageStats)
    expect(plan.changesData).toBe(true)
    expect(raw).toEqual({ overlayOpacity: 0.2, usageStats, tapControl: null })
  })

  it('malformed tap values are removed without throwing', () => {
    const hostile = [null, 'armed', [], 0, { enabled: 'yes' }, { profile: null }, {}]
    for (const tapControl of hostile) {
      expect(() => planSettingsMigration({ overlayOpacity: 0.5, tapControl })).not.toThrow()
      const plan = planSettingsMigration({ overlayOpacity: 0.5, tapControl })
      expect(plan.status).toBe('migrate')
      if (plan.status !== 'migrate') continue
      expect(plan.raw).not.toHaveProperty('tapControl')
      expect(plan.raw.overlayOpacity).toBe(0.5)
    }
  })

  it('a file that never had the key is not rewritten for it', () => {
    const plan = planSettingsMigration({ overlayOpacity: 0.4, someFutureOrRetiredKey: 1 })
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.changesData).toBe(false)
    expect(plan.raw.overlayOpacity).toBe(0.4)
    expect(plan.raw.someFutureOrRetiredKey).toBe(1)
  })
})

describe('Desk Tap Control cannot start', () => {
  const gone = [
    './features/settings/TapControlCard',
    './components/TapCalibration',
    './lib/tap/tap-control',
    './lib/tap/calibrate',
    './lib/tap/classify',
    './lib/tap/features',
    './lib/tap/tap-profile'
  ]

  it('the card, the calibration entry, and the capture runtime do not resolve', () => {
    for (const specifier of gone) {
      expect(() => readModuleSource(renderer, specifier), specifier).toThrow(/did not resolve/)
    }
  })

  it('no production source outside the protected worklet helper mentions the control', () => {
    expect(mentionsOutsideTap()).toEqual([])
  })

  it('there is no tap IPC channel and the main and preload processes do not start one', () => {
    const channels = Object.values(IPC).filter((channel) => /tap-control|desk-tap|tapControl/i.test(channel))
    expect(channels).toEqual([])
    const main = readModuleSource(join(root, 'src/main'), './index').text
    const preload = readModuleSource(join(root, 'src/preload'), './index').text
    expect(main).not.toMatch(MENTION)
    expect(preload).not.toMatch(MENTION)
    expect(main).not.toMatch(/registerProcessor\('tap-worklet'|new AudioWorkletNode/)
    expect(preload).not.toMatch(/registerProcessor\('tap-worklet'|new AudioWorkletNode/)
  })

  it('the protected worklet helper stays, and the app shell does not import it', () => {
    for (const specifier of ['./lib/tap/tap-worklet-src', './lib/tap/gates', './lib/tap/onset', './lib/tap/fft']) {
      expect(readModuleSource(renderer, specifier).text.length, specifier).toBeGreaterThan(0)
    }
    const app = readModuleSource(renderer, './App').text
    const settings = readModuleSource(renderer, './features/settings/SettingsRoot').text
    const audio = readModuleSource(renderer, './features/settings/AudioTab').text
    for (const source of [app, settings, audio]) {
      expect(source).not.toMatch(/lib\/tap|tap-worklet|startTapControl|TapControlCard|useTapControl/)
    }
  })
})
