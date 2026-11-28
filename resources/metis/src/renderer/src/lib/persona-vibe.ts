/**
 * Act 4 (Vibe) — onboarding mode picker. One entry per built-in mode
 * (`BUILTIN_MODE_LABELS` / `CONVERSATION_MODES`). Each "changes" line is grounded
 * in `DEFAULT_MODE_PROMPTS` (persona-vibe.test.ts).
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
  changes: string
}

export const ONBOARDING_PERSONAS: readonly PersonaVibe[] = [
  {
    id: 'general',
    label: 'General',
    vibe: 'The sharp generalist',
    changes: 'Every meeting, every topic: answers first, no padding.'
  },
  {
    id: 'meeting',
    label: 'Meeting',
    vibe: 'Keep the room honest',
    changes: 'Tracks decisions, owners, and the number that forces a call.'
  },
  {
    id: 'sales',
    label: 'Sales',
    vibe: 'Closer instincts',
    changes: 'Names the objection as it lands and pushes every call toward a concrete next step.'
  },
  {
    id: 'cold-call',
    label: 'Cold call',
    vibe: 'Open, then earn the next',
    changes: 'Earn the next 10 seconds, handle the objection, ask for a booked meeting.'
  },
  {
    id: 'interview',
    label: 'Interview',
    vibe: 'Your side of the table',
    changes: 'Writes the spoken answer in the first sentence, first person.'
  }
] as const

export function personaVibe(id: string): PersonaVibe {
  const key = foldedModeId(typeof id === 'string' ? id.trim() : '')
  return ONBOARDING_PERSONAS.find((p) => p.id === key) ?? ONBOARDING_PERSONAS[0]
}
