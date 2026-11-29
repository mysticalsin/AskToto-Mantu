import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, RotateCcw, Trash2 } from 'lucide-react'
import type { PreservedBrainIndexCopy, PublicSettings } from '@shared/ipc'
import type { RecallDeleteAllOutcome, RecallDeleteAllRun } from '@shared/contracts/recall-delete-all'
import { useAudioDeviceCounts } from '../../components/CaptureRightRow'
import { Section } from '../../ui/Section'
import { ManagedChip } from '../../ui/ManagedChip'
import { ctl } from '../../ui/ctl'
import { useConfirm, type ConfirmFn } from '../../ui/confirm-context'
import { deleteAllMeetingsDialog } from '@shared/recall-delete-all-dialog'
import { retentionDeleteConfirmation, retentionDeleteUnknownConfirmation } from './settings-confirmations'

const RETENTION_OPTIONS: { days: number; label: string }[] = [
  { days: 0, label: 'Keep forever (default)' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 180, label: '180 days' },
  { days: 365, label: '1 year' }
]

/** The off choice. An empty list does not say meetings are kept forever. */
export function retentionZeroLabel(savedMeetings?: number | null): string {
  if (savedMeetings === null) return 'Checking whether any meeting is saved.'
  if (savedMeetings === 0) return 'Off. There is no saved meeting yet.'
  return 'Keep forever (default)'
}

/** The field name. An empty list does not talk about meetings that are not saved. */
export function retentionFieldLabel(savedMeetings?: number | null): string {
  if (savedMeetings === 0 || savedMeetings === null) return 'Auto-delete'
  return 'Auto-delete meetings older than'
}

/** The label for a window: one of the five by name, any other value main can enforce by its day count. */
export function retentionLabel(days: number): string {
  return RETENTION_OPTIONS.find((o) => o.days === days)?.label ?? `${days} day${days === 1 ? '' : 's'}`
}

/** The five options, plus the current window when it is none of them (a managed or hand-set value), in order. */
export function retentionOptions(current: number): { days: number; label: string }[] {
  if (RETENTION_OPTIONS.some((o) => o.days === current)) return RETENTION_OPTIONS
  return [...RETENTION_OPTIONS, { days: current, label: retentionLabel(current) }].sort((a, b) => a.days - b.days)
}

/**
 * Whether moving the retention window from `current` to `next` days needs the person's go-ahead, and asks it:
 * only a shorter window (or turning retention on) can delete meetings, and only when some saved meeting is older
 * than the new window. Increasing retention or turning it off never asks (HIG A2: no alert for safe changes).
 */
export async function confirmRetentionChange(
  current: number,
  next: number,
  askToConfirm: ConfirmFn,
  preview: (days: number) => Promise<{ ok: true; expired: number } | { ok: false; error: string }>
): Promise<boolean> {
  const shortens = next > 0 && (current <= 0 || next < current)
  if (!shortens) return true
  const label = retentionLabel(next)
  const counted = await preview(next).catch(() => null)
  if (!counted?.ok) return askToConfirm(retentionDeleteUnknownConfirmation(label))
  if (counted.expired === 0) return true
  return askToConfirm(retentionDeleteConfirmation(counted.expired, label))
}

const RECORDINGS_CAPTURE_OTHERS =
  "Meeting recordings capture other people's speech too, not just yours, so these controls bound or fully erase what's stored on this device."

/** The delete-meetings line. An empty list does not say meetings are removed. */
export function deleteMeetingsDesc(savedMeetings?: number | null): string {
  if (savedMeetings === null) return 'Checking whether any meeting is saved.'
  if (savedMeetings === 0) return 'There is no saved meeting to delete.'
  return 'Permanently removes every saved meeting, note, and the knowledge graph from this device. Cannot be undone.'
}

/** The danger-zone notice. With no audio, it does not say a recording is capturing anyone. */
export function dangerZoneNotice(noAudio: boolean | null, savedMeetings?: number | null): string {
  if (noAudio == null) return 'Checking whether a microphone or speaker is connected.'
  if (noAudio && savedMeetings === null) return 'Checking whether any meeting is saved.'
  if (noAudio && savedMeetings === 0) {
    return 'No microphone or speaker was found, so this computer has no new recording. There is no saved meeting for these controls to erase.'
  }
  if (noAudio) {
    return 'No microphone or speaker was found, so this computer has no new recording. These controls still erase meetings, notes, and the knowledge graph already stored on this device.'
  }
  return RECORDINGS_CAPTURE_OTHERS
}

/** What delete-all left alone: files in the folder that are not Métis meetings. */
export function skippedFilesNote(count: number): string {
  return `${count} file${count === 1 ? '' : 's'} that aren't Métis meetings ${count === 1 ? 'was' : 'were'} left in place.`
}

function formatPreservedIndexSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(kb >= 10 ? 0 : 1)} KB`
  const mb = kb / 1024
  return `${mb.toFixed(mb >= 10 ? 0 : 1)} MB`
}

/** GDPR/CCPA-facing controls: auto-retention window + a real "delete everything" action. Meeting
 *  recordings capture OTHER people's speech, not just the operator's — this is the one place in
 *  Settings that lets that be bounded or fully erased on demand, not just left to manual per-file cleanup. */
export function DangerZoneSection({
  settings,
  patch,
  savedMeetings = null
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings> | void
  /** Known meeting count. Zero drops the claim that meetings are already stored. */
  savedMeetings?: number | null
}): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<RecallDeleteAllOutcome | null>(null)
  const [dangerErr, setDangerErr] = useState<string | null>(null)
  const [preservedBusy, setPreservedBusy] = useState<string | null>(null)
  const [preservedMsg, setPreservedMsg] = useState<string | null>(null)
  const [preservedCopies, setPreservedCopies] = useState<PreservedBrainIndexCopy[]>([])
  const askToConfirm = useConfirm()
  const audioDevices = useAudioDeviceCounts()
  const noAudio: boolean | null =
    audioDevices == null ? null : audioDevices.input === 0 && audioDevices.output === 0
  // A shorter window deletes saved meetings at the next sweep: say how many and ask first. Cancel leaves the
  // controlled select on the current window.
  const changeRetention = async (days: number): Promise<void> => {
    const current = settings.transcriptRetentionDays
    if (await confirmRetentionChange(current, days, askToConfirm, (d) => window.toto.retentionPreview(d))) {
      patch({ transcriptRetentionDays: days })
    }
  }

  const refreshPreservedCopies = useCallback(async (): Promise<void> => {
    const r = await window.toto.preservedBrainIndexesList()
    setPreservedCopies(r.copies)
  }, [])

  useEffect(() => {
    void refreshPreservedCopies()
  }, [refreshPreservedCopies])

  // The run is main's: a section opened after the click reads where it stands and hears the outcome.
  useEffect(() => {
    const reflect = (run: RecallDeleteAllRun): void => {
      setBusy(run.phase === 'running')
      if (run.phase === 'done') setResult(run.result)
    }
    // A signed-out window gets the sign-in refusal, not the run: the section stays idle with no outcome.
    void window.toto.recallDeleteAllStatus().then((reply) => {
      if ('phase' in reply) reflect(reply)
    })
    return window.toto.onRecallDeleteAllChanged(reflect)
  }, [])

  // Busy and the outcome are the run's (status read and pushes); the reply paints only a Cancel, not a run move.
  const deleteAll = async (): Promise<void> => {
    setDangerErr(null)
    try {
      const reply = await window.toto.recallDeleteAll()
      if (reply.error === 'cancelled') setResult({ ok: false, deleted: 0, skipped: 0, error: 'cancelled' })
    } catch {
      setDangerErr("Couldn't delete. Try again.")
    }
  }

  const restorePreserved = async (id: string): Promise<void> => {
    setPreservedBusy(id)
    setPreservedMsg(null)
    const r = await window.toto.preservedBrainIndexRestore(id)
    setPreservedMsg(
      r.ok
        ? 'Restored the preserved brain index.'
        : r.error === 'cancelled'
          ? 'Cancelled. Nothing was changed.'
          : r.error || 'Could not restore that preserved copy.'
    )
    await refreshPreservedCopies()
    setPreservedBusy(null)
  }

  const deletePreserved = async (id: string): Promise<void> => {
    setPreservedBusy(id)
    setPreservedMsg(null)
    const r = await window.toto.preservedBrainIndexDelete(id)
    setPreservedMsg(
      r.ok
        ? 'Deleted the preserved brain index copy.'
        : r.error === 'cancelled'
          ? 'Cancelled. Nothing was deleted.'
          : r.error || 'Could not delete that preserved copy.'
    )
    await refreshPreservedCopies()
    setPreservedBusy(null)
  }

  return (
    <Section
      title="Danger zone"
      desc={dangerZoneNotice(noAudio, savedMeetings)}
      notice="data-loss"
      icon={AlertCircle}
    >
      <label className="mb-1 flex items-center gap-2 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
        {retentionFieldLabel(savedMeetings)}
        <ManagedChip keys={settings.managedKeys} k="transcriptRetentionDays" />
      </label>
      <select
        value={settings.transcriptRetentionDays}
        onChange={(e) => void changeRetention(Number(e.target.value))}
        disabled={settings.managedKeys.includes('transcriptRetentionDays')}
        aria-label={retentionFieldLabel(savedMeetings)}
        className={'w-full ' + ctl}
      >
        {retentionOptions(settings.transcriptRetentionDays).map((o) => (
          <option key={o.days} value={o.days}>
            {o.days === 0 ? retentionZeroLabel(savedMeetings) : o.label}
          </option>
        ))}
      </select>
      <div className="mt-4 flex items-start justify-between gap-3 rounded-lg border border-[var(--cl-destructive)]/30 bg-[var(--cl-destructive)]/5 px-3 py-2.5">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[color:var(--cl-foreground)]">
            {savedMeetings == null ? 'Saved data' : deleteAllMeetingsDialog(savedMeetings).title}
          </div>
          <div className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            {deleteMeetingsDesc(savedMeetings)}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void deleteAll()}
          disabled={busy}
          className="no-drag cl-focus flex shrink-0 items-center gap-1.5 rounded-[10px] border border-[var(--cl-destructive)]/40 bg-[var(--cl-destructive)]/15 px-3 py-2 text-[12px] font-medium text-[color:var(--cl-destructive)] hover:bg-[var(--cl-destructive)]/25 disabled:opacity-50"
        >
          <Trash2 size={13} />{' '}
          {busy ? 'Deleting…' : savedMeetings === 0 ? deleteAllMeetingsDialog(0).confirm : 'Delete meetings'}
        </button>
      </div>
      {preservedCopies.length > 0 && (
        <div className="mt-4 space-y-2">
          <div>
            <div className="text-[13px] font-medium text-[color:var(--cl-foreground)]">Preserved brain indexes</div>
            <div className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              Copies kept after rebuilds or restores. Settings shows only date, size, and whether this install can
              unlock them.
            </div>
          </div>
          {preservedCopies.map((copy) => (
            <div
              key={copy.id}
              className="flex items-center justify-between gap-3 rounded-lg border border-[var(--cl-input)] bg-white/[0.03] px-3 py-2"
            >
              <div className="min-w-0">
                <div className="truncate text-[12px] font-medium text-[color:var(--cl-foreground)]">
                  {new Date(copy.createdAt).toLocaleString()}
                </div>
                <div className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                  {formatPreservedIndexSize(copy.size)} ·{' '}
                  {copy.restorable ? 'Can restore on this install' : 'Locked on this install'}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {copy.restorable && (
                  <button
                    type="button"
                    onClick={() => void restorePreserved(copy.id)}
                    disabled={preservedBusy !== null}
                    className="no-drag cl-focus flex items-center gap-1.5 rounded-[10px] border border-[var(--cl-input)] bg-white/[0.04] px-3 py-2 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08] disabled:opacity-50"
                  >
                    <RotateCcw size={13} /> Restore
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void deletePreserved(copy.id)}
                  disabled={preservedBusy !== null}
                  className="no-drag cl-focus flex items-center gap-1.5 rounded-[10px] border border-[var(--cl-destructive)]/40 bg-[var(--cl-destructive)]/10 px-3 py-2 text-[12px] text-[color:var(--cl-destructive)] hover:bg-[var(--cl-destructive)]/20 disabled:opacity-50"
                >
                  <Trash2 size={13} /> Delete
                </button>
              </div>
            </div>
          ))}
          {preservedMsg && <div className="text-[11px] text-[color:var(--cl-muted-foreground)]">{preservedMsg}</div>}
        </div>
      )}
      {dangerErr && (
        <div role="alert" className="mt-2 text-[11px] text-[color:var(--cl-destructive)]">
          {dangerErr}
        </div>
      )}
      {result && (
        <div
          className={[
            'mt-2 text-[11px]',
            result.ok || result.error === 'cancelled'
              ? 'text-[color:var(--cl-muted-foreground)]'
              : 'text-[color:var(--cl-destructive)]'
          ].join(' ')}
        >
          {result.error === 'cancelled'
            ? 'Cancelled. Nothing was deleted.'
            : result.ok
              ? `Deleted ${result.deleted} meeting${result.deleted === 1 ? '' : 's'}.`
              : result.error
                ? result.error
                : `Deleted ${result.deleted}, but some files could not be removed.`}
          {result.error !== 'cancelled' && result.skipped > 0 ? ` ${skippedFilesNote(result.skipped)}` : null}
        </div>
      )}
    </Section>
  )
}
