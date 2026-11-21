import type { ComponentType } from 'react'
import type { PublicSettings } from '@shared/ipc'

export interface CoachSettingsProps {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings>
}

let registered: ComponentType<CoachSettingsProps> | null = null

/** The coach hands its settings card to the Coach section here. Pass null to clear it. */
export function registerCoachSettings(component: ComponentType<CoachSettingsProps> | null): void {
  registered = component
}

/** Renders the card the coach registered, and nothing until then. */
export function CoachSettings(props: CoachSettingsProps): JSX.Element | null {
  const Registered = registered
  return Registered ? <Registered {...props} /> : null
}
