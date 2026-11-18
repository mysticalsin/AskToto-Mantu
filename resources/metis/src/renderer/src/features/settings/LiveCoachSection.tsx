import type { PublicSettings } from '@shared/ipc'

export function LiveCoachSection(_p: {
  settings: PublicSettings
  patch(p: Partial<PublicSettings>): void
  orgCoachingOff: boolean
}): JSX.Element {
  return <div />
}
