import { useCallback, useEffect, useRef, useState } from 'react'
import type { SpeechBackupSnapshot } from '@shared/speech-pack'
import type { SpeechPackBridge } from './SpeechPackSection'
import {
  BACKUP_CONTROL_LABEL,
  backupControls,
  backupMessage,
  runBackupControl,
  type BackupControl
} from './speech-backup-copy'

const PARAKEET = 'asr.parakeet-tdt-0.6b-v3-int8'

/**
 * The snapshot read when the transfer was queued says "waiting" and is not re-read while bytes flow, so a live tick
 * moves a waiting snapshot too (and makes it a download). Any other state keeps what main reported.
 */
export function liveBackup(
  backup: SpeechBackupSnapshot | undefined,
  live: { bytesDone: number; bytesTotal: number } | null
): SpeechBackupSnapshot | undefined {
  if (!backup || !live || (backup.state !== 'downloading' && backup.state !== 'waiting')) return backup
  return { ...backup, ...live, state: 'downloading' }
}

/** The lean on-device backup as the settings page sees it: whether this is a lean package, and the backup state. */
export function useSpeechBackup(bridge: SpeechPackBridge): {
  lean: boolean | null
  backup: SpeechBackupSnapshot | undefined
  parakeet: { componentId: typeof PARAKEET; manifestIdentity: string } | null
  refresh: () => Promise<void>
} {
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<SpeechPackBridge['speechPackState']>> | null>(null)
  const [live, setLive] = useState<{ bytesDone: number; bytesTotal: number } | null>(null)
  const settled = useRef(false)
  const refresh = useCallback(async (): Promise<void> => {
    const value = await bridge.speechPackState().catch(() => null)
    if (value) {
      settled.current = value.backup !== undefined || value.packageProfile.profile !== 'lean'
      setSnapshot(value)
      setLive(null)
    }
  }, [bridge])
  useEffect(() => {
    void refresh()
    let reading = false
    // Download ticks only move the percentage; any other transition re-reads the state. The state read at the
    // queued event is still "waiting", so ticks must also move a waiting snapshot (see `liveBackup`).
    return bridge.onSpeechPackProgress((progress) => {
      if (progress.componentId !== PARAKEET) return
      if (progress.state !== 'downloading') return void refresh()
      setLive({ bytesDone: progress.bytesDone, bytesTotal: progress.bytesTotal })
      // A backup that was queued behind the engine's model has no snapshot yet: read it once it moves.
      if (settled.current || reading) return
      reading = true
      void refresh().finally(() => {
        reading = false
      })
    })
  }, [bridge, refresh])
  const row = snapshot?.components.find((component) => component.componentId === PARAKEET)
  const backup = snapshot?.backup
  return {
    lean: snapshot ? snapshot.packageProfile.profile === 'lean' : null,
    backup: liveBackup(backup, live),
    parakeet: row ? { componentId: PARAKEET, manifestIdentity: row.manifestIdentity } : null,
    refresh
  }
}

export function SpeechBackupView({
  backup,
  busy,
  message,
  onControl
}: {
  backup: SpeechBackupSnapshot
  busy: boolean
  message: string | null
  onControl: (control: BackupControl) => void
}): JSX.Element | null {
  const text = backupMessage(backup)
  if (text === null) return null
  return (
    <section className="rounded-xl border border-[var(--cl-border)] bg-white/[0.02] p-3">
      <h3 className="text-[13px] font-medium text-[color:var(--cl-foreground)]">On-device speech backup</h3>
      <p role="status" className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
        {text}
      </p>
      {backup.state === 'downloading' && (
        <progress
          className="mt-2 w-full"
          max={Math.max(backup.bytesTotal, 1)}
          value={Math.min(backup.bytesDone, backup.bytesTotal)}
          aria-label="On-device backup download progress"
        />
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {backupControls(backup).map((control) => (
          <button
            key={control}
            type="button"
            disabled={busy}
            onClick={() => onControl(control)}
            className="rounded border px-2 py-1 text-[11px] disabled:opacity-50"
          >
            {BACKUP_CONTROL_LABEL[control]}
          </button>
        ))}
      </div>
      {message && (
        <p role="status" className="mt-2 text-[11px] text-amber-300">
          {message}
        </p>
      )}
    </section>
  )
}

export function SpeechBackupStatus({
  bridge,
  backup,
  parakeet,
  refresh
}: { bridge: SpeechPackBridge } & Pick<
  ReturnType<typeof useSpeechBackup>,
  'backup' | 'parakeet' | 'refresh'
>): JSX.Element | null {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  if (!backup) return null
  const onControl = (control: BackupControl): void => {
    if (!parakeet || busy) return
    setBusy(true)
    void runBackupControl(bridge, parakeet, control)
      .then(setMessage)
      .then(refresh)
      .finally(() => setBusy(false))
  }
  return <SpeechBackupView backup={backup} busy={busy} message={message} onControl={onControl} />
}
