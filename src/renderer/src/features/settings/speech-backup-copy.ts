import type { SpeechBackupSnapshot, SpeechPackActionRequest, SpeechPackActionResult } from '@shared/speech-pack'

/**
 * The words and actions of the lean on-device speech backup (LS-2). No string here may say on-device speech is ready or
 * available unless the state is exactly `ready`; the other states only describe progress or what the user can do.
 */
export type BackupControl = Extract<
  SpeechPackActionRequest['action'],
  'backup-retry' | 'backup-enable' | 'backup-disable'
>

export const BACKUP_CONTROL_LABEL: Record<BackupControl, string> = {
  'backup-retry': 'Try again',
  'backup-enable': 'Turn on',
  'backup-disable': 'Turn off'
}

const clock = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

export function backupMessage(backup: SpeechBackupSnapshot, formatTime: (ms: number) => string = clock): string | null {
  const at = backup.nextAttemptAt === null ? 'soon' : `at ${formatTime(backup.nextAttemptAt)}`
  switch (backup.state) {
    case 'waiting': {
      if (backup.bytesTotal > 0 && backup.bytesDone > 0) {
        const percent = Math.floor((100 * backup.bytesDone) / backup.bytesTotal)
        return `On-device speech: waiting to download (${percent}%).`
      }
      return 'On-device speech: waiting to download.'
    }
    case 'downloading': {
      const percent = backup.bytesTotal > 0 ? Math.floor((100 * backup.bytesDone) / backup.bytesTotal) : 0
      return (
        `On-device speech: downloading (${percent}%). Listen starts on this computer once it finishes, ` +
        'and it also covers meetings if cloud speech is ever unavailable.'
      )
    }
    case 'verifying':
      return 'On-device backup: checking the downloaded files.'
    case 'ready':
      return "On-device speech: ready. Meetings are transcribed on this computer, offline too."
    case 'retrying':
      return `On-device backup: download paused, retrying ${at}.`
    case 'failed':
      return `On-device backup: couldn't finish. Retrying ${at}.`
    case 'needs-space': {
      if (backup.requiredBytes === undefined) return 'On-device backup: needs more free space.'
      const need = `On-device backup: needs ${(backup.requiredBytes / 1024 ** 3).toFixed(1)} GB of free space.`
      if (backup.freeBytes === undefined) return need
      return `${need} ${(backup.freeBytes / 1024 ** 3).toFixed(1)} GB is free.`
    }
    case 'blocked-by-policy':
      return 'On-device backup is turned off by your organization.'
    case 'off':
      return 'On-device backup is off.'
    case 'not-applicable':
      return null
  }
}

export function backupControls(backup: SpeechBackupSnapshot): BackupControl[] {
  switch (backup.state) {
    case 'retrying':
    case 'failed':
    case 'waiting':
    case 'needs-space':
      return ['backup-retry', 'backup-disable']
    case 'off':
      return ['backup-enable']
    case 'downloading':
    case 'verifying':
    case 'ready':
      return ['backup-disable']
    default:
      return []
  }
}

/** The engine selector's Parakeet label: on lean it says so until the backup is actually ready. */
export function parakeetOptionLabel(lean: boolean, backup: SpeechBackupSnapshot | undefined): string {
  return lean && backup?.state !== 'ready'
    ? 'Parakeet Ultra · on-device backup (not ready yet)'
    : 'Parakeet Ultra · European languages'
}

/** The engine selector's Apple Speech entry: the macOS recognizer exists only on a Mac, so Windows cannot pick it. */
export function appleSpeechOption(windows: boolean): { label: string; disabled: boolean } {
  return windows
    ? { label: 'Apple Speech · only on a Mac', disabled: true }
    : { label: 'Apple Speech · on-device', disabled: false }
}

export async function runBackupControl(
  bridge: { speechPackAction: (request: SpeechPackActionRequest) => Promise<SpeechPackActionResult> },
  parakeet: { componentId: SpeechPackActionRequest['componentId']; manifestIdentity: string },
  action: BackupControl
): Promise<string | null> {
  try {
    const result = await bridge.speechPackAction({ ...parakeet, action })
    if (result.ok) return null
    return result.reason === 'policy-blocked'
      ? 'This is controlled by your organization.'
      : 'This action is not available right now.'
  } catch {
    return 'Could not update the on-device backup.'
  }
}
