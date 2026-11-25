import type { SpeechBackupSnapshot } from '@shared/speech-pack'

/**
 * First-run Listen on a lean install (Parakeet runs on the device; the model is downloaded after install).
 *
 * Listen must never be refused with a code, and must not open the microphone while the model is still on its way. This
 * module turns the backup snapshot into one of three plain answers: start now, wait (with a sentence the person can
 * read), or stop (with what to do). `waitForOnDeviceSpeech` repeats that until the answer is "start" or "stop".
 */

export type OnDeviceSnapshot = {
  packageProfile?: { profile?: string | null }
  components?: ReadonlyArray<{ componentId: string; manifestIdentity: string }>
  backup?: SpeechBackupSnapshot
} | null

export type OnDeviceStartPlan =
  | { action: 'start' }
  | { action: 'wait'; message: string }
  | { action: 'stop'; message: string }

const PARAKEET_ID = 'asr.parakeet-tdt-0.6b-v3-int8'
const megabytes = (bytes: number): string => `${Math.max(0, Math.round(bytes / 1e6)).toLocaleString('en-US')} MB`

/** "Downloading on-device speech, 120 MB of 670 MB. Listen starts as soon as it is ready." */
export function downloadingSentence(bytesDone: number, bytesTotal: number): string {
  const amount = bytesTotal > 0 ? `, ${megabytes(bytesDone)} of ${megabytes(bytesTotal)}` : ''
  return `Downloading on-device speech${amount}. Listen starts as soon as it is ready.`
}

/** True for the sentences of a start that is only waiting for on-device speech. They are progress, not a refusal. */
export function isOnDeviceWaitNotice(message: string | null): boolean {
  return (
    message !== null &&
    /^(Downloading on-device speech|Checking the on-device speech files|The on-device speech download was interrupted)/.test(
      message
    )
  )
}

export function onDeviceStartPlan(snapshot: OnDeviceSnapshot): OnDeviceStartPlan {
  const backup = snapshot?.backup
  // A package that bundles Parakeet has no backup, and facts that cannot be read keep today's behaviour.
  if (snapshot?.packageProfile?.profile !== 'lean' || !backup || backup.state === 'not-applicable')
    return { action: 'start' }
  switch (backup.state) {
    case 'ready':
      return { action: 'start' }
    case 'waiting':
    case 'downloading':
      return { action: 'wait', message: downloadingSentence(backup.bytesDone, backup.bytesTotal) }
    case 'verifying':
      return { action: 'wait', message: 'Checking the on-device speech files. Listen starts as soon as they are ready.' }
    case 'retrying':
      return {
        action: 'wait',
        message:
          'The on-device speech download was interrupted. Métis is trying again. Check your internet connection if this keeps showing.'
      }
    case 'needs-space': {
      const gb = backup.requiredBytes === undefined ? null : (backup.requiredBytes / 1e9).toFixed(1)
      return {
        action: 'stop',
        message: `On-device speech needs ${gb ? `${gb} GB of` : 'more'} free disk space. Free some space, then start Listen again.`
      }
    }
    case 'blocked-by-policy':
      return {
        action: 'stop',
        message: 'Your organization turned off on-device speech, so Listen has no speech engine here. Ask your administrator.'
      }
    case 'off':
      return {
        action: 'stop',
        message: 'On-device speech is turned off. Turn it on in Settings, Speech, then start Listen again.'
      }
    case 'failed':
    default:
      return {
        action: 'stop',
        message:
          "On-device speech couldn't finish downloading. Check your internet connection, then open Settings, Speech and choose Try again."
      }
  }
}

export interface OnDeviceWaitHost {
  read(): Promise<OnDeviceSnapshot>
  /** Live text for the person (the same sentence again is fine). */
  say(message: string): void
  /** Ask the backup to try now instead of at its next scheduled time (best effort). */
  nudge?(snapshot: NonNullable<OnDeviceSnapshot>): void
  cancelled(): boolean
  sleep(ms: number): Promise<void>
  intervalMs?: number
}

/** 'ready' means start Listen now; 'stopped' means the person was told what to do; 'cancelled' means they walked away. */
export async function waitForOnDeviceSpeech(host: OnDeviceWaitHost): Promise<'ready' | 'stopped' | 'cancelled'> {
  let nudged = false
  for (;;) {
    if (host.cancelled()) return 'cancelled'
    let snapshot: OnDeviceSnapshot = null
    try {
      snapshot = await host.read()
    } catch {
      return 'ready'
    }
    if (host.cancelled()) return 'cancelled'
    const plan = onDeviceStartPlan(snapshot)
    if (plan.action === 'start') return 'ready'
    host.say(plan.message)
    if (plan.action === 'stop') return 'stopped'
    const state = snapshot?.backup?.state
    if (!nudged && snapshot && (state === 'waiting' || state === 'retrying')) {
      nudged = true
      host.nudge?.(snapshot)
    }
    await host.sleep(host.intervalMs ?? 1500)
  }
}

/** Best-effort "start the download now" for the pinned Parakeet pack, through the ordinary backup action. */
export function nudgeOnDeviceDownload(
  bridge: { speechPackAction?: (request: never) => Promise<unknown> } | undefined,
  snapshot: NonNullable<OnDeviceSnapshot>
): void {
  const row = snapshot.components?.find((component) => component.componentId === PARAKEET_ID)
  if (!row || typeof bridge?.speechPackAction !== 'function') return
  void Promise.resolve(
    bridge.speechPackAction({ componentId: row.componentId, manifestIdentity: row.manifestIdentity, action: 'backup-retry' } as never)
  ).catch(() => undefined)
}
