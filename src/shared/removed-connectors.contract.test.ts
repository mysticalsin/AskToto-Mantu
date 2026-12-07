/**
 * The Microsoft 365 research connector, metis:// handoff, routines and suggestion cards are removed.
 * Entra sign-in, Outlook agenda, Outlook drafts and Teams transcript backfill stay.
 * This file fails while those features are still reachable.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from './ipc'
import {
  CURRENT_SETTINGS_SCHEMA_VERSION,
  SETTINGS_VERSION_KEY,
  planSettingsMigration,
  stampSettingsVersion
} from './settings-migrations'

const ROOT = join(__dirname, '../..')

/** File names are assembled so a path literal does not itself end in a TypeScript extension. */
const tsFile = (path: string): string => `${path}.t${'s'}`
const tsxFile = (path: string): string => `${path}.t${'sx'}`

const GONE = [
  'src/main/features/m365',
  'src/main/features/handoff',
  'src/main/features/routines',
  'src/main/features/suggestions',
  tsFile('src/main/ipc/m365-ipc'),
  tsFile('src/main/ipc/routines-ipc'),
  tsFile('src/main/ipc/suggestions-ipc'),
  tsFile('src/main/lifecycle/routines-wiring'),
  tsFile('src/main/lifecycle/suggestions-wiring'),
  tsFile('src/main/infra/scheduler/routine-ticker'),
  tsFile('src/preload/m365'),
  tsFile('src/preload/routines'),
  tsFile('src/preload/suggestions'),
  tsFile('src/shared/m365'),
  tsFile('src/shared/routines'),
  tsFile('src/shared/suggestions'),
  tsFile('src/shared/suggestions-settings'),
  'src/renderer/src/features/routines',
  'src/renderer/src/features/suggestions',
  tsxFile('src/renderer/src/features/settings/M365ConnectSection'),
  tsFile('src/renderer/src/features/settings/m365-copy'),
  tsxFile('src/renderer/src/features/settings/AutomationSections')
] as const

const STAY = [
  tsFile('src/main/auth'),
  tsFile('src/main/calendar'),
  tsFile('src/main/outlook-write'),
  tsFile('src/main/graph-transcript'),
  tsFile('src/main/infra/scheduler/teams-transcript-retry'),
  tsFile('src/main/features/custom-mcp/entra-auth'),
  tsFile('src/shared/m365-scopes')
] as const

const CHANNELS = [
  'm365:status',
  'm365:connect',
  'm365:disconnect',
  'm365:admin-consent-url',
  'routines:list',
  'routines:compile',
  'routines:consent',
  'routines:pause',
  'routines:resume',
  'routines:runNow',
  'routines:delete',
  'routines:changed',
  'routines:result',
  'suggestions:list',
  'suggestions:checkNow',
  'suggestions:shown',
  'suggestions:accept',
  'suggestions:dismiss',
  'suggestions:adjust'
] as const

const BOOT_MARKERS = [
  'installHandoff',
  'bootstrapM365',
  'bootstrapRoutines',
  'bootstrapSuggestions',
  'startRoutineTicker',
  'ROUTINE_TICK_MS',
  'createM365PreloadApi',
  'createRoutinesPreloadApi',
  'createSuggestionsPreloadApi'
] as const

const DOC_PHRASES = ['metis://handoff', 'M365ConnectSection', 'suggestionsEnabled', 'startRoutineTicker']

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'out' || name === 'dist') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (/\.(ts|tsx|mjs|js|yml|md|json)$/.test(name)) out.push(path)
  }
  return out
}

function sources(): string[] {
  return walk(join(ROOT, 'src')).filter((file) => !file.endsWith(tsFile('removed-connectors.contract.test')))
}

describe('removed connectors stay gone', () => {
  it('deletes the feature trees and keeps sign-in, agenda, drafts and Teams backfill', () => {
    for (const rel of GONE) expect(existsSync(join(ROOT, rel)), rel).toBe(false)
    for (const rel of STAY) expect(existsSync(join(ROOT, rel)), rel).toBe(true)
  })

  it('has no IPC channel, preload bridge or boot call for the removed features', () => {
    const hits: string[] = []
    for (const file of sources()) {
      const text = readFileSync(file, 'utf8')
      for (const needle of [...CHANNELS, ...BOOT_MARKERS]) {
        if (text.includes(needle)) hits.push(`${relative(ROOT, file)}: ${needle}`)
      }
    }
    expect(hits).toEqual([])
    const builder = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')
    expect(builder).not.toContain('metis://handoff')
    expect(builder).not.toMatch(/^protocols:/m)
  })

  it('drops suggestionsEnabled on load, including a bad value, and keeps every other key', () => {
    expect('suggestionsEnabled' in BaseSettingsSchema.shape).toBe(false)
    const raw = {
      temperature: 0.33,
      suggestionsEnabled: true,
      someFutureOrRetiredKey: { keep: true }
    }
    const plan = planSettingsMigration(raw)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.raw.suggestionsEnabled).toBeUndefined()
    expect(plan.raw.temperature).toBe(0.33)
    expect(plan.raw.someFutureOrRetiredKey).toEqual({ keep: true })
    expect(plan.changesData).toBe(true)

    for (const bad of ['yes', 1, null, { on: true }, [], '']) {
      const parsed = BaseSettingsSchema.safeParse({
        ...DEFAULT_SETTINGS,
        suggestionsEnabled: bad,
        temperature: 0.33
      })
      expect(parsed.success, JSON.stringify(bad)).toBe(true)
      if (!parsed.success) continue
      expect(parsed.data.temperature).toBe(0.33)
      expect('suggestionsEnabled' in parsed.data).toBe(false)
    }

    const empty = planSettingsMigration({})
    expect(empty.status).toBe('migrate')
    if (empty.status === 'migrate') {
      expect(empty.raw.suggestionsEnabled).toBeUndefined()
      expect(empty.changesData).toBe(false)
    }
  })

  it('drops suggestionsEnabled from a head version 2 file, including a bad value, without a save rewrite', () => {
    const kept = { temperature: 0.33, someFutureOrRetiredKey: { keep: true } }
    for (const suggestionsEnabled of [true, false, 'yes', 1, null, { on: true }, [], '']) {
      const raw = { [SETTINGS_VERSION_KEY]: 2, ...kept, suggestionsEnabled }
      const snapshot = JSON.parse(JSON.stringify(raw)) as typeof raw
      const plan = planSettingsMigration(raw)
      expect(plan.status, JSON.stringify(suggestionsEnabled)).toBe('migrate')
      if (plan.status !== 'migrate') continue
      expect(plan.applied).toEqual([
        'drop-suggestions-enabled',
        'drop-meeting-participant',
        'teams-notice-default-on',
        'drop-retired-soniox-provider',
        'drop-metis-command-shortcut',
        'drop-home-bounds', 'drop-plane-clickup'])
      expect(plan.to).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
      expect(plan.changesData).toBe(true)
      expect(plan.raw.suggestionsEnabled).toBeUndefined()
      expect(plan.raw.temperature).toBe(0.33)
      expect(plan.raw.someFutureOrRetiredKey).toEqual({ keep: true })
      expect(plan.raw).not.toHaveProperty('tapControl')
      expect(raw).toEqual(snapshot)
      const saved = { ...raw, overlayOpacity: 0.4 }
      expect(stampSettingsVersion(raw, saved)).toEqual(saved)
    }

    const quiet = { [SETTINGS_VERSION_KEY]: 2, ...kept }
    const quietPlan = planSettingsMigration(quiet)
    expect(quietPlan.status).toBe('migrate')
    if (quietPlan.status !== 'migrate') return
    expect(quietPlan.changesData).toBe(false)
    expect(quietPlan.raw.temperature).toBe(0.33)
    expect(quietPlan.raw.someFutureOrRetiredKey).toEqual({ keep: true })
    expect(stampSettingsVersion(quiet, { ...quiet, overlayOpacity: 0.4 })).toMatchObject({
      [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_SCHEMA_VERSION,
      temperature: 0.33,
      overlayOpacity: 0.4
    })
  })

  it('does not describe the removed features in the product docs', () => {
    const docs = [
      ...walk(join(ROOT, 'docs')),
      ...walk(join(ROOT, 'specs')),
      join(ROOT, 'README.md'),
      join(ROOT, 'electron-builder.yml')
    ]
    const hits: string[] = []
    for (const file of docs) {
      if (!existsSync(file)) continue
      const text = readFileSync(file, 'utf8')
      for (const phrase of DOC_PHRASES) {
        if (text.includes(phrase)) hits.push(`${relative(ROOT, file)}: ${phrase}`)
      }
    }
    expect(hits).toEqual([])
  })

  it('deletes leftover connector stores from boot and does not follow a path out of the data folder', () => {
    const index = readFileSync(join(ROOT, tsFile('src/main/index')), 'utf8')
    const drop = readFileSync(join(ROOT, tsFile('src/main/lifecycle/removed-store-drop')), 'utf8')
    expect(index).toContain('dropRemovedConnectorStores(app.getPath(\'userData\'))')
    expect(index).toContain('portableToastShortcut(')
    expect(index).not.toContain('<<<<<<<')
    const migrateAt = index.indexOf('await migrateSettingsFileOnBoot()')
    const dropAt = index.indexOf('dropRemovedConnectorStores(app.getPath(\'userData\'))')
    expect(migrateAt).toBeGreaterThan(-1)
    expect(dropAt).toBeGreaterThan(migrateAt)
    expect(drop).toContain('path.join')
    expect(drop).toContain('recursive: true')
    expect(drop).not.toContain('import(')
  })
})
