import type { ReactNode } from 'react'
import { Radio } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { Section } from '../../ui/Section'
import { CoachSettings } from './coach-settings-slot'
import '../live-coach/LiveCoachSettings'

/** Settings, Coach. The coach registers its card into the slot. */
export function CoachTab({
  settings,
  patch,
  children
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings>
  children?: ReactNode
}): JSX.Element {
  return (
    <Section title="Coach" icon={Radio}>
      <CoachSettings settings={settings} patch={patch} />
      {children}
    </Section>
  )
}
