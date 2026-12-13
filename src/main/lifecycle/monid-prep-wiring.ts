import { app, type IpcMain } from 'electron'
import type { Settings } from '@shared/ipc'
import { classifyExternalMeeting } from '@shared/mantu-domains'
import type { MonidMeetingPrepResult } from '@shared/monid-prep'
import { authStatus } from '../auth'
import { deriveOwnDomains } from '../brain/own-domains'
import { foundationRoot } from '../brain/foundation/paths'
import { calendarTodayForAlert } from '../calendar'
import { setExternalPreBriefEnricher } from '../calendar/external-prebrief'
import { createMonidClient, createMonidPrepService, syncPrepToSecondBrain } from '../features/monid'
import { registerMonidPrepIpc } from '../ipc/monid-prep-ipc'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { clearMcpApiKey, getMcpApiKey, setMcpApiKey } from '../mcp/mcpSecrets'
import { hostAllowed } from '../net/egress-policy'
import { getEgressAllowlist } from '../store'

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
export function bootstrapMonidPrep(deps: MonidPrepWiringDeps): { reset: () => void } {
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

  const sync = (result: MonidMeetingPrepResult) => {
    const s = deps.getSettings()
    return syncPrepToSecondBrain(result, {
      foundationRoot: foundationRoot(s),
      vaultRoot: s.monidVaultSyncFolder?.trim() || null
    })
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
      const matched = today.events.find((ev) => ev.subject === subject && (!startIso || ev.start === startIso))
      if (!matched) return null
      const sensitivity = (matched as { sensitivity?: unknown }).sensitivity
      const restricted =
        matched.isPrivate === true ||
        (typeof sensitivity === 'string' &&
          (sensitivity.trim().toLowerCase() === 'private' || sensitivity.trim().toLowerCase() === 'confidential'))
      if (restricted) return { attendees: [], restricted: true }
      const info = classifyExternalMeeting(matched.attendeeList, ownDomains())
      if (!info.isExternal) return { attendees: [] }
      return {
        domain: info.externalDomains[0],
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
    const result = await prep.enrichMeeting(
      {
        subject: clip(ev.subject, 240) || 'Upcoming meeting',
        startIso: clip(ev.start, 64),
        company: clip(company, 120),
        domain: clip(externalInfo.externalDomains[0], 120) || undefined,
        attendees: externalInfo.externalAttendees.map((a) => ({
          name: clip(a.name, 120) || 'External attendee',
          email: clip(a.email, 200) || undefined,
          domain: clip(a.domain, 120) || undefined
        })),
        includePosts: false
      },
      signal
    )
    if (!signal.aborted && result.ok && s.monidAutoSecondBrain === true) {
      void sync(result).catch(() => undefined)
    }
    return result
  })

  return { reset: () => prep.reset() }
}
