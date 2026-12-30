import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { isInternalMantuDomain } from '@shared/mantu-domains'
import {
  MONID_PREP_IPC,
  MonidAttendeeQuerySchema,
  MonidMeetingPrepRequestSchema,
  MonidSaveKeyPayloadSchema,
  MonidSecondBrainSyncRequestSchema,
  type MonidAttendeeQuery,
  type MonidMeetingPrepResult,
  type MonidSecondBrainSyncResult,
  type MonidStatus
} from '@shared/monid-prep'
import type { MonidClient, MonidPrepService } from '../features/monid'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

export interface MonidPrepIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth: () => boolean
  hasKey: () => boolean
  saveKey: (apiKey: string) => void
  clearKey: () => boolean
  getConfig: () => { enabled: boolean; autoSecondBrain: boolean; vaultSyncFolder: string }
  ownDomains?: () => readonly string[]
  client: Pick<MonidClient, 'checkWallet'>
  prep: Pick<MonidPrepService, 'enrichPerson' | 'enrichCompany' | 'enrichMeeting' | 'reset'>
  resolveMeetingAttendees?: (
    subject: string,
    startIso?: string
  ) => Promise<{
    company?: string
    domain?: string
    attendees: MonidAttendeeQuery[]
    restricted?: boolean
  } | null>
  syncSecondBrain: (prep: MonidMeetingPrepResult) => Promise<MonidSecondBrainSyncResult>
}

/**
 * Main-process IPC seam for Monid.ai 360 meeting prep and Second Brain sync.
 * Every channel enforces owner sender authorization, active auth session, and strict Zod validation.
 */
export function registerMonidPrepIpc(deps: MonidPrepIpcDeps): void {
  const owner = (event: IpcMainInvokeEvent, surface: string): void => {
    deps.authorizeSender(event as unknown as SenderEventLike, {
      surface,
      requireOwner: true,
      allowedFrames: 'main-window-top'
    })
  }

  const isInternalDomain = (raw?: string | null): boolean => {
    const d = (raw ?? '').trim().toLowerCase()
    if (!d) return false
    const domain = d.includes('@') ? d.slice(d.lastIndexOf('@') + 1) : d
    if (!domain) return false
    return isInternalMantuDomain(domain, deps.ownDomains?.())
  }

  deps.ipcMain.handle(MONID_PREP_IPC.status, async (event: IpcMainInvokeEvent): Promise<MonidStatus> => {
    owner(event, 'monid-prep.status')
    const cfg = deps.getConfig()
    if (!deps.requireAuth()) {
      return {
        configured: false,
        enabled: cfg.enabled,
        autoSecondBrain: cfg.autoSecondBrain,
        vaultSyncFolder: cfg.vaultSyncFolder,
        workspaceName: null,
        balanceUsd: null,
        heldUsd: null,
        error: 'Sign in first.'
      }
    }
    const configured = deps.hasKey()
    if (!configured) {
      return {
        configured: false,
        enabled: cfg.enabled,
        autoSecondBrain: cfg.autoSecondBrain,
        vaultSyncFolder: cfg.vaultSyncFolder,
        workspaceName: null,
        balanceUsd: null,
        heldUsd: null
      }
    }
    const wallet = await deps.client.checkWallet()
    return {
      configured: true,
      enabled: cfg.enabled,
      autoSecondBrain: cfg.autoSecondBrain,
      vaultSyncFolder: cfg.vaultSyncFolder,
      workspaceName: wallet.workspaceName,
      balanceUsd: wallet.balanceUsd,
      heldUsd: wallet.heldUsd,
      ...(wallet.error ? { error: wallet.error } : {})
    }
  })

  deps.ipcMain.handle(MONID_PREP_IPC.saveKey, async (event: IpcMainInvokeEvent, raw: unknown): Promise<MonidStatus> => {
    owner(event, 'monid-prep.save-key')
    const cfg = deps.getConfig()
    if (!deps.requireAuth()) {
      return {
        configured: false,
        enabled: cfg.enabled,
        autoSecondBrain: cfg.autoSecondBrain,
        vaultSyncFolder: cfg.vaultSyncFolder,
        workspaceName: null,
        balanceUsd: null,
        heldUsd: null,
        error: 'Sign in first.',
        notSaved: true
      }
    }
    const parsed = MonidSaveKeyPayloadSchema.safeParse(raw)
    if (!parsed.success) {
      return {
        configured: deps.hasKey(),
        enabled: cfg.enabled,
        autoSecondBrain: cfg.autoSecondBrain,
        vaultSyncFolder: cfg.vaultSyncFolder,
        workspaceName: null,
        balanceUsd: null,
        heldUsd: null,
        error: 'Enter a valid Monid API key.',
        notSaved: true
      }
    }
    const wallet = await deps.client.checkWallet(undefined, parsed.data.apiKey)
    if (!wallet.ok && wallet.error?.includes('rejected')) {
      return {
        configured: deps.hasKey(),
        enabled: cfg.enabled,
        autoSecondBrain: cfg.autoSecondBrain,
        vaultSyncFolder: cfg.vaultSyncFolder,
        workspaceName: null,
        balanceUsd: null,
        heldUsd: null,
        error: wallet.error,
        notSaved: true
      }
    }
    try {
      deps.saveKey(parsed.data.apiKey)
    } catch {
      return {
        configured: deps.hasKey(),
        enabled: cfg.enabled,
        autoSecondBrain: cfg.autoSecondBrain,
        vaultSyncFolder: cfg.vaultSyncFolder,
        workspaceName: null,
        balanceUsd: null,
        heldUsd: null,
        error: 'Could not store Monid API key securely.',
        notSaved: true
      }
    }
    deps.prep.reset()
    return {
      configured: true,
      enabled: cfg.enabled,
      autoSecondBrain: cfg.autoSecondBrain,
      vaultSyncFolder: cfg.vaultSyncFolder,
      workspaceName: wallet.workspaceName,
      balanceUsd: wallet.balanceUsd,
      heldUsd: wallet.heldUsd,
      ...(wallet.error ? { error: wallet.error } : {})
    }
  })

  deps.ipcMain.handle(MONID_PREP_IPC.clearKey, async (event: IpcMainInvokeEvent): Promise<{ ok: boolean }> => {
    owner(event, 'monid-prep.clear-key')
    if (!deps.requireAuth()) return { ok: false }
    const ok = deps.clearKey()
    deps.prep.reset()
    return { ok }
  })

  deps.ipcMain.handle(
    MONID_PREP_IPC.enrichPerson,
    async (event: IpcMainInvokeEvent, raw: unknown): Promise<MonidMeetingPrepResult> => {
      owner(event, 'monid-prep.enrich-person')
      const nowIso = new Date().toISOString()
      if (!deps.requireAuth() || !deps.hasKey()) {
        return {
          ok: false,
          subject: 'Contact lookup',
          generatedAtIso: nowIso,
          company: null,
          people: [],
          estimatedCostUsd: 0,
          error: 'Configure your Monid API key in Settings → Live assistance first.'
        }
      }
      const parsed = MonidAttendeeQuerySchema.safeParse(raw)
      if (!parsed.success) {
        return {
          ok: false,
          subject: 'Contact lookup',
          generatedAtIso: nowIso,
          company: null,
          people: [],
          estimatedCostUsd: 0,
          error: 'Enter at least a person name to look up.'
        }
      }
      if (isInternalDomain(parsed.data.email) || isInternalDomain(parsed.data.domain)) {
        return {
          ok: false,
          subject: 'Contact lookup',
          generatedAtIso: nowIso,
          company: null,
          people: [],
          estimatedCostUsd: 0,
          error: 'Internal Mantu and organization contacts are excluded from external enrichment.'
        }
      }
      const result = await deps.prep.enrichMeeting({
        subject: `Contact prep: ${parsed.data.name}`,
        company: parsed.data.company,
        domain: parsed.data.domain,
        attendees: [parsed.data],
        includePosts: false
      })
      if (result.ok && deps.getConfig().autoSecondBrain) {
        void deps.syncSecondBrain(result).catch(() => undefined)
      }
      return result
    }
  )

  deps.ipcMain.handle(
    MONID_PREP_IPC.enrichMeeting,
    async (event: IpcMainInvokeEvent, raw: unknown): Promise<MonidMeetingPrepResult> => {
      owner(event, 'monid-prep.enrich-meeting')
      const nowIso = new Date().toISOString()
      if (!deps.requireAuth() || !deps.hasKey()) {
        return {
          ok: false,
          subject: 'Meeting prep',
          generatedAtIso: nowIso,
          company: null,
          people: [],
          estimatedCostUsd: 0,
          error: 'Configure your Monid API key in Settings → Live assistance first.'
        }
      }
      const parsed = MonidMeetingPrepRequestSchema.safeParse(raw)
      if (!parsed.success) {
        return {
          ok: false,
          subject: 'Meeting prep',
          generatedAtIso: nowIso,
          company: null,
          people: [],
          estimatedCostUsd: 0,
          error: 'Invalid meeting prep request.'
        }
      }
      let req = parsed.data
      if (deps.resolveMeetingAttendees) {
        const resolved = await deps.resolveMeetingAttendees(req.subject, req.startIso).catch(() => null)
        if (resolved?.restricted) {
          return {
            ok: false,
            subject: req.subject,
            generatedAtIso: nowIso,
            company: null,
            people: [],
            estimatedCostUsd: 0,
            error: 'Private or confidential meetings are never sent to external enrichment.'
          }
        }
        if (
          req.attendees.length === 0 &&
          resolved &&
          (resolved.attendees.length > 0 || resolved.company || resolved.domain)
        ) {
          req = {
            ...req,
            company: req.company ?? resolved.company,
            domain: req.domain ?? resolved.domain,
            attendees: resolved.attendees
          }
        }
      }
      // Defense-in-depth: strip any internal Mantu/brand/own-domain attendees or domain hints.
      const externalAttendees = req.attendees.filter((a) => !isInternalDomain(a.email) && !isInternalDomain(a.domain))
      const externalDomain = isInternalDomain(req.domain) ? undefined : req.domain
      req = { ...req, attendees: externalAttendees, domain: externalDomain }
      if (req.attendees.length === 0 && !req.company && !req.domain) {
        return {
          ok: false,
          subject: req.subject,
          generatedAtIso: nowIso,
          company: null,
          people: [],
          estimatedCostUsd: 0,
          error: 'No external attendees found on this meeting invite.'
        }
      }
      const result = await deps.prep.enrichMeeting(req)
      if (result.ok && deps.getConfig().autoSecondBrain) {
        void deps.syncSecondBrain(result).catch(() => undefined)
      }
      return result
    }
  )

  deps.ipcMain.handle(
    MONID_PREP_IPC.syncSecondBrain,
    async (event: IpcMainInvokeEvent, raw: unknown): Promise<MonidSecondBrainSyncResult> => {
      owner(event, 'monid-prep.sync-second-brain')
      if (!deps.requireAuth()) {
        return { ok: false, foundationPeoplePaths: [], vaultNotePath: null, error: 'Sign in first.' }
      }
      const parsed = MonidSecondBrainSyncRequestSchema.safeParse(raw)
      if (!parsed.success) {
        return { ok: false, foundationPeoplePaths: [], vaultNotePath: null, error: 'Invalid sync payload.' }
      }
      return deps.syncSecondBrain(parsed.data.prep)
    }
  )
}
