/**
 * CAP-41 org policy and switches (design section 8). Stored as one JSON value under `operator_settings.meetingBot`
 * through the existing store, so no new table is needed. Defaults are closed: the org switch is OFF until an owner
 * turns it on. The kill switch is the stored flag OR the `MEETING_BOT_DISABLED` environment binding.
 */
import type { D1DatabaseLike } from './d1'
import { DEFAULT_RETENTION_DAYS, type OrgPolicy, type Region } from './meeting-claims-core'
import { botMinutesUsedThisMonth } from './meeting-claims-seat'
import type { OperatorStore } from './store'

export const MEETING_BOT_SETTING_KEY = 'meetingBot'
/**
 * The kill switch has its own setting key (CAP41-H1 O1). Settings writes are read-modify-write over one JSON value, so a
 * concurrent settings save could write back an old `killSwitch: false` and undo the emergency stop. Kept apart, a
 * settings save never touches it. A legacy value inside the JSON is honoured until the separate key exists.
 */
export const MEETING_BOT_KILL_KEY = 'meetingBotKillSwitch'

export interface MeetingBotSettings {
  enabled: boolean
  killSwitch: boolean
  orgId: string
  region: Region
  maxConcurrentBots: number | null
  monthlyBotMinutes: number | null
  retentionDays: number
}

export const DEFAULT_MEETING_BOT_SETTINGS: MeetingBotSettings = {
  enabled: false,
  killSwitch: false,
  orgId: 'org-default',
  region: 'eu',
  maxConcurrentBots: null,
  monthlyBotMinutes: null,
  retentionDays: DEFAULT_RETENTION_DAYS
}

function posInt(v: unknown, max: number): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : null
}

/** Defensive parse: a hand-edited or partial row falls back to the closed defaults per field. */
export function parseMeetingBotSettings(raw: string | null): MeetingBotSettings {
  const d = DEFAULT_MEETING_BOT_SETTINGS
  if (!raw) return { ...d }
  let o: Record<string, unknown>
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return { ...d }
    o = parsed as Record<string, unknown>
  } catch {
    return { ...d }
  }
  const retention = posInt(o.retentionDays, 365)
  return {
    enabled: o.enabled === true,
    killSwitch: o.killSwitch === true,
    orgId: typeof o.orgId === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(o.orgId) ? o.orgId : d.orgId,
    region: o.region === 'us' ? 'us' : 'eu',
    maxConcurrentBots: posInt(o.maxConcurrentBots, 1000),
    monthlyBotMinutes: posInt(o.monthlyBotMinutes, 10_000_000),
    retentionDays: retention && retention > 0 ? retention : d.retentionDays
  }
}

export async function readMeetingBotSettings(store: Pick<OperatorStore, 'getSetting'>): Promise<MeetingBotSettings> {
  const settings = parseMeetingBotSettings(await store.getSetting(MEETING_BOT_SETTING_KEY))
  const kill = await store.getSetting(MEETING_BOT_KILL_KEY)
  return kill === null || kill === undefined ? settings : { ...settings, killSwitch: kill === '1' }
}

export async function writeMeetingBotSettings(
  store: Pick<OperatorStore, 'getSetting' | 'putSetting'>,
  patch: Partial<MeetingBotSettings>,
  actor: string,
  now: number
): Promise<{ before: MeetingBotSettings; after: MeetingBotSettings }> {
  const before = await readMeetingBotSettings(store)
  const after = parseMeetingBotSettings(JSON.stringify({ ...before, ...patch }))
  // The switch is written on its own key and never inside the JSON a concurrent settings save rewrites.
  if (patch.killSwitch !== undefined || (await store.getSetting(MEETING_BOT_KILL_KEY)) == null) {
    await store.putSetting(MEETING_BOT_KILL_KEY, after.killSwitch ? '1' : '0', actor, now)
  }
  const { killSwitch: _kill, ...rest } = after
  await store.putSetting(MEETING_BOT_SETTING_KEY, JSON.stringify(rest), actor, now)
  return { before, after }
}

export interface ResolvedMeetingPolicy {
  settings: MeetingBotSettings
  policy: OrgPolicy
  killSwitch: boolean
}

export function envKillSwitch(env: { MEETING_BOT_DISABLED?: string }): boolean {
  const v = (env.MEETING_BOT_DISABLED ?? '').trim().toLowerCase()
  return v === '1' || v === 'true' || v === 'yes' || v === 'on'
}

/**
 * The ONE place that decides which organisation a seat belongs to. ASSUMED: the Operator serves a single
 * organisation today, so every seat belongs to `operator_settings.meetingBot.orgId`. A later multi-org Operator maps
 * the seat (group, tenant, licence) to its organisation here and nowhere else; every session, claim and delivery is
 * already keyed by the organisation this function returns.
 */
export function resolveSeatOrg(
  settings: Pick<MeetingBotSettings, 'orgId'>,
  _seat?: { device_id: string } | null
): string {
  return settings.orgId
}

/**
 * Resolves the policy the protocol functions need for ONE organisation (default: the seat's, which is the deployment
 * organisation today). Bot minutes are only measured when a monthly cap is set, and only for that organisation.
 * An organisation this deployment has no settings for is closed (switch off), so it can never start a bot; the global
 * environment kill switch still applies to everyone.
 */
export async function resolveMeetingPolicy(
  store: Pick<OperatorStore, 'getSetting'>,
  env: { MEETING_BOT_DISABLED?: string },
  db: D1DatabaseLike | null,
  now: number,
  orgId?: string
): Promise<ResolvedMeetingPolicy> {
  const configured = await readMeetingBotSettings(store)
  const known = orgId === undefined || orgId === resolveSeatOrg(configured)
  if (!known) {
    return {
      settings: { ...DEFAULT_MEETING_BOT_SETTINGS, orgId },
      killSwitch: envKillSwitch(env),
      policy: { orgId, region: configured.region, meetingBotEnabled: false }
    }
  }
  const settings = configured
  const used = settings.monthlyBotMinutes != null && db ? await botMinutesUsedThisMonth(db, now, settings.orgId) : 0
  return {
    settings,
    killSwitch: settings.killSwitch || envKillSwitch(env),
    policy: {
      orgId: resolveSeatOrg(settings),
      region: settings.region,
      meetingBotEnabled: settings.enabled,
      maxConcurrentBots: settings.maxConcurrentBots,
      monthlyBotMinutes: settings.monthlyBotMinutes,
      botMinutesUsed: used,
      retentionDays: settings.retentionDays
    }
  }
}

/** True while sessions are in flight (scheduled or active) or e-mail packages still wait: the org id must not change then (O2). */
export async function sessionsInFlight(db: D1DatabaseLike): Promise<boolean> {
  try {
    const live = await db
      .prepare(`SELECT COUNT(*) AS n FROM meeting_sessions WHERE state IN ('scheduled','active')`)
      .first<{ n: number }>()
    if ((live?.n ?? 0) > 0) return true
    const queued = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM meeting_deliveries WHERE status IN ('pending','failed') AND package_sealed IS NOT NULL`
      )
      .first<{ n: number }>()
    return (queued?.n ?? 0) > 0
  } catch (error) {
    // Not migrated: no table, so nothing can be in flight.
    if (/no such table/i.test(error instanceof Error ? error.message : String(error))) return false
    throw error
  }
}
