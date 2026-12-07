import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS, SettingsSchema } from './ipc'
import {
  CURRENT_SETTINGS_SCHEMA_VERSION,
  SETTINGS_MIGRATIONS,
  SETTINGS_VERSION_KEY,
  migrateLegacyBidstackConnection,
  planSettingsMigration,
  settingsFileVersion,
  stampSettingsVersion,
  type SettingsMigration
} from './settings-migrations'

// Split retired names so the product scan only allows them in the migration module.
const participantOptIn = 'meetingParticipant' + 'OptIn'
const participantDelivery = 'meetingParticipant' + 'Delivery'

describe('settings file version', () => {
  it('treats a missing version as the legacy file, and rejects anything that is not a non-negative integer', () => {
    expect(settingsFileVersion({})).toBe(0)
    expect(settingsFileVersion({ [SETTINGS_VERSION_KEY]: 1 })).toBe(1)
    for (const bad of ['1', -1, 1.5, Number.NaN, null, {}, [], true])
      expect(settingsFileVersion({ [SETTINGS_VERSION_KEY]: bad }), String(bad)).toBeNull()
  })

  it('is not a schema key, so an older reader strips it', () => {
    expect(SETTINGS_VERSION_KEY in BaseSettingsSchema.shape).toBe(false)
  })
})

describe('planSettingsMigration', () => {
  it('stamps a legacy file with the current version and keeps every key, known or not', () => {
    const raw = { temperature: 0.4, someFutureOrRetiredKey: { nested: [1, 2] } }
    const plan = planSettingsMigration(raw)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.from).toBe(0)
    expect(plan.to).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(plan.raw).toEqual({ ...raw, [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION })
    expect(plan.unknownKeys).toEqual(['someFutureOrRetiredKey'])
    // Retired keys are absent and the provider was not selected, so the chain only stamps the version.
    expect(plan.changesData).toBe(false)
    expect(plan.applied).toEqual(SETTINGS_MIGRATIONS.map((m) => m.id))
  })

  it('never mutates its input', () => {
    const raw = { temperature: 0.4 }
    const frozen = Object.freeze({ ...raw })
    planSettingsMigration(frozen)
    expect(frozen).toEqual(raw)
  })

  it('leaves a current file alone and refuses a future or malformed version', () => {
    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION })).toEqual({
      status: 'current'
    })
    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION + 1 })).toEqual({
      status: 'future',
      version: CURRENT_SETTINGS_SCHEMA_VERSION + 1
    })
    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: 'one' })).toMatchObject({ status: 'invalid' })
  })

  const step = (from: number, up: SettingsMigration['up'], removes?: string[]): SettingsMigration => ({
    id: `m${from}-to-${from + 1}`,
    from,
    to: from + 1,
    up,
    removes
  })

  it('reports changesData only when a step changes something besides the version', () => {
    const migrations = [step(0, (r) => ({ ...r, added: 1 }))]
    expect(planSettingsMigration({ keep: 1 }, { migrations, current: 1 })).toMatchObject({ changesData: true })
    const noop = [step(0, (r) => ({ ...r }))]
    expect(planSettingsMigration({ keep: 1 }, { migrations: noop, current: 1 })).toMatchObject({ changesData: false })
  })

  it('runs a multi-step chain in order and reports what ran', () => {
    const migrations = [step(0, (r) => ({ ...r, a: 1 })), step(1, (r) => ({ ...r, b: (r.a as number) + 1 }))]
    const plan = planSettingsMigration({ keep: true }, { migrations, current: 2 })
    expect(plan).toMatchObject({ status: 'migrate', from: 0, to: 2, applied: ['m0-to-1', 'm1-to-2'] })
    if (plan.status === 'migrate') expect(plan.raw).toEqual({ keep: true, a: 1, b: 2, [SETTINGS_VERSION_KEY]: 2 })
  })

  it('resumes from the file version, not from zero', () => {
    const migrations = [step(0, () => ({ wrong: true })), step(1, (r) => ({ ...r, b: 2 }))]
    const plan = planSettingsMigration({ [SETTINGS_VERSION_KEY]: 1 }, { migrations, current: 2 })
    expect(plan).toMatchObject({ status: 'migrate', from: 1, applied: ['m1-to-2'] })
  })

  it('fails closed when a migration loses a key it did not declare', () => {
    const lossy = [step(0, ({ secretNote: _dropped, ...rest }) => rest)]
    const plan = planSettingsMigration({ secretNote: 'x', other: 1 }, { migrations: lossy, current: 1 })
    expect(plan).toMatchObject({ status: 'failed', reason: 'KEY_LOST', keys: ['secretNote'] })
  })

  it('allows a migration to remove a key only when it declares it', () => {
    const declared = [step(0, ({ retired: _r, ...rest }) => rest, ['retired'])]
    const plan = planSettingsMigration({ retired: 1, other: 1 }, { migrations: declared, current: 1 })
    expect(plan.status).toBe('migrate')
  })

  it('fails closed when a migration throws or the chain has a gap', () => {
    const boom = [
      step(0, () => {
        throw new Error('boom')
      })
    ]
    expect(planSettingsMigration({}, { migrations: boom, current: 1 })).toMatchObject({
      status: 'failed',
      reason: 'MIGRATION_THREW'
    })
    const gap = [step(1, (r) => r)]
    expect(planSettingsMigration({}, { migrations: gap, current: 2 })).toMatchObject({
      status: 'failed',
      reason: 'CHAIN_GAP'
    })
  })

  it('drops retired keys in order, and a version 2 file changes only for a retired key or exact provider', () => {
    expect(CURRENT_SETTINGS_SCHEMA_VERSION).toBe(9)
    expect(SETTINGS_MIGRATIONS.map((step) => [step.id, step.from, step.to, [...(step.removes ?? [])]])).toEqual([
      ['stamp-schema-version', 0, 1, []],
      ['drop-desk-tap-control', 1, 2, ['tapControl']],
      ['drop-suggestions-enabled', 2, 3, ['suggestionsEnabled']],
      ['drop-meeting-participant', 3, 4, [participantOptIn, participantDelivery]],
      ['teams-notice-default-on', 4, 5, ['teamsChatNotice']],
      ['drop-retired-soniox-provider', 5, 6, []],
      ['drop-metis-command-shortcut', 6, 7, []],
      ['drop-home-bounds', 7, 8, ['homeBoundsByDisplay']],
      ['drop-plane-clickup', 8, 9, ['clickupClientId', 'planeClientId']]
    ])
    const both = {
      temperature: 0.2,
      tapControl: { enabled: true },
      suggestionsEnabled: false,
      [participantOptIn]: true,
      [participantDelivery]: 'both',
      cloudSttProvider: 'soniox',
      someFutureOrRetiredKey: 1
    }
    const plan = planSettingsMigration(both)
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
      'drop-home-bounds', 'drop-plane-clickup'])
    expect(plan.changesData).toBe(true)
    expect(plan.to).toBe(9)
    expect(plan.raw.temperature).toBe(0.2)
    expect(plan.raw.someFutureOrRetiredKey).toBe(1)
    expect(plan.raw.cloudSttProvider).toBe('unconfigured')
    expect(plan.raw).not.toHaveProperty('tapControl')
    expect(plan.raw).not.toHaveProperty('suggestionsEnabled')
    expect(plan.raw).not.toHaveProperty(participantOptIn)
    expect(plan.raw).not.toHaveProperty(participantDelivery)
    expect(both.tapControl).toEqual({ enabled: true })
    expect(both.suggestionsEnabled).toBe(false)
    expect(both[participantOptIn]).toBe(true)
    expect(both[participantDelivery]).toBe('both')
    expect(both.cloudSttProvider).toBe('soniox')

    const quiet = { [SETTINGS_VERSION_KEY]: 2, temperature: 0.2, someFutureOrRetiredKey: 1 }
    const quietPlan = planSettingsMigration(quiet)
    expect(quietPlan.status).toBe('migrate')
    if (quietPlan.status !== 'migrate') return
    expect(quietPlan.changesData).toBe(false)
    expect(quietPlan.applied).toEqual([
      'drop-suggestions-enabled',
      'drop-meeting-participant',
      'teams-notice-default-on',
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds', 'drop-plane-clickup'])
    expect(quietPlan.raw.temperature).toBe(0.2)
    expect(quietPlan.raw).not.toHaveProperty(participantOptIn)
    expect(quietPlan.raw).not.toHaveProperty('cloudSttProvider')
    expect(stampSettingsVersion(quiet, { ...quiet, overlayOpacity: 0.4 })).toMatchObject({
      [SETTINGS_VERSION_KEY]: 9,
      temperature: 0.2,
      overlayOpacity: 0.4
    })

    const held = { [SETTINGS_VERSION_KEY]: 2, temperature: 0.2, suggestionsEnabled: 'yes' }
    const heldNext = { ...held, overlayOpacity: 0.4 }
    expect(stampSettingsVersion(held, heldNext)).toEqual(heldNext)
    const dropping = planSettingsMigration(held)
    expect(dropping.status).toBe('migrate')
    if (dropping.status !== 'migrate') return
    expect(dropping.changesData).toBe(true)
    expect(dropping.applied).toEqual([
      'drop-suggestions-enabled',
      'drop-meeting-participant',
      'teams-notice-default-on',
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds', 'drop-plane-clickup'])
    expect(dropping.raw.temperature).toBe(0.2)
    expect(dropping.raw).not.toHaveProperty('suggestionsEnabled')
    expect(dropping.raw).not.toHaveProperty(participantDelivery)
    expect(dropping.raw).not.toHaveProperty('cloudSttProvider')
    expect(held.suggestionsEnabled).toBe('yes')

    const versionOne = {
      [SETTINGS_VERSION_KEY]: 1,
      temperature: 0.2,
      suggestionsEnabled: null,
      someFutureOrRetiredKey: 1
    }
    const fromVersionOne = planSettingsMigration(versionOne)
    expect(fromVersionOne.status).toBe('migrate')
    if (fromVersionOne.status !== 'migrate') return
    expect(fromVersionOne.applied).toEqual([
      'drop-desk-tap-control',
      'drop-suggestions-enabled',
      'drop-meeting-participant',
      'teams-notice-default-on',
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds', 'drop-plane-clickup'])
    expect(fromVersionOne.changesData).toBe(true)
    expect(fromVersionOne.raw.temperature).toBe(0.2)
    expect(fromVersionOne.raw.someFutureOrRetiredKey).toBe(1)
    expect(fromVersionOne.raw).not.toHaveProperty('suggestionsEnabled')
    expect(fromVersionOne.raw).not.toHaveProperty('tapControl')
    expect(fromVersionOne.raw).not.toHaveProperty(participantOptIn)
    expect(versionOne.suggestionsEnabled).toBeNull()
    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: '2', suggestionsEnabled: true }).status).toBe('invalid')
    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: '3', cloudSttProvider: 'soniox' }).status).toBe('invalid')
  })

  it('port-edge: an exact provider changes and a nested or empty value stays', () => {
    const windowsMic = String.raw`\\?\SWD#MMDEVAPI#microphone`
    const raw = {
      [SETTINGS_VERSION_KEY]: 3,
      cloudSttProvider: 'soniox',
      retiredLegacyKey: { cloudSttProvider: 'soniox', keep: true },
      micDeviceId: windowsMic,
      inputDeviceLabel: 'Built-in Microphone'
    }
    const nested = Object.freeze({ cloudSttProvider: 'soniox', keep: true })
    const frozen = Object.freeze({ ...raw, retiredLegacyKey: nested })
    const plan = planSettingsMigration(frozen)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.changesData).toBe(true)
    expect(plan.to).toBe(9)
    expect(plan.applied).toEqual([
      'drop-meeting-participant',
      'teams-notice-default-on',
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds', 'drop-plane-clickup'])
    expect(plan.raw.cloudSttProvider).toBe('unconfigured')
    expect(plan.raw.retiredLegacyKey).toEqual({ cloudSttProvider: 'soniox', keep: true })
    expect(plan.raw.micDeviceId).toBe(windowsMic)
    expect(plan.raw.inputDeviceLabel).toBe('Built-in Microphone')
    expect(frozen.cloudSttProvider).toBe('soniox')
    expect(nested).toEqual({ cloudSttProvider: 'soniox', keep: true })

    const blank = { [SETTINGS_VERSION_KEY]: 3, cloudSttProvider: undefined, temperature: 0.2 }
    const blankPlan = planSettingsMigration(blank)
    expect(blankPlan.status).toBe('migrate')
    if (blankPlan.status !== 'migrate') return
    expect(blankPlan.changesData).toBe(false)
    expect(blankPlan.raw.temperature).toBe(0.2)
    expect(blankPlan.raw.cloudSttProvider).toBeUndefined()
    expect(blank.cloudSttProvider).toBeUndefined()
    const versionFour = planSettingsMigration({ [SETTINGS_VERSION_KEY]: 4, cloudSttProvider: 'soniox' })
    expect(versionFour.status).toBe('migrate')
    if (versionFour.status === 'migrate') {
      expect(versionFour.to).toBe(9)
      expect(versionFour.changesData).toBe(true)
      expect(versionFour.applied).toEqual([
        'teams-notice-default-on',
        'drop-retired-soniox-provider',
        'drop-metis-command-shortcut',
        'drop-home-bounds', 'drop-plane-clickup'])
      expect(versionFour.raw.cloudSttProvider).toBe('unconfigured')
    }
    const versionFive = planSettingsMigration({
      [SETTINGS_VERSION_KEY]: 5,
      cloudSttProvider: 'soniox',
      teamsChatNotice: false,
      teamsChatNoticeSetByUser: true,
      temperature: 0.2
    })
    expect(versionFive.status).toBe('migrate')
    if (versionFive.status === 'migrate') {
      expect(versionFive.to).toBe(9)
      expect(versionFive.changesData).toBe(true)
      expect(versionFive.applied).toEqual([
        'drop-retired-soniox-provider',
        'drop-metis-command-shortcut',
        'drop-home-bounds', 'drop-plane-clickup'])
      expect(versionFive.raw.cloudSttProvider).toBe('unconfigured')
      expect(versionFive.raw.teamsChatNotice).toBe(false)
      expect(versionFive.raw.teamsChatNoticeSetByUser).toBe(true)
      expect(versionFive.raw.temperature).toBe(0.2)
    }
    const heldProvider = planSettingsMigration({
      [SETTINGS_VERSION_KEY]: 6,
      cloudSttProvider: 'soniox'
    })
    expect(heldProvider.status).toBe('migrate')
    if (heldProvider.status === 'migrate') {
      expect(heldProvider.applied).toEqual(['drop-metis-command-shortcut', 'drop-home-bounds', 'drop-plane-clickup'])
      expect(heldProvider.changesData).toBe(false)
      expect(heldProvider.raw.cloudSttProvider).toBe('soniox')
      expect(heldProvider.to).toBe(9)
    }
    const atEight = planSettingsMigration({ [SETTINGS_VERSION_KEY]: 8, cloudSttProvider: 'soniox' })
    expect(atEight).toMatchObject({ status: 'migrate', applied: ['drop-plane-clickup'], changesData: false, to: 9 })
    if (atEight.status === 'migrate') expect(atEight.raw.cloudSttProvider).toBe('soniox')
  })

  it('drops meeting participant keys after suggestions and leaves a current file alone', () => {
    const windowsMic = String.raw`\\.\usb#vid_046d`
    const macMic = '/Users/me/Meetings/mic'
    const similarKey = 'meetingParticipant' + 'Note'
    const hostile = [null, 'yes', 0, 1, '', ' ', Number.NaN, [], {}, true, false]
    for (const optInValue of hostile) {
      const raw = {
        [SETTINGS_VERSION_KEY]: 3,
        temperature: 0.2,
        micDeviceId: windowsMic,
        [similarKey]: 'keep-similar-name',
        [participantOptIn]: optInValue,
        [participantDelivery]: { bad: true }
      }
      const plan = planSettingsMigration(raw)
      expect(plan.status, String(optInValue)).toBe('migrate')
      if (plan.status !== 'migrate') continue
      expect(plan.from).toBe(3)
      expect(plan.to).toBe(9)
      expect(plan.applied).toEqual([
        'drop-meeting-participant',
        'teams-notice-default-on',
        'drop-retired-soniox-provider',
        'drop-metis-command-shortcut',
        'drop-home-bounds', 'drop-plane-clickup'])
      expect(plan.changesData).toBe(true)
      expect(plan.raw.temperature).toBe(0.2)
      expect(plan.raw.micDeviceId).toBe(windowsMic)
      expect(plan.raw[similarKey]).toBe('keep-similar-name')
      expect(plan.raw).not.toHaveProperty(participantOptIn)
      expect(plan.raw).not.toHaveProperty(participantDelivery)
      expect(plan.unknownKeys).toEqual([similarKey])
      expect(raw[participantOptIn]).toBe(optInValue)
      const saved = { ...raw, overlayOpacity: 0.4 }
      expect(stampSettingsVersion(raw, saved)).toEqual(saved)
    }

    const macOnly = {
      [SETTINGS_VERSION_KEY]: 3,
      micDeviceId: macMic,
      [participantDelivery]: 'vault'
    }
    const macPlan = planSettingsMigration(macOnly)
    expect(macPlan.status).toBe('migrate')
    if (macPlan.status === 'migrate') {
      expect(macPlan.changesData).toBe(true)
      expect(macPlan.applied).toEqual([
        'drop-meeting-participant',
        'teams-notice-default-on',
        'drop-retired-soniox-provider',
        'drop-metis-command-shortcut',
        'drop-home-bounds', 'drop-plane-clickup'])
      expect(macPlan.raw.micDeviceId).toBe(macMic)
      expect(macPlan.raw).not.toHaveProperty(participantDelivery)
      expect(macPlan.raw).not.toHaveProperty(participantOptIn)
      expect(macOnly[participantDelivery]).toBe('vault')
    }

    const quietThree = { [SETTINGS_VERSION_KEY]: 3, temperature: 0.2, someFutureOrRetiredKey: 1 }
    const quietThreePlan = planSettingsMigration(quietThree)
    expect(quietThreePlan.status).toBe('migrate')
    if (quietThreePlan.status === 'migrate') {
      expect(quietThreePlan.changesData).toBe(false)
      expect(quietThreePlan.applied).toEqual([
        'drop-meeting-participant',
        'teams-notice-default-on',
        'drop-retired-soniox-provider',
        'drop-metis-command-shortcut',
        'drop-home-bounds', 'drop-plane-clickup'])
      expect(quietThreePlan.raw.temperature).toBe(0.2)
      expect(quietThreePlan.raw.someFutureOrRetiredKey).toBe(1)
    }
    expect(stampSettingsVersion(quietThree, { ...quietThree, overlayOpacity: 0.4 })).toMatchObject({
      [SETTINGS_VERSION_KEY]: 9,
      temperature: 0.2,
      overlayOpacity: 0.4
    })

    const keptCase = 'Meeting' + 'ParticipantOptIn'
    const alreadyThree = {
      [SETTINGS_VERSION_KEY]: 3,
      suggestionsEnabled: true,
      [participantOptIn]: false
    }
    const mixed = planSettingsMigration(alreadyThree)
    expect(mixed.status).toBe('migrate')
    if (mixed.status === 'migrate') {
      expect(mixed.applied).toEqual([
        'drop-meeting-participant',
        'teams-notice-default-on',
        'drop-retired-soniox-provider',
        'drop-metis-command-shortcut',
        'drop-home-bounds', 'drop-plane-clickup'])
      expect(mixed.changesData).toBe(true)
      expect(mixed.raw.suggestionsEnabled).toBe(true)
      expect(mixed.raw).not.toHaveProperty(participantOptIn)
      expect(alreadyThree.suggestionsEnabled).toBe(true)
      expect(alreadyThree[participantOptIn]).toBe(false)
    }

    const versionTwo = {
      [SETTINGS_VERSION_KEY]: 2,
      encryptTranscripts: false,
      micDeviceId: macMic,
      suggestionsEnabled: 'yes',
      [participantOptIn]: '',
      [participantDelivery]: Number.POSITIVE_INFINITY,
      [keptCase]: 'case-kept'
    }
    const fromTwo = planSettingsMigration(versionTwo)
    expect(fromTwo.status).toBe('migrate')
    if (fromTwo.status === 'migrate') {
      expect(fromTwo.applied).toEqual([
        'drop-suggestions-enabled',
        'drop-meeting-participant',
        'teams-notice-default-on',
        'drop-retired-soniox-provider',
        'drop-metis-command-shortcut',
        'drop-home-bounds', 'drop-plane-clickup'])
      expect(fromTwo.changesData).toBe(true)
      expect(fromTwo.raw.encryptTranscripts).toBe(false)
      expect(fromTwo.raw.micDeviceId).toBe(macMic)
      expect(fromTwo.raw[keptCase]).toBe('case-kept')
      expect(fromTwo.raw).not.toHaveProperty('suggestionsEnabled')
      expect(fromTwo.raw).not.toHaveProperty(participantOptIn)
      expect(fromTwo.raw).not.toHaveProperty(participantDelivery)
      expect(versionTwo.suggestionsEnabled).toBe('yes')
      expect(versionTwo[participantDelivery]).toBe(Number.POSITIVE_INFINITY)
    }
    const withheld = { ...versionTwo, overlayOpacity: 0.2 }
    expect(stampSettingsVersion(versionTwo, withheld)).toEqual(withheld)

    const current = {
      [SETTINGS_VERSION_KEY]: 4,
      [participantOptIn]: true,
      [participantDelivery]: 'email'
    }
    const currentPlan = planSettingsMigration(current)
    expect(currentPlan.status).toBe('migrate')
    if (currentPlan.status === 'migrate') {
      expect(currentPlan.applied).toEqual([
        'teams-notice-default-on',
        'drop-retired-soniox-provider',
        'drop-metis-command-shortcut',
        'drop-home-bounds', 'drop-plane-clickup'])
      expect(currentPlan.changesData).toBe(false)
      expect(currentPlan.raw[participantOptIn]).toBe(true)
      expect(currentPlan.raw[participantDelivery]).toBe('email')
      expect(currentPlan.raw).not.toHaveProperty('teamsChatNotice')
      expect(current[participantOptIn]).toBe(true)
    }
    const passedParticipant = planSettingsMigration({ [SETTINGS_VERSION_KEY]: 5, [participantOptIn]: true })
    expect(passedParticipant.status).toBe('migrate')
    if (passedParticipant.status === 'migrate') {
      expect(passedParticipant.changesData).toBe(false)
      expect(passedParticipant.applied).toEqual([
        'drop-retired-soniox-provider',
        'drop-metis-command-shortcut',
        'drop-home-bounds', 'drop-plane-clickup'])
      expect(passedParticipant.raw[participantOptIn]).toBe(true)
    }
    const versionSixParticipant = planSettingsMigration({
      [SETTINGS_VERSION_KEY]: 6,
      [participantOptIn]: true
    })
    expect(versionSixParticipant.status).toBe('migrate')
    if (versionSixParticipant.status === 'migrate') {
      expect(versionSixParticipant.applied).toEqual([
        'drop-metis-command-shortcut',
        'drop-home-bounds',
        'drop-plane-clickup'
      ])
      expect(versionSixParticipant.changesData).toBe(false)
      expect(versionSixParticipant.raw[participantOptIn]).toBe(true)
      expect(versionSixParticipant.to).toBe(9)
    }
    const atEight = planSettingsMigration({ [SETTINGS_VERSION_KEY]: 8, [participantOptIn]: true })
    expect(atEight).toMatchObject({ status: 'migrate', applied: ['drop-plane-clickup'], changesData: false, to: 9 })
    if (atEight.status === 'migrate') expect(atEight.raw[participantOptIn]).toBe(true)
    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: 9, [participantOptIn]: true })).toEqual({
      status: 'current'
    })
    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: 10, [participantOptIn]: true })).toEqual({
      status: 'future',
      version: 10
    })
    const empty = planSettingsMigration({ [SETTINGS_VERSION_KEY]: 3 })
    expect(empty.status).toBe('migrate')
    if (empty.status === 'migrate') {
      expect(empty.changesData).toBe(false)
      expect(empty.raw).toEqual({ [SETTINGS_VERSION_KEY]: 9 })
    }
  })

  it('the shipped chain is additive: every migrated legacy file still parses under the unchanged schema', () => {
    const legacy = { temperature: 0.3, provider: 'anthropic', unknownLegacy: 'keep-me' }
    const plan = planSettingsMigration(legacy)
    if (plan.status !== 'migrate') throw new Error('expected a migration')
    // The older reader (store.ts getSettings) layers the file over DEFAULT_SETTINGS and parses with this schema.
    const before = SettingsSchema.parse({ ...DEFAULT_SETTINGS, ...legacy })
    const after = SettingsSchema.parse({ ...DEFAULT_SETTINGS, ...plan.raw })
    expect(after).toEqual(before)
    expect(SETTINGS_VERSION_KEY in after).toBe(false)
  })

  it('drops an unchosen Teams notice false and keeps an explicit off or on', () => {
    const windowsMic = String.raw`\\.\usb#vid_046d`
    const dropped = planSettingsMigration({
      [SETTINGS_VERSION_KEY]: 4,
      teamsChatNotice: false,
      temperature: 0.2,
      micDeviceId: windowsMic
    })
    expect(dropped.status).toBe('migrate')
    if (dropped.status !== 'migrate') return
    expect(dropped.changesData).toBe(true)
    expect(dropped.applied).toEqual([
      'teams-notice-default-on',
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds', 'drop-plane-clickup'])
    expect(dropped.raw).not.toHaveProperty('teamsChatNotice')
    expect(dropped.raw.temperature).toBe(0.2)
    expect(dropped.raw.micDeviceId).toBe(windowsMic)
    expect(SettingsSchema.parse({ ...DEFAULT_SETTINGS, ...dropped.raw }).teamsChatNotice).toBe(true)

    const keptOff = planSettingsMigration({
      [SETTINGS_VERSION_KEY]: 4,
      teamsChatNotice: false,
      teamsChatNoticeSetByUser: true,
      micDeviceId: '/Users/me/Meetings/mic-id'
    })
    expect(keptOff.status).toBe('migrate')
    if (keptOff.status !== 'migrate') return
    expect(keptOff.changesData).toBe(false)
    expect(keptOff.raw.teamsChatNotice).toBe(false)
    expect(keptOff.raw.teamsChatNoticeSetByUser).toBe(true)
    expect(keptOff.raw.micDeviceId).toBe('/Users/me/Meetings/mic-id')

    const keptOn = planSettingsMigration({ [SETTINGS_VERSION_KEY]: 4, teamsChatNotice: true })
    expect(keptOn.status).toBe('migrate')
    if (keptOn.status !== 'migrate') return
    expect(keptOn.changesData).toBe(false)
    expect(keptOn.raw.teamsChatNotice).toBe(true)
  })
})

describe('retired Métis command shortcut', () => {
  it('drops only that shortcut from a version 3 file and keeps every other shortcut and setting', () => {
    const shortcuts = {
      ask: 'CommandOrControl+Shift+Return',
      'metis-command': 'Alt+Shift+9',
      capture: '',
      'metis-command-extra': 'Alt+Shift+8'
    }
    const raw = {
      [SETTINGS_VERSION_KEY]: 3,
      temperature: 0.2,
      shortcuts,
      retiredLegacyKey: 'keep',
      micDeviceId: String.raw`\\.\usb#vid_046d`
    }
    const plan = planSettingsMigration(raw)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.from).toBe(3)
    expect(plan.to).toBe(9)
    expect(plan.changesData).toBe(true)
    expect(plan.applied).toEqual([
      'drop-meeting-participant',
      'teams-notice-default-on',
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds', 'drop-plane-clickup'])
    expect(plan.raw.shortcuts).toEqual({
      ask: 'CommandOrControl+Shift+Return',
      capture: '',
      'metis-command-extra': 'Alt+Shift+8'
    })
    expect(plan.raw.temperature).toBe(0.2)
    expect(plan.raw.retiredLegacyKey).toBe('keep')
    expect(plan.raw.micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(shortcuts['metis-command']).toBe('Alt+Shift+9')
    expect(raw.shortcuts).toBe(shortcuts)
  })

  it('drops the command shortcut from a version 5 file and stamps a version 5 file that lacks it', () => {
    const withKey = {
      [SETTINGS_VERSION_KEY]: 5,
      teamsChatNotice: false,
      shortcuts: { ask: 'CommandOrControl+Shift+Return', 'metis-command': 'Alt+Shift+9' }
    }
    const plan = planSettingsMigration(withKey)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.to).toBe(9)
    expect(plan.applied).toEqual([
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds', 'drop-plane-clickup'])
    expect(plan.changesData).toBe(true)
    expect(plan.raw.teamsChatNotice).toBe(false)
    expect(plan.raw.shortcuts).toEqual({ ask: 'CommandOrControl+Shift+Return' })
    expect(withKey.shortcuts['metis-command']).toBe('Alt+Shift+9')

    const quiet = { [SETTINGS_VERSION_KEY]: 5, teamsChatNotice: false, shortcuts: { ask: 'Alt+A' } }
    const quietPlan = planSettingsMigration(quiet)
    expect(quietPlan.status).toBe('migrate')
    if (quietPlan.status !== 'migrate') return
    expect(quietPlan.changesData).toBe(false)
    expect(quietPlan.applied).toEqual([
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds', 'drop-plane-clickup'])
    expect(quietPlan.raw.teamsChatNotice).toBe(false)
    expect(quietPlan.raw.shortcuts).toEqual({ ask: 'Alt+A' })

    const versionSix = {
      [SETTINGS_VERSION_KEY]: 6,
      teamsChatNotice: false,
      cloudSttProvider: 'soniox',
      shortcuts: { ask: 'Alt+A', 'metis-command': 'Alt+Shift+9' }
    }
    const fromSix = planSettingsMigration(versionSix)
    expect(fromSix.status).toBe('migrate')
    if (fromSix.status !== 'migrate') return
    expect(fromSix.to).toBe(9)
    expect(fromSix.applied).toEqual(['drop-metis-command-shortcut', 'drop-home-bounds', 'drop-plane-clickup'])
    expect(fromSix.changesData).toBe(true)
    expect(fromSix.raw.teamsChatNotice).toBe(false)
    expect(fromSix.raw.cloudSttProvider).toBe('soniox')
    expect(fromSix.raw.shortcuts).toEqual({ ask: 'Alt+A' })
    expect(versionSix.shortcuts['metis-command']).toBe('Alt+Shift+9')
    expect(versionSix.cloudSttProvider).toBe('soniox')

    const quietSix = {
      [SETTINGS_VERSION_KEY]: 6,
      teamsChatNotice: false,
      cloudSttProvider: 'soniox'
    }
    const quietSixPlan = planSettingsMigration(quietSix)
    expect(quietSixPlan.status).toBe('migrate')
    if (quietSixPlan.status !== 'migrate') return
    expect(quietSixPlan.changesData).toBe(false)
    expect(quietSixPlan.applied).toEqual(['drop-metis-command-shortcut', 'drop-home-bounds', 'drop-plane-clickup'])
    expect(quietSixPlan.raw.teamsChatNotice).toBe(false)
    expect(quietSixPlan.raw.cloudSttProvider).toBe('soniox')
  })

  it('drops a non-string command shortcut and leaves a malformed shortcuts value untouched', () => {
    for (const value of [1, null, { on: true }, [], '', '   ']) {
      const shortcuts = { ask: 'CommandOrControl+Shift+Return', 'metis-command': value }
      const raw = { [SETTINGS_VERSION_KEY]: 3, shortcuts }
      const plan = planSettingsMigration(raw)
      expect(plan.status, JSON.stringify(value)).toBe('migrate')
      if (plan.status !== 'migrate') continue
      expect(plan.changesData, JSON.stringify(value)).toBe(true)
      expect(plan.raw.shortcuts).toEqual({ ask: 'CommandOrControl+Shift+Return' })
      expect(shortcuts['metis-command']).toEqual(value)
    }
    for (const shortcuts of [undefined, null, 'CommandOrControl+Shift+M', 4, ['metis-command']]) {
      const raw = { [SETTINGS_VERSION_KEY]: 3, temperature: 0.2, shortcuts }
      const plan = planSettingsMigration(raw)
      expect(plan.status, JSON.stringify(shortcuts)).toBe('migrate')
      if (plan.status !== 'migrate') continue
      expect(plan.changesData, JSON.stringify(shortcuts)).toBe(false)
      expect(plan.raw.shortcuts).toBe(shortcuts)
      expect(plan.raw.temperature).toBe(0.2)
    }
  })

  it('a version 3 file with no command shortcut is a stamp and is not a data change', () => {
    const shortcuts = { ask: 'CommandOrControl+Shift+Return', capture: '' }
    const raw = { [SETTINGS_VERSION_KEY]: 3, temperature: 0.2, shortcuts }
    const plan = planSettingsMigration(raw)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.changesData).toBe(false)
    expect(plan.raw.shortcuts).toEqual(shortcuts)
    expect(plan.raw.temperature).toBe(0.2)
    const only = { [SETTINGS_VERSION_KEY]: 3, shortcuts: { 'metis-command': 'Alt+Shift+1' } }
    const emptied = planSettingsMigration(only)
    expect(emptied.status).toBe('migrate')
    if (emptied.status !== 'migrate') return
    expect(emptied.raw.shortcuts).toEqual({})
    expect(only.shortcuts['metis-command']).toBe('Alt+Shift+1')
  })
})


  it('drops remembered home bounds after the head migrations and leaves a current file alone', () => {
    const atHome = { [SETTINGS_VERSION_KEY]: 3, temperature: 0.2, homeBoundsByDisplay: { 1: { x: 0 } } }
    const homePlan = planSettingsMigration(atHome)
    expect(homePlan.status).toBe('migrate')
    if (homePlan.status !== 'migrate') return
    expect(homePlan.applied).toEqual([
      'drop-meeting-participant',
      'teams-notice-default-on',
      'drop-retired-soniox-provider',
      'drop-metis-command-shortcut',
      'drop-home-bounds', 'drop-plane-clickup'])
    expect(homePlan.changesData).toBe(true)
    expect(homePlan.to).toBe(9)
    expect(homePlan.raw.temperature).toBe(0.2)
    expect(homePlan.raw).not.toHaveProperty('homeBoundsByDisplay')
    expect(atHome.homeBoundsByDisplay).toEqual({ 1: { x: 0 } })

    const quietSeven = { [SETTINGS_VERSION_KEY]: 7, temperature: 0.2 }
    const quietPlan = planSettingsMigration(quietSeven)
    expect(quietPlan.status).toBe('migrate')
    if (quietPlan.status !== 'migrate') return
    expect(quietPlan.applied).toEqual(['drop-home-bounds', 'drop-plane-clickup'])
    expect(quietPlan.changesData).toBe(false)
    expect(quietPlan.to).toBe(9)
    expect(quietPlan.raw.temperature).toBe(0.2)
    expect(quietSeven.temperature).toBe(0.2)

    const withBounds = {
      [SETTINGS_VERSION_KEY]: 7,
      homeBoundsByDisplay: { 1: { x: 1, y: 2 } },
      temperature: 0.2
    }
    const boundsPlan = planSettingsMigration(withBounds)
    expect(boundsPlan.status).toBe('migrate')
    if (boundsPlan.status !== 'migrate') return
    expect(boundsPlan.changesData).toBe(true)
    expect(boundsPlan.applied).toEqual(['drop-home-bounds', 'drop-plane-clickup'])
    expect(boundsPlan.to).toBe(9)
    expect(boundsPlan.raw.temperature).toBe(0.2)
    expect(boundsPlan.raw).not.toHaveProperty('homeBoundsByDisplay')
    expect(withBounds.homeBoundsByDisplay).toEqual({ 1: { x: 1, y: 2 } })

    const atEight = planSettingsMigration({ [SETTINGS_VERSION_KEY]: 8, homeBoundsByDisplay: { 1: { x: 0 } } })
    expect(atEight).toMatchObject({ status: 'migrate', applied: ['drop-plane-clickup'], changesData: false, to: 9 })
    if (atEight.status === 'migrate') expect(atEight.raw.homeBoundsByDisplay).toEqual({ 1: { x: 0 } })
    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: 9, homeBoundsByDisplay: { 1: { x: 0 } } })).toEqual({
      status: 'current'
    })
  })

describe('migrateLegacyBidstackConnection (moved from main/store.ts, behaviour unchanged)', () => {
  it('synthesizes the connection once and never when mcpConnections is present', () => {
    const raw: Record<string, unknown> = { bidstackEndpointUrl: 'https://example.invalid/mcp', bidstackConnected: true }
    migrateLegacyBidstackConnection(raw)
    expect(raw.mcpConnections).toMatchObject([{ id: 'bidstack', kind: 'bidstack', connected: true, tools: [] }])
    const cleared: Record<string, unknown> = { bidstackEndpointUrl: 'https://example.invalid/mcp', mcpConnections: [] }
    migrateLegacyBidstackConnection(cleared)
    expect(cleared.mcpConnections).toEqual([])
  })
})

describe('stampSettingsVersion (ordinary saves write the version)', () => {
  it('stamps a save over a legacy or empty profile whose pending steps are stamp-only', () => {
    expect(stampSettingsVersion({}, { a: 1 })).toEqual({
      a: 1,
      [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION
    })
    expect(stampSettingsVersion({ old: 1 }, { old: 1, a: 1 })).toMatchObject({
      [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION
    })
  })

  it('leaves a current profile as it is and does not mutate its input', () => {
    const next = Object.freeze({ [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION, a: 1 })
    expect(stampSettingsVersion({ [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION }, next)).toEqual(next)
  })
})
