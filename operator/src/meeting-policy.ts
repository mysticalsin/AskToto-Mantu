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
  return parseMeetingBotSettings(await store.getSetting(MEETING_BOT_SETTING_KEY))
}

export async function writeMeetingBotSettings(
  store: Pick<OperatorStore, 'getSetting' | 'putSetting'>,
  patch: Partial<MeetingBotSettings>,
  actor: string,
  now: number
): Promise<{ before: MeetingBotSettings; after: MeetingBotSettings }> {
  const before = await readMeetingBotSettings(store)
  const after = parseMeetingBotSettings(JSON.stringify({ ...before, ...patch }))
  await store.putSetting(MEETING_BOT_SETTING_KEY, JSON.stringify(after), actor, now)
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
export function resolveSeatOrg(settings: Pick<MeetingBotSettings, 'orgId'>, _seat?: { device_id: string } | null): string {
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
