import type { IpcMain } from 'electron'
import type { Settings } from '@shared/ipc'
import { classifyExternalMeeting } from '@shared/mantu-domains'
import type { MonidMeetingPrepResult } from '@shared/monid-prep'
import { authStatus } from '../auth'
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
  const client = createMonidClient({
    apiKey: readMonidKey,
    fetchFn: (url, init) => fetch(url, init),
    egressAllowed: (host) => hostAllowed(host, getEgressAllowlist())
  })
  const prep = createMonidPrepService({ client })

  const ownDomains = (): string[] => {
    const st = authStatus()
    const out: string[] = []
    const emailDom = st.email?.split('@')[1]?.trim().toLowerCase()
    if (emailDom) out.push(emailDom)
    const dom = st.domain?.trim().toLowerCase()
    if (dom && !out.includes(dom)) out.push(dom)
    return out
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
        autoSecondBrain: s.monidAutoSecondBrain !== false,
        vaultSyncFolder: s.monidVaultSyncFolder ?? ''
      }
    },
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

  setExternalPreBriefEnricher(async (ev, externalInfo, company) => {
    const s = deps.getSettings()
    if (!s.monidPrepEnabled || readMonidKey().length === 0) return null
    const result = await prep.enrichMeeting({
      subject: ev.subject || 'Upcoming meeting',
      startIso: ev.start,
      company,
      domain: externalInfo.externalDomains[0],
      attendees: externalInfo.externalAttendees.map((a) => ({
        name: a.name,
        email: a.email,
        domain: a.domain
      })),
      includePosts: false
    })
    if (result.ok && s.monidAutoSecondBrain !== false) {
      void sync(result).catch(() => undefined)
    }
    return result
  })

  return { reset: () => prep.reset() }
}
