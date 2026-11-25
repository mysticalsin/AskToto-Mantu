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
  'backup-retry': 'Retry now',
  'backup-enable': 'Turn on',
  'backup-disable': 'Turn off'
}

const clock = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

export function backupMessage(backup: SpeechBackupSnapshot, formatTime: (ms: number) => string = clock): string | null {
  const at = backup.nextAttemptAt === null ? 'soon' : `at ${formatTime(backup.nextAttemptAt)}`
  switch (backup.state) {
    case 'waiting':
    case 'downloading': {
      const percent = backup.bytesTotal > 0 ? Math.floor((100 * backup.bytesDone) / backup.bytesTotal) : 0
      return `On-device backup: downloading (${percent}%). Cloud speech is used for meetings. If cloud speech isn't available, Métis switches to on-device speech once this finishes.`
    }
    case 'verifying':
      return 'On-device backup: checking the downloaded files.'
    case 'ready':
      return "On-device backup: ready. If cloud speech isn't available, meetings continue on this computer."
    case 'retrying':
      return `On-device backup: download paused, retrying ${at}.`
    case 'failed':
      return `On-device backup: couldn't finish. Retrying ${at}.`
    case 'needs-space':
      return backup.requiredBytes === undefined
        ? 'On-device backup: needs more free space.'
        : `On-device backup: needs ${(backup.requiredBytes / 1024 ** 3).toFixed(1)} GB of free space.`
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
      return ['backup-retry', 'backup-disable']
    case 'off':
      return ['backup-enable']
    case 'waiting':
    case 'downloading':
    case 'verifying':
    case 'ready':
    case 'needs-space':
      return ['backup-disable']
    default:
      return []
  }
}

/** The engine selector's Parakeet label: on lean it says so until the backup is actually ready. */
export function parakeetOptionLabel(lean: boolean, backup: SpeechBackupSnapshot | undefined): string {
  return lean && backup?.state !== 'ready'
    ? 'Parakeet · on-device backup (not ready yet)'
    : 'Parakeet · European languages'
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
