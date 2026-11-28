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
    expect(plan.changesData).toBe(false) // retired keys are absent, so the chain only stamps the version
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

  it('drops retired keys in order, and a version 2 file changes only when suggestionsEnabled is present', () => {
    expect(CURRENT_SETTINGS_SCHEMA_VERSION).toBe(3)
    expect(SETTINGS_MIGRATIONS.map((step) => [step.id, step.from, step.to, [...(step.removes ?? [])]])).toEqual([
      ['stamp-schema-version', 0, 1, []],
      ['drop-desk-tap-control', 1, 2, ['tapControl']],
      ['drop-suggestions-enabled', 2, 3, ['suggestionsEnabled']]
    ])
    const both = {
      temperature: 0.2,
      tapControl: { enabled: true },
      suggestionsEnabled: false,
      someFutureOrRetiredKey: 1
    }
    const plan = planSettingsMigration(both)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.applied).toEqual(['stamp-schema-version', 'drop-desk-tap-control', 'drop-suggestions-enabled'])
    expect(plan.changesData).toBe(true)
    expect(plan.raw.temperature).toBe(0.2)
    expect(plan.raw.someFutureOrRetiredKey).toBe(1)
    expect(plan.raw).not.toHaveProperty('tapControl')
    expect(plan.raw).not.toHaveProperty('suggestionsEnabled')
    expect(both.tapControl).toEqual({ enabled: true })
    expect(both.suggestionsEnabled).toBe(false)

    const quiet = { [SETTINGS_VERSION_KEY]: 2, temperature: 0.2, someFutureOrRetiredKey: 1 }
    const quietPlan = planSettingsMigration(quiet)
    expect(quietPlan.status).toBe('migrate')
    if (quietPlan.status !== 'migrate') return
    expect(quietPlan.changesData).toBe(false)
    expect(quietPlan.applied).toEqual(['drop-suggestions-enabled'])
    expect(quietPlan.raw.temperature).toBe(0.2)
    expect(stampSettingsVersion(quiet, { ...quiet, overlayOpacity: 0.4 })).toMatchObject({
      [SETTINGS_VERSION_KEY]: 3,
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
    expect(dropping.applied).toEqual(['drop-suggestions-enabled'])
    expect(dropping.raw.temperature).toBe(0.2)
    expect(dropping.raw).not.toHaveProperty('suggestionsEnabled')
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
    expect(fromVersionOne.applied).toEqual(['drop-desk-tap-control', 'drop-suggestions-enabled'])
    expect(fromVersionOne.changesData).toBe(true)
    expect(fromVersionOne.raw.temperature).toBe(0.2)
    expect(fromVersionOne.raw.someFutureOrRetiredKey).toBe(1)
    expect(fromVersionOne.raw).not.toHaveProperty('suggestionsEnabled')
    expect(fromVersionOne.raw).not.toHaveProperty('tapControl')
    expect(versionOne.suggestionsEnabled).toBeNull()
    expect(planSettingsMigration({ [SETTINGS_VERSION_KEY]: '2', suggestionsEnabled: true }).status).toBe('invalid')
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
