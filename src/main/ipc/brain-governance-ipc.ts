import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import type { Settings } from '@shared/ipc'
import {
  BRAIN_GOVERNANCE_IPC,
  ForgetPersonPayloadSchema,
  type ForgetPersonViewResult,
  type GovernanceStatusView,
  type SecondPassStartView,
  type SecondPassStatusView
} from '@shared/brain-governance-ipc'
import { adminBrainPolicyStatus } from '../brain-policy-client'
import { forgetPerson } from '../brain/forget-person'
import { readBrainRetentionPolicy } from '../brain/retention-stage'
import { secondPassStatus, startSecondPassBackfill, type SecondPassDeps } from '../brain/second-pass-backfill'
import { markBrainChanged } from '../brain/ingest'
import { operatorManaged } from '../operator-seat'

export interface BrainGovernanceIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  /** Overlay main window, top frame only (throws for any other sender). */
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  /** Mantu Intelligence window or the overlay (throws for any other sender). */
  assertBrainReader: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  settings: () => Settings
  secondPass: SecondPassDeps
  /** Test seam; defaults to the real erasure. */
  forget?: typeof forgetPerson
}

const SIGNED_OUT = { ok: false, error: 'Sign in with your Mantu account first.' } as const

/**
 * Forgetting a person is destructive and irreversible, so only the overlay's main window may ask (the Intelligence
 * window is a read surface); reading the status and starting the second pass are reader-gated like the other Intelligence
 * channels. Every handler checks the sender first, then the sign-in, then a strict payload.
 */
export function registerBrainGovernanceIpc(deps: BrainGovernanceIpcDeps): void {
  const { ipcMain } = deps
  const forget = deps.forget ?? forgetPerson
  ipcMain.handle(
    BRAIN_GOVERNANCE_IPC.forgetPerson,
    async (e: IpcMainInvokeEvent, raw: unknown): Promise<ForgetPersonViewResult> => {
      deps.assertMainWindow(e)
      if (!deps.requireAuth()) return SIGNED_OUT
      const parsed = ForgetPersonPayloadSchema.safeParse(raw)
      if (!parsed.success) return { ok: false, error: 'Invalid request.' }
      const s = deps.settings()
      const r = await forget(s, parsed.data.id)
      if (!r.ok) return r
      if (r.found) await markBrainChanged(s).catch(() => undefined)
      return r.found
        ? { ok: true, found: true, complete: r.complete, idHash: r.idHash, counts: r.counts }
        : { ok: true, found: false }
    }
  )
  // A count the disk did not answer for rejects: the page keeps what it had.
  ipcMain.handle(BRAIN_GOVERNANCE_IPC.secondPassStatus, (e: IpcMainInvokeEvent) => {
    deps.assertBrainReader(e)
    const status: Promise<SecondPassStatusView> | null = deps.requireAuth() ? secondPassStatus(deps.settings()) : null
    return status
  })
  ipcMain.handle(
    BRAIN_GOVERNANCE_IPC.secondPassStart,
    (e: IpcMainInvokeEvent): SecondPassStartView | Promise<SecondPassStartView> => {
      deps.assertBrainReader(e)
      if (!deps.requireAuth()) return { started: false, reason: 'signed-out' }
      return startSecondPassBackfill(deps.settings(), deps.secondPass)
    }
  )
  ipcMain.handle(BRAIN_GOVERNANCE_IPC.status, (e: IpcMainInvokeEvent): GovernanceStatusView => {
    deps.assertBrainReader(e)
    const s = deps.settings()
    const p = readBrainRetentionPolicy(s)
    return {
      managed: operatorManaged(s),
      verified: adminBrainPolicyStatus(s).verified,
      enabled: p.enabled,
      opportunityPass: p.opportunityPass,
      coaching: p.coaching,
      employment: p.employment
    }
  })
}
