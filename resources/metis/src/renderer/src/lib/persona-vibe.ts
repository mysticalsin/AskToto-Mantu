/**
 * Act 4 (Vibe) — onboarding mode picker. One entry per built-in mode
 * (`BUILTIN_MODE_LABELS` / `CONVERSATION_MODES`). A card shows the label and the
 * short vibe. Mode behaviour stays in `DEFAULT_MODE_PROMPTS` (persona-vibe.test.ts).
 *
 * OnboardingPersonaId still names the four retired ids. The frozen persona card's
 * icon map is a record of that union, and that file cannot change.
 */
import type { BuiltinMode } from '@shared/ipc'
import { foldedModeId } from '@shared/meeting-mode'

export type OnboardingPersonaId =
  | BuiltinMode
  | 'recruiting'
  | 'negotiation'
  | 'presentation'
  | 'support'

export interface PersonaVibe {
  id: OnboardingPersonaId
  label: string
  vibe: string
}

export const ONBOARDING_PERSONAS: readonly PersonaVibe[] = [
  {
    id: 'general',
    label: 'General',
    vibe: 'The sharp generalist'
  },
  {
    id: 'meeting',
    label: 'Meeting',
    vibe: 'Keep the room honest'
  },
  {
    id: 'sales',
    label: 'Sales',
    vibe: 'Closer instincts'
  },
  {
    id: 'cold-call',
    label: 'Cold call',
    vibe: 'Open, then earn the next'
  },
  {
    id: 'interview',
    label: 'Interview',
    vibe: 'Your side of the table'
  }
] as const

export function personaVibe(id: string): PersonaVibe {
  const key = foldedModeId(typeof id === 'string' ? id.trim() : '')
  return ONBOARDING_PERSONAS.find((p) => p.id === key) ?? ONBOARDING_PERSONAS[0]
}
