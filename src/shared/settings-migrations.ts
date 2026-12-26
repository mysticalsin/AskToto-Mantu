/**
 * Versioned migrations for the persisted settings file (pure; the main-process runner does the I/O).
 *
 * The version lives in the file under `settingsSchemaVersion`, beside the settings and NOT in
 * `BaseSettingsSchema`: an older build parses the file with the unchanged schema, which strips the key, so the
 * file stays readable by the build it came from (rollback). A file with no version is version 0.
 *
 * Invariants of the plan:
 *   - a migration may not lose a key. Output must hold every input key unless the migration lists it in
 *     `removes`; a violation fails the plan and the original file is left alone;
 *   - unknown keys (legacy, retired or written by a newer build) pass through untouched;
 *   - a file newer than this build, or with a malformed version, is refused, never rewritten;
 *   - the input is never mutated.
 *
 * Adding a migration: append `{ id, from, to: from + 1, up }` and raise CURRENT_SETTINGS_SCHEMA_VERSION. Keep
 * it additive (new keys with defaults); renames must keep the old key readable so rollback still works.
 * A retired key is the exception: list it in `removes` and delete only that key.
 * The load-time repairs in main/store.ts getSettings (retired providers and models, the overlay layout, the
 * BidStack connection) stay transient on purpose and are not versioned migrations.
 */
import { withoutRetiredPlaneClickup } from './brain-connectors'
import { withoutRetiredCommandShortcut } from './retired-command-shortcut'
import { isRegisteredSettingKey } from './settings-registry'

export const SETTINGS_VERSION_KEY = 'settingsSchemaVersion'
export const CURRENT_SETTINGS_SCHEMA_VERSION = 9

export interface SettingsMigration {
  readonly id: string
  readonly from: number
  readonly to: number
  /** Return a new object; never mutate `raw`. */
  readonly up: (raw: Readonly<Record<string, unknown>>) => Record<string, unknown>
  /** Keys this migration deliberately drops. Anything else it drops fails the plan. */
  readonly removes?: readonly string[]
}

function withoutStoredKey(raw: Readonly<Record<string, unknown>>, key: string): Record<string, unknown> {
  if (!Object.hasOwn(raw, key)) return { ...raw }
  const next = { ...raw }
  delete next[key]
  return next
}

const MEETING_PARTICIPANT_SETTING_KEYS = ['meetingParticipantOptIn', 'meetingParticipantDelivery'] as const

function withoutMeetingParticipant(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  if (!MEETING_PARTICIPANT_SETTING_KEYS.some((key) => Object.hasOwn(raw, key))) return { ...raw }
  const next = { ...raw }
  for (const key of MEETING_PARTICIPANT_SETTING_KEYS) delete next[key]
  return next
}

/**
 * A stored false with no Settings-toggle marker is the old written default, not a choice.
 * Drop that key. The schema default (on) then applies, and a managed value still wins on read.
 * An explicit true, an explicit false, or any other value stays put.
 */
function teamsNoticeDefaultOn(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const chosen = raw.teamsChatNoticeSetByUser === true
  if (raw.teamsChatNotice !== false || chosen) return { ...raw }
  const next = { ...raw }
  delete next.teamsChatNotice
  return next
}

/** Exact stored id this build no longer starts. Any other value, including a near miss, is left untouched. */
function dropRetiredSonioxProvider(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  if (raw.cloudSttProvider !== 'soniox') return { ...raw }
  return { ...raw, cloudSttProvider: 'unconfigured' }
}

export const SETTINGS_MIGRATIONS: readonly SettingsMigration[] = [
  // Version 0 is any file written before versioning existed. Reading it needed no change, so this step only
  // stamps the version, and the stamp is written by the next ordinary save, never by a boot rewrite.
  { id: 'stamp-schema-version', from: 0, to: 1, up: (raw) => ({ ...raw }) },
  // Desk Tap Control is gone. Drop only its stored key. A file that never had it is unchanged, so boot
  // does not rewrite it. The next ordinary save stamps the version.
  {
    id: 'drop-desk-tap-control',
    from: 1,
    to: 2,
    up: (raw) => withoutStoredKey(raw, 'tapControl'),
    removes: ['tapControl']
  },
  // Suggestion cards are gone. Drop only that stored key. A file that never had it is unchanged, so boot
  // does not rewrite it. The next ordinary save stamps the version.
  {
    id: 'drop-suggestions-enabled',
    from: 2,
    to: 3,
    up: (raw) => withoutStoredKey(raw, 'suggestionsEnabled'),
    removes: ['suggestionsEnabled']
  },
  // The meeting participant opt-in and delivery choice are gone. Drop only those stored keys. A file that
  // never had them is unchanged, so boot does not rewrite it. The next ordinary save stamps the version.
  {
    id: 'drop-meeting-participant',
    from: 3,
    to: 4,
    up: withoutMeetingParticipant,
    removes: MEETING_PARTICIPANT_SETTING_KEYS
  },
  // Drop an unchosen stored false. The schema default then turns the notice on, and a managed
  // value still wins on read. Only the Settings toggle writes the choice marker. The key stays in
  // the schema: `removes` allows this drop and does not retire the setting.
  {
    id: 'teams-notice-default-on',
    from: 4,
    to: 5,
    up: teamsNoticeDefaultOn,
    removes: ['teamsChatNotice']
  },
  // Exact cloudSttProvider `soniox` becomes unconfigured. The key stays so rollback can still read the file.
  // Versions 4 and 5 are the participant drop and the Teams notice default. This step is 5 to 6.
  { id: 'drop-retired-soniox-provider', from: 5, to: 6, up: dropRetiredSonioxProvider },
  // The command text hotkey is gone. Drop only shortcuts.metis-command. A file that never stored it is
  // unchanged, so boot does not rewrite it. The next ordinary save stamps the version.
  {
    id: 'drop-metis-command-shortcut',
    from: 6,
    to: 7,
    up: (raw) => withoutRetiredCommandShortcut(raw)
  },
  // The Home window is gone. Drop only its remembered bounds. A file that never had them is unchanged,
  // so boot does not rewrite it. The next ordinary save stamps the version.
  {
    id: 'drop-home-bounds',
    from: 7,
    to: 8,
    up: (raw) => withoutStoredKey(raw, 'homeBoundsByDisplay'),
    removes: ['homeBoundsByDisplay']
  },
  // Plane and ClickUp are no longer live connectors. Drop their client ids and their saved rows.
  // A Polo row and every other setting stay. Secret files are removed separately at launch.
  {
    id: 'drop-plane-clickup',
    from: 8,
    to: 9,
    up: withoutRetiredPlaneClickup,
    removes: ['clickupClientId', 'planeClientId']
  }
]

export type SettingsMigrationPlan =
  | { status: 'current' }
  | { status: 'future'; version: number }
  | { status: 'invalid'; reason: 'BAD_VERSION' }
  | { status: 'failed'; reason: 'KEY_LOST' | 'MIGRATION_THREW' | 'CHAIN_GAP'; keys?: string[]; migration?: string }
  | {
      status: 'migrate'
      from: number
      to: number
      raw: Record<string, unknown>
      applied: string[]
      /** Keys the current schema does not know. They are kept as they are. */
      unknownKeys: string[]
      /** False when the steps changed nothing but the version stamp. Such a file is not rewritten at boot. */
      changesData: boolean
    }

/** The file's version: 0 when absent, null when present but not a non-negative integer. */
export function settingsFileVersion(raw: Readonly<Record<string, unknown>>): number | null {
  if (!Object.hasOwn(raw, SETTINGS_VERSION_KEY)) return 0
  const version = raw[SETTINGS_VERSION_KEY]
  return typeof version === 'number' && Number.isInteger(version) && version >= 0 ? version : null
}

function withoutVersion(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const { [SETTINGS_VERSION_KEY]: _version, ...rest } = raw
  return rest
}

export function planSettingsMigration(
  raw: Readonly<Record<string, unknown>>,
  options: { migrations?: readonly SettingsMigration[]; current?: number } = {}
): SettingsMigrationPlan {
  const migrations = options.migrations ?? SETTINGS_MIGRATIONS
  const current = options.current ?? CURRENT_SETTINGS_SCHEMA_VERSION
  const from = settingsFileVersion(raw)
  if (from === null) return { status: 'invalid', reason: 'BAD_VERSION' }
  if (from > current) return { status: 'future', version: from }
  if (from === current) return { status: 'current' }

  let working: Record<string, unknown> = { ...raw }
  let version = from
  const applied: string[] = []
  while (version < current) {
    const step = migrations.find((m) => m.from === version)
    if (!step || step.to !== version + 1) return { status: 'failed', reason: 'CHAIN_GAP', migration: `v${version}` }
    let next: Record<string, unknown>
    try {
      next = step.up(working)
    } catch {
      return { status: 'failed', reason: 'MIGRATION_THREW', migration: step.id }
    }
    const removed = new Set(step.removes ?? [])
    const lost = Object.keys(working).filter((key) => !removed.has(key) && !Object.hasOwn(next, key))
    if (lost.length) return { status: 'failed', reason: 'KEY_LOST', keys: lost, migration: step.id }
    working = next
    version = step.to
    applied.push(step.id)
  }
  const changesData = JSON.stringify(withoutVersion(working)) !== JSON.stringify(withoutVersion(raw))
  working[SETTINGS_VERSION_KEY] = current
  const unknownKeys = Object.keys(working).filter((key) => key !== SETTINGS_VERSION_KEY && !isRegisteredSettingKey(key))
  return { status: 'migrate', from, to: current, raw: working, applied, unknownKeys, changesData }
}

/**
 * For an ordinary save: stamp the version when the pending steps are stamp-only, so the file gets its version
 * without a boot-time rewrite. If a step would change data, the stamp is withheld and the boot migration (which
 * backs the file up first) owns that upgrade.
 */
export function stampSettingsVersion(
  prev: Readonly<Record<string, unknown>>,
  next: Record<string, unknown>
): Record<string, unknown> {
  const plan = planSettingsMigration(prev)
  return plan.status === 'migrate' && !plan.changesData ? { ...next, [SETTINGS_VERSION_KEY]: plan.to } : next
}

const runningLocalPrograms = new Set<string>()

/** main/features/brain-connections/local-program.ts reports each live child here, by row id. */
export function setLocalProgramRunning(id: string, running: boolean): void {
  if (running) runningLocalPrograms.add(id)
  else runningLocalPrograms.delete(id)
}

/**
 * A local program row reads as connected only while its own child is alive. Nothing spawns on boot, so
 * after a relaunch the registry is empty and every saved row with a command reads as disconnected with
 * no tools until its own Connect starts it again. IN PLACE and transient, like the migration below, and
 * called from it so the one read path in main/store.ts runs both. A row connected in this process stays
 * connected on every read, because its id is in the registry.
 */
export function idleLocalPrograms(
  raw: Record<string, unknown>,
  running: ReadonlySet<string> = runningLocalPrograms
): void {
  const rows = raw.mcpConnections
  if (!Array.isArray(rows)) return
  raw.mcpConnections = rows.map((row: unknown) => {
    const { id, commandArgv } = (row ?? {}) as { id?: unknown; commandArgv?: unknown }
    const local = Array.isArray(commandArgv) && commandArgv.length > 0
    const alive = typeof id === 'string' && running.has(id)
    return local && !alive ? { ...(row as object), connected: false, tools: [] } : row
  })
}

/**
 * Synthesize a `mcpConnections: [{ id: 'bidstack', ... }]` entry from the pre-generalization
 * bidstackEndpointUrl/bidstackConnected/bidstackTools fields, IN PLACE on `raw`. A no-op whenever the
 * `mcpConnections` KEY IS PRESENT AT ALL in raw, including an explicit empty array (checking `.length > 0`
 * would treat a deliberate disconnect's `[]` as "never migrated" and keep resurrecting the cleared connection).
 * Transient: getSettings recomputes it on every read and never rewrites settings.json for it. Moved here from
 * main/store.ts with no change in behaviour.
 */
export function migrateLegacyBidstackConnection(raw: Record<string, unknown>): void {
  idleLocalPrograms(raw)
  if ('mcpConnections' in raw) return
  const legacyUrl = raw.bidstackEndpointUrl
  if (typeof legacyUrl !== 'string' || !legacyUrl.trim()) return
  raw.mcpConnections = [
    {
      id: 'bidstack',
      kind: 'bidstack',
      label: 'Polo Pre-Sales',
      endpointUrl: legacyUrl,
      connected: Boolean(raw.bidstackConnected),
      tools: Array.isArray(raw.bidstackTools) ? raw.bidstackTools : [],
      extraHeaders: {}
    }
  ]
}
