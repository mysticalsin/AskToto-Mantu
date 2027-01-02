import type { IpcMain } from 'electron'
import { isSummaryOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import type { OwnerSessionRef, OwnerSessionRevokeReason } from '@shared/contracts/owner-session'
import {
  createLiveMeetingJournal,
  type LiveJournalAuditRecord,
  type LiveJournalKeyCustody,
  type LiveMeetingJournal
} from '../features/meetings/live-meeting-journal'
import { createJournalRecovery, type JournalRecoveryAuditRecord } from '../features/meetings/journal-recovery'
import { bindLiveJournalLifecycle } from '../features/meetings/live-journal-lifecycle'
import { getMeetingSpeechLimits } from '../features/meetings/meeting-speech'
import type { MeetingContextRegistryDeps } from '../features/session-context/meeting-context-registry'
import type { TranscriptRevisionStore } from '../features/meetings/transcript-revision-store'
import {
  generateContentKey,
  readWrappedKeyFile,
  unwrapContentKey,
  wrapContentKey,
  writeWrappedKeyFile
} from '../infra/security/content-key-wrap'
import { registerMeetingJournalIpc } from '../ipc/meeting-journal-ipc'
import type { AuthorizeSender } from '../ipc/sender-auth'
import type { SettingsObservation } from '../settings-observation'

export interface LiveMeetingJournalWiringDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  store: Pick<TranscriptRevisionStore, 'bindingOf'>
  /**
   * CAP-06: the meeting-context registry's binding, used only when the store has none (an on-device meeting). Resolved
   * lazily by the caller. An owner key of `'local'` (an unconfigured build) is the signed-out journal owner.
   */
  registryBindingOf?(startedAt: number): { frameOwner: string; ownerKey: string } | null
  ownerSession: { onRevoked(cb: (ref: OwnerSessionRef, reason: OwnerSessionRevokeReason) => void): () => void }
  /** Fires synchronously when a meeting's draft is finalized (saved, kept or discarded): the meeting is over. */
  onMeetingEnd(listener: (startedAt: number) => void): () => void
  readSettings(): SettingsObservation | null
  userDataPath(): string
  authGeneration(): number
  audit(event: 'meeting.journal.degraded', record: LiveJournalAuditRecord): void
  /** Launch recovery, purge and retention outcomes (enums and counts only). */
  auditRecovery(record: JournalRecoveryAuditRecord): void
  /** The signed-in owner's key now, or null while signed out; a journal's id is scoped by it. */
  currentOwnerKey(): string | null
  onWillQuit(listener: () => void): void
  /** Defaults to the real wrap/unwrap in `content-key-wrap.ts`; a test seam. */
  keys?: LiveJournalKeyCustody
  policyInstalled?(): boolean
}

/**
 * Whether the journal may touch disk right now: the `liveMeetingJournal` Settings switch (default on, managed policy
 * already merged into the published value) must not be off, the settings must be readable, the meeting must not be
 * a summary-only profile (no transcript is kept at all), and the trusted speech policy must be installed. An absent or
 * unreadable settings snapshot fails closed.
 */
export function liveMeetingJournalAllowed(published: SettingsObservation | null, policyInstalled: boolean): boolean {
  if (!policyInstalled || !published || !published.readable) return false
  const settings = published.settings
  if (settings.liveMeetingJournal === false) return false
  return !isSummaryOnlyProfile(resolveEnterpriseLiveProfile(settings.enterpriseLive ?? settings))
}

/**
 * The registry's `onLocalFinal` hook, bound to a journal that is built later (the registry exists first). A missing
 * journal or a refused write is dropped: capture never waits on, or fails because of, the journal.
 */
export function localFinalJournalSink(
  journal: () => Pick<LiveMeetingJournal, 'appendLocal'> | null | undefined
): NonNullable<MeetingContextRegistryDeps['onLocalFinal']> {
  return (frame, startedAt, final) => {
    try {
      void journal()
        ?.appendLocal({
          startedAt,
          frameOwner: `${frame.processId}:${frame.routingId}`,
          utteranceId: final.utteranceId,
          line: final.line
        })
        .catch(() => undefined)
    } catch {
      // never into the capture path
    }
  }
}

/**
 * The registry's `onLocalRetract` hook, bound the same way: an echo drop appends a tombstone so crash recovery never
 * brings the removed line back. A missing journal or a refused write is dropped; capture never waits on the journal.
 */
export function localRetractJournalSink(
  journal: () => Pick<LiveMeetingJournal, 'retractLocal'> | null | undefined
): NonNullable<MeetingContextRegistryDeps['onLocalRetract']> {
  return (frame, startedAt, retracted) => {
    try {
      void journal()
        ?.retractLocal({
          startedAt,
          frameOwner: `${frame.processId}:${frame.routingId}`,
          utteranceId: retracted.utteranceId,
          line: retracted.line
        })
        .catch(() => undefined)
    } catch {
      // never into the capture path
    }
  }
}

const DEFAULT_KEYS: LiveJournalKeyCustody = {
  generate: generateContentKey,
  wrap: wrapContentKey,
  unwrap: (wrapped) => unwrapContentKey(wrapped),
  writeFile: writeWrappedKeyFile,
  readFile: readWrappedKeyFile
}

/**
 * Builds the live meeting journal, registers its write seam, and ends its sessions on meeting end, owner-session
 * revocation and will-quit. Hangs off `createOwnerSessionWiring` so index.ts gains no lines.
 */
export function bootstrapLiveMeetingJournal(deps: LiveMeetingJournalWiringDeps): LiveMeetingJournal {
  const policyInstalled = deps.policyInstalled ?? ((): boolean => getMeetingSpeechLimits() !== undefined)
  const keys = deps.keys ?? DEFAULT_KEYS
  const journal = createLiveMeetingJournal({
    userDataPath: deps.userDataPath,
    enabled: () => liveMeetingJournalAllowed(deps.readSettings(), policyInstalled()),
    bindingOf: (startedAt) => {
      const stored = deps.store.bindingOf(startedAt)
      if (stored) return stored
      const registry = deps.registryBindingOf?.(startedAt) ?? null
      if (!registry) return null
      return { frameOwner: registry.frameOwner, ownerKey: registry.ownerKey === 'local' ? null : registry.ownerKey }
    },
    authGeneration: deps.authGeneration,
    keys,
    audit: deps.audit
  })
  registerMeetingJournalIpc({
    ipcMain: deps.ipcMain,
    authorizeSender: deps.authorizeSender,
    requireAuth: deps.requireAuth,
    journal
  })
  // Launch recovery (merge, journal-only promotion), purge and retention. Reads follow the same kill switch as writes;
  // deleting a leftover journal never needs the switch on.
  bindLiveJournalLifecycle(
    createJournalRecovery({
      userDataPath: deps.userDataPath,
      keys,
      readsAllowed: () => liveMeetingJournalAllowed(deps.readSettings(), policyInstalled()),
      currentOwnerKey: deps.currentOwnerKey,
      // Recovery closes a session only to seal or purge its journal: that meeting never gets one again.
      closeSession: (startedAt) => journal.end(startedAt),
      journalIdsFor: (startedAt) => journal.journalIdsFor(startedAt),
      liveJournalIds: () => journal.activeJournalIds(),
      audit: deps.auditRecovery
    })
  )
  // The disposers are discarded on purpose: these bindings live for the app lifetime.
  deps.onMeetingEnd((startedAt) => {
    void journal.close(startedAt).catch(() => undefined)
  })
  deps.ownerSession.onRevoked((ref) => {
    void journal.closeOwnedBy(ref.ownerKey).catch(() => undefined)
  })
  deps.onWillQuit(() => {
    void journal.dispose().catch(() => undefined)
  })
  return journal
}
