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

/** Resolves the policy the protocol functions need. Bot minutes are only measured when a monthly cap is set. */
export async function resolveMeetingPolicy(
  store: Pick<OperatorStore, 'getSetting'>,
  env: { MEETING_BOT_DISABLED?: string },
  db: D1DatabaseLike | null,
  now: number
): Promise<ResolvedMeetingPolicy> {
  const settings = await readMeetingBotSettings(store)
  const used = settings.monthlyBotMinutes != null && db ? await botMinutesUsedThisMonth(db, now) : 0
  return {
    settings,
    killSwitch: settings.killSwitch || envKillSwitch(env),
    policy: {
      orgId: settings.orgId,
      region: settings.region,
      meetingBotEnabled: settings.enabled,
      maxConcurrentBots: settings.maxConcurrentBots,
      monthlyBotMinutes: settings.monthlyBotMinutes,
      botMinutesUsed: used,
      retentionDays: settings.retentionDays
    }
  }
}
