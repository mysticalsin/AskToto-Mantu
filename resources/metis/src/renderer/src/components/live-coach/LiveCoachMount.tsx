import type { LiveCoachApi } from '../../lib/live-coach/use-live-coach'

export interface LiveCoachMountProps {
  coach: LiveCoachApi
  listening: boolean
  placement: 'right' | 'top'
  minimized: boolean
  contentProtection: boolean
  onOpenPrivacySettings(): void
}

export function LiveCoachMount(_p: LiveCoachMountProps): JSX.Element | null {
  return null
}
