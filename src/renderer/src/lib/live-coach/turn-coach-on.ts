import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { confirmThroughHost } from '../../ui/confirm-context'

type Patch = ((p: { liveCoach: true }) => unknown) | undefined

/** A command never turns the coach on by itself: the person is asked first, as at the Settings switch. */
export async function askToTurnCoachOn(patch: Patch): Promise<boolean> {
  const yes = await confirmThroughHost({
    title: LIVE_COACH_COPY.settings.title,
    message: LIVE_COACH_COPY.consent.settingsText,
    confirmLabel: LIVE_COACH_COPY.consent.accept
  })
  if (yes) void patch?.({ liveCoach: true })
  return yes
}

/** Runs `open`, a command that needs the coach: at once when it is on, after a yes when it is off. */
export function withCoachOn(
  settings: Partial<Pick<PublicSettings, 'liveCoach' | 'managedKeys'>> | null | undefined,
  patch: Patch,
  openSettings: ((tab: 'modes', notice: string) => unknown) | undefined,
  open: () => void
): void {
  if (settings?.liveCoach) return open()
  if (settings?.managedKeys?.includes('liveCoach')) {
    openSettings?.('modes', 'Live Coach is managed off by your organization.')
    return
  }
  void askToTurnCoachOn(patch).then((yes) => {
    if (yes) open()
  })
}
