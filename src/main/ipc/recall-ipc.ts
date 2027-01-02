/**
 * recall-ipc.ts — the History/Recall IPC surface for one saved meeting: read, plaintext export, delete,
 * rename, recap edit, confidential and CRM-pushed flags, speaker backfill, debrief, and the delete-all
 * erasure flow.
 *
 * Moved verbatim from the main entry point: every handler keeps its channel, main-window sender gate, auth
 * gate, argument validation, audit event and return shape. The native dialogs and the one plaintext file
 * write come in through the dependencies so this module stays free of window state and synchronous fs.
 */
import { basename, join } from 'node:path'
import { app, type IpcMain, type IpcMainInvokeEvent, type MessageBoxOptions } from 'electron'
import {
  IPC,
  RenameMeetingPayloadSchema,
  UpdateRecapPayloadSchema,
  SetConfidentialPayloadSchema,
  SetCrmPushedPayloadSchema,
  SetPushMarkerPayloadSchema,
  DEBRIEF_MAX_CHARS,
  type RecallSetConfidentialResult,
  RecallBackfillSpeakersPayloadSchema,
  type RecallExportPlainResult,
  type Settings
} from '@shared/ipc'
import {
  RECALL_DELETE_ALL_IPC,
  deleteAllOutcome,
  type RecallDeleteAllResult,
  type RecallDeleteAllRun,
  type RecallDeleteAllStatusReply
} from '@shared/contracts/recall-delete-all'
import { getSettings } from '../store'
import { mainLog, auditLog } from '../logger'
import { auditMeetingRef } from '../audit-meeting-ref'
import {
  acknowledgeMetadataEdit,
  enqueueIngest,
  exciseDeletedMeeting,
  meetingSourceVersion,
  requestSourceRefresh,
  updateIndex
} from '../brain/ingest'
import { publishAll, publishMeetingCard, removeWiki } from '../brain/publish'
import { pendingRetractions, pruneWarnings, retractMeeting } from '../brain/retract-meeting'
import { reingestAfterUnflag } from '../brain/call-type-wiring'
import { liveCallTypePort } from '../brain/call-type-port'
import { purgeBrain } from '../brain/store'
import { eraseHoldingOkfRuns, OKF_DIR_NAME, okfLeftNote } from '../brain/okf-mirror'
import { safeMeetingBasename } from '../meeting-path'
import { RENAME_SPEAKER_IPC, RenameSpeakerPayloadSchema, renameSpeakerLines } from '@shared/speaker-rename'
import { resolveMeetingsFolder, appendDebrief } from '../transcripts'
import { exportFailureMessage, readSavedMeeting } from '../history-actions'
import { forgetCachedMeeting } from '../history-cache'
import { listMeetings } from '../history-read'
import { isOwnedMeetingFile } from '../meeting-privacy'
import {
  recallRead,
  openExplicitly,
  deleteMeeting,
  renameMeeting,
  updateMeetingRecap,
  updateMeetingTranscript,
  setMeetingConfidential,
  setMeetingCrmPushed,
  setMeetingPushMarker,
  deleteAllMeetings
} from '../recall'
import { meetingWithdrawn } from '../infra/meeting-withdrawn'
import { pruneDeletedMeetingFromGraph, purgeGraphArtifacts, scheduleRebuild } from '../graphify'
import type { ExportService } from '../features/export/export-service'
import { eraseDeleteAllResidue } from '../features/data-rights/erasers'
import { forgetMeetingPeople } from '../features/speaker-attribution/active-meeting-state'
import { brainDir } from '../brain/brain-root'
import { memoryAccess, onMemoryPartitionChange } from '../memory-partition/memory-access'

export interface RecallIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  /** Main-window top frame only. */
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  /** Native confirm dialog, attached to the overlay window when it exists. */
  showMessageBox: (options: MessageBoxOptions) => Promise<{ response: number }>
  /** The shared export service: destination preview, conflict policy, atomic write, digest and receipt. */
  exporter: ExportService
  downloadsPath: () => string
  backfillSpeakerNames: (file: string) => Promise<{ ok: boolean; named?: number; error?: string }>
}

/** The file's version ahead of a write, for acknowledgeEdit: null when the disk does not say. */
async function versionOf(s: Settings, file: string): Promise<string | null> {
  return (await meetingSourceVersion(join(resolveMeetingsFolder(s), basename(file))).catch(() => undefined)) ?? null
}

/** Records a metadata-only write as already ingested, so the drift tick never re-extracts it. Never throws. */
async function acknowledgeEdit(s: Settings, file: string, before?: string | null): Promise<void> {
  try {
    await acknowledgeMetadataEdit(s, join(resolveMeetingsFolder(s), basename(file)), before)
  } catch (error) {
    mainLog.warn(
      `[brain] could not acknowledge a metadata edit: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

const leftBehindDetail = (s: Settings): string =>
  `Some copies could not be removed, usually because a file is locked or not on this device. Métis tries again the next time it starts. The plain-text copies are in ${join(brainDir(s), OKF_DIR_NAME)}. ${okfLeftNote(brainDir(s))}`.trim()

/** True while the retraction of `file` is still recorded as unfinished. */
function retractionUnfinished(s: Parameters<typeof pendingRetractions>[0], file: string): boolean {
  try {
    return pendingRetractions(s).some((p) => p.file === file)
  } catch {
    return true
  }
}

export function registerRecallIpc(deps: RecallIpcDependencies): void {
  const { ipcMain, assertMainWindow, requireAuth, showMessageBox, exporter, downloadsPath } = deps
  const { backfillSpeakerNames } = deps
  // Recall read: load a saved meeting back for "Resume session" (decode + parse the markdown).
  ipcMain.handle(IPC.recallRead, async (e, file: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    return openExplicitly(
      String(file ?? ''),
      (event) => e.sender.send(IPC.recallHydration, event),
      (options) => recallRead(String(file ?? ''), options)
    )
  })

  ipcMain.handle(RENAME_SPEAKER_IPC, async (e, raw: unknown): Promise<{ ok: boolean; error?: string }> => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = RenameSpeakerPayloadSchema.safeParse(raw)
    const file = parsed.success ? safeMeetingBasename(parsed.data.file) : null
    if (!parsed.success || !file) return { ok: false, error: 'That name cannot be used.' }
    const read = await recallRead(file)
    if (!read.ok || !read.lines) return { ok: false, error: read.error || 'Meeting file not found.' }
    const { lines, renamed } = renameSpeakerLines(read.lines, parsed.data.from, parsed.data.to)
    if (!renamed) return { ok: false, error: 'No line has that speaker.' }
    const settings = getSettings()
    const result = await updateMeetingTranscript(settings, file, lines)
    if (result.ok) {
      auditLog('transcript.speakers_backfilled', { named: renamed, source: 'user' })
      // Decisions and tasks are attributed by name, so the second brain reads the meeting again.
      void enqueueIngest(join(resolveMeetingsFolder(settings), file), { force: true, reingest: true }).catch(() => {})
    }
    return result
  })

  // Recall export: a user-initiated DECRYPTED markdown copy of ONE saved meeting, so an external tool —
  // Claude local ingesting it into the second brain, an email, an archive — can read it even when
  // at-rest encryption is on. Deliberately per-meeting and behind a native save dialog: never a bulk
  // decrypt, and the plaintext lands only where the user explicitly pointed. Audited.
  ipcMain.handle(IPC.recallExportPlain, async (e, file: unknown): Promise<RecallExportPlainResult> => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const safeName = safeMeetingBasename(file)
    // Same guard set as every recall.ts sibling: only meeting .md files, never the plaintext index/README.
    if (!safeName) {
      return { ok: false, error: 'Not a saved meeting file.' }
    }
    try {
      // Decodes the ATKENC2 envelope when the file is encrypted; read through the storage gateway.
      const text = await readSavedMeeting(resolveMeetingsFolder(getSettings()), safeName)
      // readSavedMeeting returns '' (never throws) when the envelope can't be decrypted on this device —
      // without this guard the export would "succeed" as a 0-byte file (adversarial review finding).
      if (!text) return { ok: false, error: 'Meeting file could not be decrypted on this device.' }
      const result = await exporter.exportFile({
        kind: 'meeting-markdown',
        bytes: Buffer.from(text, 'utf8'),
        label: 'meeting copy',
        dialog: {
          title: 'Export meeting copy',
          defaultPath: join(downloadsPath(), safeName),
          filters: [{ name: 'Markdown', extensions: ['md'] }]
        }
      })
      if (!result.ok) return 'cancelled' in result ? { ok: false, cancelled: true } : { ok: false, error: result.error }
      auditLog('recall.export', { meetingRef: auditMeetingRef(safeName) })
      return { ok: true, path: result.receipt.destination, receipt: result.receipt }
    } catch (err) {
      // Sanitized like recall.ts's siblings — never the raw err.message (it can carry absolute paths).
      return { ok: false, error: exportFailureMessage(err) }
    }
  })

  // Recall delete: GDPR right-to-erasure for a saved meeting — removes the file + its index row.
  // Confirmed with a native, unmissable modal BEFORE deleting (sync — blocks until the user answers) so a
  // single click is unambiguous: no "did that register?" two-click pattern that's easy to misread as broken.
  ipcMain.handle(IPC.recallDelete, async (e, file: unknown, title: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const safeName = safeMeetingBasename(file)
    if (!safeName) return { ok: false, error: 'Not a saved meeting file.' }
    const label = typeof title === 'string' && title.trim() ? title.trim() : 'this meeting'
    const dialogOpts = {
      type: 'warning' as const,
      title: 'Delete meeting',
      message: `Delete "${label}"?`,
      detail:
        'This removes the saved transcript, its notes, and its extracted knowledge from this device. This cannot be undone.',
      buttons: ['Delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1
    }
    const { response } = await showMessageBox(dialogOpts)
    if (response !== 0) return { ok: false, error: 'cancelled' }
    const result = await deleteMeeting(safeName)
    if (result.ok) {
      auditLog('transcript.deleted', { meetingRef: auditMeetingRef(safeName) })
      // The published note card is derived from a file that no longer exists — publishMeetingCard unlinks
      // it in exactly that case (and no-ops when publishing is off). Done here rather than left to a
      // rebuild, which bails on a busy queue, a pending replay, or a profile with no usable provider and
      // would leave the deleted meeting's plaintext card on disk for good.
      await publishMeetingCard(getSettings(), safeName).catch((error) => {
        const detail = error instanceof Error ? error.message : String(error)
        mainLog.warn(`[publish] could not remove the note card for a deleted meeting: ${detail}`)
      })
      // MQA-230: the deleted meeting's own extraction JSON + ledger row need no provider to remove —
      // erase them NOW. Best-effort like the card removal above: a locked file must not fail the delete the
      // user already confirmed, but it is logged so the residue is never silent.
      let complete = false
      await exciseDeletedMeeting(getSettings(), safeName)
        .then((removed) => {
          complete = removed.complete
          if (!removed.gone) mainLog.warn(`[brain] extraction for a deleted meeting could not be removed: ${safeName}`)
        })
        .catch((error) => {
          const detail = error instanceof Error ? error.message : String(error)
          mainLog.warn(`[brain] excise failed for a deleted meeting: ${detail}`)
        })
      // D4-13: deterministically remove the deleted meeting from userData/graph/graph.json + graph.html
      // while preserving every surviving meeting's graph, then schedule a rebuild for external graphify if available.
      await pruneDeletedMeetingFromGraph(safeName, getSettings()).catch((error) => {
        const detail = error instanceof Error ? error.message : String(error)
        mainLog.warn(`[graphify] prune after a meeting delete failed: ${detail}`)
      })
      void scheduleRebuild().catch((error) => {
        const detail = error instanceof Error ? error.message : String(error)
        mainLog.warn(`[graphify] rebuild after a meeting delete failed: ${detail}`)
      })
      // An exact removal leaves nothing to read again. The refresh empties the dashboard and has the AI read every
      // other meeting once more, so only a removal that could not finish asks for it.
      if (!complete) await requestSourceRefresh(getSettings())
      if (retractionUnfinished(getSettings(), safeName)) {
        await showMessageBox({
          type: 'warning' as const,
          title: 'Delete meeting',
          message: 'The meeting was deleted, but some Mantu Intelligence copies of it remain.',
          detail: leftBehindDetail(getSettings()),
          buttons: ['OK']
        })
      }
    }
    return result
  })

  // Recall rename: fix an auto-generated (recap-derived) title after the fact. Updates the frontmatter
  // `title:` value + the file's H1 in place — the file itself is never renamed, so index.md rows and
  // knowledge-graph links (both keyed by filename) stay valid. No confirm dialog: unlike delete, this is
  // trivially reversible (rename again). Audit-logged as 'transcript.renamed' with the opaque date-stamp
  // reference only (auditMeetingRef), never the file name, which carries the title slug.
  ipcMain.handle(IPC.recallRename, async (e, raw) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = RenameMeetingPayloadSchema.safeParse(raw)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid rename request.' }
    const result = await renameMeeting(getSettings(), parsed.data.file, parsed.data.title)
    if (result.ok) {
      auditLog('transcript.renamed', { meetingRef: auditMeetingRef(parsed.data.file) })
      await enqueueIngest(join(resolveMeetingsFolder(getSettings()), basename(parsed.data.file)), {
        force: true,
        reingest: true
      })
      void scheduleRebuild().catch((error) => {
        const detail = error instanceof Error ? error.message : String(error)
        mainLog.warn(`[graphify] rebuild after a meeting rename failed: ${detail}`)
      })
    }
    return result
  })

  // Recall update-recap: edit a saved meeting's recap ("## Notes & follow-ups") after the fact — fix a
  // mis-heard name, tick an action item, annotate. Rewrites only that section in place; frontmatter + the
  // full transcript are untouched, and the file is never renamed (mirrors recallRename's reasoning). No
  // confirm dialog: reversible by editing again. Audit-logged (metadata only — never the recap text) for
  // parity with 'transcript.renamed'.
  ipcMain.handle(IPC.recallUpdateRecap, async (e, raw) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = UpdateRecapPayloadSchema.safeParse(raw)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid edit request.' }
    const before = await versionOf(getSettings(), parsed.data.file)
    const { ticksOnly, ...result } = await updateMeetingRecap(
      getSettings(),
      parsed.data.file,
      parsed.data.recap,
      parsed.data.recapStatus
    )
    if (result.ok) {
      auditLog('transcript.recap_edited', { meetingRef: auditMeetingRef(parsed.data.file) })
      // A tick is no new fact: nothing is read again.
      if (ticksOnly) await acknowledgeEdit(getSettings(), parsed.data.file, before)
      else {
        await enqueueIngest(join(resolveMeetingsFolder(getSettings()), basename(parsed.data.file)), {
          force: true,
          reingest: true
        })
        void scheduleRebuild().catch((error) => {
          const detail = error instanceof Error ? error.message : String(error)
          mainLog.warn(`[graphify] rebuild after a recap edit failed: ${detail}`)
        })
      }
    }
    return result
  })

  // Task MI-5: flag/unflag a saved meeting as confidential — excludes it from every published wiki
  // surface (note card, entity timelines/current-facts, indexes). Same guard pattern as
  // recallUpdateRecap; audit-logged. A full republish is the simplest correct way to make the exclusion
  // (or its reversal) take effect everywhere at once — cheap at this app's single-exec scale, and it's
  // the exact same idempotent full regen rebuildAll already relies on.
  ipcMain.handle(IPC.recallSetConfidential, async (e, raw): Promise<RecallSetConfidentialResult> => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = SetConfidentialPayloadSchema.safeParse(raw)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid request.' }
    const s = getSettings()
    const result = await setMeetingConfidential(s, parsed.data.file, parsed.data.confidential)
    if (result.ok) {
      auditLog('transcript.confidential_set', {
        meetingRef: auditMeetingRef(parsed.data.file),
        confidential: parsed.data.confidential
      })
      // Search keeps nothing of a confidential meeting's text: drop what it read before the flag.
      if (parsed.data.confidential) forgetCachedMeeting(join(resolveMeetingsFolder(s), basename(parsed.data.file)))
      // Q04b / D8-1: a flag write changes the file's version but nothing the extraction read.
      await acknowledgeEdit(s, parsed.data.file)
      // BRAIN-S1 (plan D3): a confidential meeting is not part of the brain. Flagging it retracts what was already
      // derived from it (entities, journal, marks, graph, copies, wiki pages) now, with no provider needed; the
      // transcript itself stays. The ledger row stays too, so a rescan does not ingest it again.
      let unfinished = false
      if (parsed.data.confidential) {
        await meetingWithdrawn() // saved answers that quote it are removed, not only refused
        const receipt = await retractMeeting(s, parsed.data.file, { reason: 'confidential' }).catch((error) => {
          mainLog.warn(`[confidential] retraction failed: ${error instanceof Error ? error.message : String(error)}`)
          return null
        })
        // A retraction that could not even record itself leaves nothing pending, so its receipt is asked too.
        unfinished = !receipt?.complete || retractionUnfinished(s, parsed.data.file)
        await pruneDeletedMeetingFromGraph(parsed.data.file, s).catch((error) => {
          mainLog.warn(`[confidential] graph prune failed: ${error instanceof Error ? error.message : String(error)}`)
        })
        // Open dashboards reload only on a new revision; index notes that name what was removed go too.
        await updateIndex(s, (idx) => {
          idx.warnings = pruneWarnings(idx.warnings, receipt?.warningNeedles ?? [])
          idx.revision += 1
        }).catch((error) => {
          mainLog.warn(`[confidential] index update failed: ${error instanceof Error ? error.message : String(error)}`)
        })
      } else {
        // The mirror image: unflagging puts the meeting back in the brain, so it is extracted again (S3a).
        await reingestAfterUnflag(s, parsed.data.file, liveCallTypePort).catch((error) => {
          mainLog.warn(`[confidential] re-ingest failed: ${error instanceof Error ? error.message : String(error)}`)
        })
      }
      // MQA-075: the republish IS the enforcement — the wiki is static markdown, so until it regenerates
      // the meeting's title/TL;DR/decisions/deal facts are still on every published page. Fired detached
      // it could fail (a locked wiki file, an EPERM mkdir) while this handler had already returned ok, so
      // Review painted "excluded from published intelligence" over pages that still contain the meeting —
      // and the rejection escaped to the unhandledRejection handler, writing a crash log for a non-crash.
      // Await it and report the truth instead; the frontmatter write itself is already durable.
      try {
        await publishAll(s)
      } catch (error) {
        mainLog.error(`[confidential] republish failed: ${error instanceof Error ? error.message : String(error)}`)
        // `flagSaved` tells Review the frontmatter write is durable: it keeps the toggle where it is and shows the
        // reason instead of reverting to a state the file no longer has (Q07, D4-1).
        return {
          ok: false,
          error:
            'Flag saved, but the published pages could not be updated — this meeting may still appear in your published wiki. Try again.',
          flagSaved: true
        }
      }
      if (unfinished) {
        return { ok: false, error: `Flag saved, but some copies remain. ${leftBehindDetail(s)}`, flagSaved: true }
      }
    }
    return result
  })

  // MQA-092: durable record that this recap already reached the CRM. Same guard shape as every other
  // recall write (main window, requireAuth, zod, basename re-checked inside recall.ts). No republish
  // here — unlike the confidential flag, this marker changes nothing about what is published; it only
  // stops the push panel re-offering a send that already happened.
  ipcMain.handle(IPC.recallSetCrmPushed, async (e, raw) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = SetCrmPushedPayloadSchema.safeParse(raw)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid request.' }
    const s = getSettings()
    const before = await versionOf(s, parsed.data.file)
    const result = await setMeetingCrmPushed(s, parsed.data.file, parsed.data.key)
    if (result.ok) await acknowledgeEdit(s, parsed.data.file, before)
    return result
  })

  // Q07 (D4-6): the generalised durable push marker (CRM, ClickUp, "Book next steps"). Same guard shape and
  // reasoning as the CRM handler above; `field` is an enum so the renderer cannot pick which line is rewritten.
  ipcMain.handle(IPC.recallSetPushMarker, async (e, raw) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = SetPushMarkerPayloadSchema.safeParse(raw)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid request.' }
    const s = getSettings()
    const before = await versionOf(s, parsed.data.file)
    const result = await setMeetingPushMarker(s, parsed.data.file, parsed.data.field, parsed.data.key)
    // A marker is a metadata-only write: acknowledge it like the CRM flag, never rebuild the brain (Q04b).
    if (result.ok) await acknowledgeEdit(s, parsed.data.file, before)
    return result
  })

  // Speaker Intelligence: manual (re)trigger of the Teams-transcript speaker-name backfill for a past
  // meeting — Review's automatic post-save attempt may have found nothing yet (the Teams transcript can
  // take a few minutes to finish processing after the meeting ends). Same guard pattern as the other
  // recall writes; the actual work is shared with the automatic post-save path (see backfillSpeakerNames).
  ipcMain.handle(IPC.recallBackfillSpeakers, async (e, raw) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = RecallBackfillSpeakersPayloadSchema.safeParse(raw)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid request.' }
    return backfillSpeakerNames(parsed.data.file)
  })

  // 90-Second Debrief (innovation #6): the user's off-record gut-read, appended to the saved meeting.
  // Same file → inherits encryption/retention/deletion, and the brain re-ingest below folds the unsaid
  // observations into signals on the next extraction pass.
  ipcMain.handle(IPC.debriefSave, async (e, raw) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const p = raw as { file?: unknown; text?: unknown }
    const safeName = safeMeetingBasename(p?.file)
    const text = String(p?.text ?? '')
    if (!safeName || !text.trim()) return { ok: false, error: 'Nothing to save.' }
    // Refused, not cut: the old slice dropped the tail while Review reported "Saved with the meeting" (Q07, D4-5).
    if (text.length > DEBRIEF_MAX_CHARS) return { ok: false, error: 'Debrief is too long (8,000 characters max).' }
    const s = getSettings()
    const result = await appendDebrief(s, safeName, text)
    if (result.ok) {
      auditLog('transcript.debrief', { meetingRef: auditMeetingRef(safeName) })
      await enqueueIngest(join(resolveMeetingsFolder(s), safeName), { force: true, reingest: true }) // fold the unsaid layer into this meeting only
      void scheduleRebuild().catch((error) => {
        const detail = error instanceof Error ? error.message : String(error)
        mainLog.warn(`[graphify] rebuild after a debrief save failed: ${detail}`)
      })
    }
    return result
  })

  // The delete-everything run is main's: one at a time, its outcome kept for a Settings pane that opens later,
  // and forgotten when the memory partition it ran under ends, so the next owner never reads it.
  let deleteAllRun: RecallDeleteAllRun = { phase: 'idle' }
  let deleteAllWindow: IpcMainInvokeEvent['sender'] | null = null
  let deleteAllOrphaned = false
  const moveDeleteAll = (next: RecallDeleteAllRun): void => {
    deleteAllRun = next
    try {
      deleteAllWindow?.send(RECALL_DELETE_ALL_IPC.changed, next)
    } catch {
      // the window is gone; the next status read serves the outcome
    }
  }
  onMemoryPartitionChange(() => {
    if (deleteAllRun.phase === 'running') deleteAllOrphaned = true
    else if (deleteAllRun.phase === 'done') moveDeleteAll({ phase: 'idle' })
  })
  /** The run settles to what it earned, unless its owner left meanwhile. */
  const settleDeleteAll = (next: RecallDeleteAllRun): void => {
    moveDeleteAll(deleteAllOrphaned ? { phase: 'idle' } : next)
    deleteAllOrphaned = false
  }
  ipcMain.handle(RECALL_DELETE_ALL_IPC.status, (e): RecallDeleteAllStatusReply => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    return deleteAllRun
  })

  // Delete EVERYTHING: every saved meeting + the index + the knowledge graph. For a GDPR/CCPA erasure
  // request or a full account wipe — not the same as recallDelete's one-at-a-time flow. Extra-emphatic
  // confirm (shows the real count, defaults to Cancel) since this is the single most destructive action
  // in the app and cannot be undone.
  ipcMain.handle(IPC.recallDeleteAll, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    if (deleteAllRun.phase === 'running') {
      return { ok: false, deleted: 0, error: 'Already deleting. Wait for it to finish.' }
    }
    const before = deleteAllRun
    deleteAllWindow = e.sender
    deleteAllOrphaned = false
    moveDeleteAll({ phase: 'running' })
    // Until the meetings have been wiped, a folder that stops answering means nothing was deleted.
    let wiped = false
    try {
      // Count what the wipe will actually remove: deleteAllMeetings leaves files that are not Métis meetings
      // in place, so the number the person confirms must not include them. A file that cannot be read yet is
      // counted, because the wipe attempts it and reports it as failed if it still cannot be read.
      const folder = resolveMeetingsFolder(getSettings())
      let meetingCount = 0
      for (const row of await listMeetings()) {
        if ((await isOwnedMeetingFile(folder, row.file)) !== false) meetingCount++
      }
      const dialogOpts = {
        type: 'warning' as const,
        title: 'Delete all Métis data',
        // Zero meetings is NOT an empty profile: the derived artifacts (.brain, the published wiki mirror,
        // the graph) outlive the transcripts they were built from, so a folder whose meetings were already
        // deleted one at a time still has plaintext to erase. This flow runs for it too.
        message: meetingCount
          ? `Delete all ${meetingCount} saved meeting${meetingCount === 1 ? '' : 's'}?`
          : 'Delete all Métis data on this device?',
        detail:
          'This permanently removes every saved transcript, note, conversation, assistant, remembered preference and the knowledge graph from this device. This cannot be undone.',
        buttons: ['Delete everything', 'Cancel'],
        defaultId: 1,
        cancelId: 1
      }
      const { response } = await showMessageBox(dialogOpts)
      if (response !== 0) {
        settleDeleteAll(before)
        return { ok: false, error: 'cancelled' }
      }
      const wipeEverything = async (): Promise<RecallDeleteAllResult> => {
        forgetMeetingPeople()
        const result = await deleteAllMeetings()
        wiped = true
        purgeGraphArtifacts() // legacy userData/graph artifacts + the runner's graphify-out/ manifest
        const settings = getSettings()
        // A running organizer is stopped and waited for first, so it cannot write anything back.
        const brainPurge = await eraseHoldingOkfRuns(() => purgeBrain(settings, { mode: 'erase' })) // the `.brain/` knowledge store (entities, quotes, graph)
        // The wiki mirror is that same derived knowledge in CLEARTEXT (publish.ts writes it with
        // `encrypt: false` by design), so an erasure that skipped it would leave a readable copy of every
        // meeting, person and open commitment behind — and, with the brain gone, one nothing can ever prune.
        // Unconditional, not gated on publishBrainPages: a mirror survives the publish OFF edge whenever that
        // removal failed, and this promise is "everything", not "everything currently enabled".
        const wiki = await removeWiki(getSettings(), { copies: true })
        const answersRemoved = await meetingWithdrawn(true) // saved answers, also after meetings were deleted by hand
        // The Métis-owned brain backup (.backup-v1, in the synced meetings folder), voiceprints, import jobs, the
        // time-saved log and the live-meeting journal live outside the folders above and used to survive this wipe.
        let residue: { ok: boolean; failed: string[] }
        try {
          const access = memoryAccess()
          residue = await eraseDeleteAllResidue({
            userData: () => app.getPath('userData'),
            partitionId: () => (access.status === 'ok' ? access.partitionId : null),
            brainRoot: () => brainDir(settings)
          })
        } catch {
          residue = { ok: false, failed: ['unknown'] }
        }
        if (!answersRemoved) residue = { ok: false, failed: [...residue.failed, 'general-answer-cache'] }
        auditLog('transcript.deleted', {
          bulk: true,
          deleted: result.deleted,
          failed: result.failed.length,
          brainPurged: brainPurge.ok,
          wikiRemoved: wiki.ok,
          residueRemoved: residue.ok
        })
        if (!brainPurge.ok) {
          return {
            ...result,
            ok: false,
            error:
              'Deleted the transcripts, but the Mantu Intelligence data could not be fully removed. Close anything using the meetings folder, then try again.'
          }
        }
        if (!wiki.ok) {
          return {
            ...result,
            ok: false,
            error:
              'Deleted the transcripts, but the published wiki pages could not be removed. Close anything using the meetings folder, then try again.'
          }
        }
        if (!residue.ok) {
          return {
            ...result,
            ok: false,
            error:
              'Deleted the transcripts, but some other Métis data (conversations, assistants, memory, a knowledge-store backup, voice signatures, import jobs or activity logs) could not be removed. Close anything using the meetings folder, then try again.'
          }
        }
        return result
      }
      const outcome = await wipeEverything()
      settleDeleteAll({ phase: 'done', result: deleteAllOutcome(outcome) })
      return outcome
    } catch (error) {
      mainLog.error(`[delete-all] could not finish: ${error instanceof Error ? error.message : String(error)}`)
      const result: RecallDeleteAllResult = {
        ok: false,
        deleted: 0,
        failed: [],
        error:
          // history-read's sentence for a folder that did not answer.
          !wiped && error instanceof Error && error.message === 'The meetings folder did not answer.'
            ? 'The meetings folder does not answer, so nothing was deleted. Reconnect it or choose another folder in Settings, then try again.'
            : 'Could not delete everything. Try again.'
      }
      settleDeleteAll({ phase: 'done', result: deleteAllOutcome(result) })
      return result
    }
  })
}
