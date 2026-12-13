import { app, type IpcMain } from 'electron'
import type { Settings } from '@shared/ipc'
import { classifyExternalMeeting } from '@shared/mantu-domains'
import type { MonidMeetingPrepResult } from '@shared/monid-prep'
import { authStatus } from '../auth'
import { brainDir } from '../brain/brain-root'
import { deriveOwnDomains } from '../brain/own-domains'
import { calendarTodayForAlert } from '../calendar'
import { setExternalPreBriefEnricher } from '../calendar/external-prebrief'
import {
  createMonidClient,
  createMonidPrepService,
  syncPrepToSecondBrain,
  upsertMonidPrepIntoBrain
} from '../features/monid'
import { registerMonidPrepIpc } from '../ipc/monid-prep-ipc'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { clearMcpApiKey, getMcpApiKey, setMcpApiKey } from '../mcp/mcpSecrets'
import { resolveMemoryAccess } from '../memory-partition/memory-access'
import { hostAllowed } from '../net/egress-policy'
import { getEgressAllowlist } from '../store'

const PUBLIC_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'yahoo.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com'
])

export interface MonidPrepWiringDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth: () => boolean
  getSettings: () => Settings
}

function readMonidKey(): string {
  const stored = getMcpApiKey('monid').trim()
  if (stored) return stored
  const envKey = process.env.MONID_API_KEY?.trim() ?? ''
  return envKey
}

/**
 * Boots the Monid.ai 360 pre-meeting prep pipeline, registers its IPC channels, and attaches the opt-in
 * T-5m external pre-brief enricher. Returns a reset handle for auth/owner sign-out cleanup.
 */
export interface MonidPrepHandle {
  reset: () => void
  /** Optional 360 company intel lookup for Live Coach Dossiers (returns null immediately when Monid is off or unconfigured). */
  lookupCompanyForCoach: (company: string, signal?: AbortSignal) => Promise<MonidMeetingPrepResult | null>
}

export function bootstrapMonidPrep(deps: MonidPrepWiringDeps): MonidPrepHandle {
  const testBase =
    !app?.isPackaged &&
    Boolean(process.env.ASKTOTO_USERDATA) &&
    /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.METIS_MONID_TEST_BASE ?? '')
      ? process.env.METIS_MONID_TEST_BASE
      : undefined
  const client = createMonidClient({
    apiKey: readMonidKey,
    fetchFn: (url, init) => fetch(url, init),
    egressAllowed: (host) => hostAllowed(host, getEgressAllowlist()),
    ...(testBase ? { baseUrl: testBase } : {})
  })
  const prep = createMonidPrepService({ client })

  const ownDomains = (): string[] => deriveOwnDomains({ email: authStatus().email, domain: authStatus().domain })

  const clip = (s: string | undefined, max: number): string => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

  const isPrivateEvent = (ev: { isPrivate?: boolean; sensitivity?: unknown }): boolean => {
    if (ev.isPrivate === true) return true
    if (typeof ev.sensitivity === 'string') {
      const norm = ev.sensitivity.trim().toLowerCase()
      if (norm === 'private' || norm === 'confidential') return true
    }
    return false
  }

  const sync = async (result: MonidMeetingPrepResult) => {
    const s = deps.getSettings()
    const access = await resolveMemoryAccess().catch(() => ({ status: 'locked' as const }))
    const brainRoot = access.status === 'ok' ? brainDir(s) : null
    const synced = await syncPrepToSecondBrain(result, {
      foundationRoot: brainRoot && !s.encryptTranscripts ? brainRoot : null,
      vaultRoot: s.monidVaultSyncFolder?.trim() || null
    })
    const upserted = await upsertMonidPrepIntoBrain(s, result).catch(() => ({
      accountsUpserted: 0,
      peopleUpserted: 0
    }))
    if (!synced.ok && (upserted.accountsUpserted > 0 || upserted.peopleUpserted > 0)) {
      return { ...synced, ok: true, error: undefined }
    }
    return synced
  }

  registerMonidPrepIpc({
    ipcMain: deps.ipcMain,
    authorizeSender: deps.authorizeSender,
    requireAuth: deps.requireAuth,
    hasKey: () => readMonidKey().length > 0,
    saveKey: (key) => setMcpApiKey('monid', key),
    clearKey: () => clearMcpApiKey('monid'),
    getConfig: () => {
      const s = deps.getSettings()
      return {
        enabled: s.monidPrepEnabled === true,
        autoSecondBrain: s.monidAutoSecondBrain === true,
        vaultSyncFolder: s.monidVaultSyncFolder ?? ''
      }
    },
    ownDomains,
    client,
    prep,
    resolveMeetingAttendees: async (subject, startIso) => {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      const today = await calendarTodayForAlert(tz).catch(() => null)
      if (!today?.ok || !today.events) return null
      const matched = today.events.find(
        (ev) => clip(ev.subject, 240) === clip(subject, 240) && (!startIso || ev.start === startIso)
      )
      if (!matched) return null
      const sensitivity = (matched as { sensitivity?: unknown }).sensitivity
      const restricted =
        matched.isPrivate === true ||
        (typeof sensitivity === 'string' &&
          (sensitivity.trim().toLowerCase() === 'private' || sensitivity.trim().toLowerCase() === 'confidential'))
      if (restricted) return { attendees: [], restricted: true }
      const info = classifyExternalMeeting(matched.attendeeList, ownDomains())
      if (!info.isExternal) return { attendees: [] }
      const corpDomain = info.externalDomains.find((d) => !PUBLIC_DOMAINS.has(d.toLowerCase()))
      return {
        domain: corpDomain,
        attendees: info.externalAttendees.map((a) => ({
          name: a.name,
          email: a.email,
          domain: a.domain
        }))
      }
    },
    syncSecondBrain: sync
  })

  setExternalPreBriefEnricher(async (ev, externalInfo, company, signal) => {
    const s = deps.getSettings()
    if (!s.monidPrepEnabled || readMonidKey().length === 0) return null
    if (isPrivateEvent(ev as { isPrivate?: boolean; sensitivity?: unknown })) return null
    const corpDomain = externalInfo.externalDomains.find((d) => !PUBLIC_DOMAINS.has(d.toLowerCase()))
    const safeCompany =
      corpDomain || (company && company !== 'External contact' && !PUBLIC_DOMAINS.has(`${company.toLowerCase()}.com`))
        ? clip(company, 120)
        : ''
    const result = await prep.enrichMeeting(
      {
        subject: clip(ev.subject, 240) || 'Upcoming meeting',
        startIso: clip(ev.start, 64),
        company: safeCompany || undefined,
        domain: clip(corpDomain, 120) || undefined,
        attendees: externalInfo.externalAttendees.map((a) => ({
          name: clip(a.name, 120) || 'External attendee',
          email: clip(a.email, 200) || undefined,
          domain: clip(a.domain, 120) || undefined
        })),
        includePosts: false
      },
      signal
    )
    if (!signal.aborted && deps.requireAuth() && result.ok && s.monidAutoSecondBrain === true) {
      void sync(result).catch(() => undefined)
    }
    return result
  })

  const lookupCompanyForCoach = async (
    company: string,
    signal?: AbortSignal
  ): Promise<MonidMeetingPrepResult | null> => {
    const s = deps.getSettings()
    const clean = clip(company, 120)
    if (!clean || !s.monidPrepEnabled || readMonidKey().length === 0) return null
    try {
      const res = await prep.enrichMeeting(
        {
          subject: `${clean} briefing`,
          company: clean,
          attendees: [],
          includePosts: true
        },
        signal
      )
      return res.ok || res.company ? res : null
    } catch {
      return null
    }
  }

  return { reset: () => prep.reset(), lookupCompanyForCoach }
}
