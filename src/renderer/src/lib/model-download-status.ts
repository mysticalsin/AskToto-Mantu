import type { SpeechBackupSnapshot } from '@shared/speech-pack'

export interface ModelDownloadStatus {
  caption: string
  /** Real progress only (LISTEN-FR-27, DESIGN.md "Your setup loading orb"): null until the size is known. */
  percent: number | null
}

/** What the bar says about the on-device speech download at launch, or null when there is nothing to say. */
export function modelDownloadStatus(backup: SpeechBackupSnapshot | undefined): ModelDownloadStatus | null {
  if (!backup) return null
  if (backup.state === 'verifying') return { caption: 'Checking AI models…', percent: null }
  if (backup.state !== 'downloading') return null
  const percent =
    backup.bytesTotal > 0 && backup.bytesDone > 0
      ? Math.min(99, Math.floor((backup.bytesDone / backup.bytesTotal) * 100))
      : null
  return { caption: 'Downloading AI models…', percent }
}
