import {
  CalendarDays,
  Check,
  Handshake,
  Headphones,
  MessageSquare,
  Phone,
  Presentation,
  TrendingUp,
  UserSearch,
  Users
} from 'lucide-react'
import type { ONBOARDING_PERSONAS, OnboardingPersonaId } from '../lib/persona-vibe'

const PERSONA_ICONS: Record<OnboardingPersonaId, typeof MessageSquare> = {
  general: MessageSquare,
  meeting: CalendarDays,
  sales: TrendingUp,
  recruiting: UserSearch,
  interview: Users,
  negotiation: Handshake,
  presentation: Presentation,
  support: Headphones,
  'cold-call': Phone
}

/** One persona choice. The chosen card carries a visible check beside its label; otherwise every card looks alike. */
export function OnboardingPersonaCard({
  persona,
  selected,
  onPick,
  choice = false
}: {
  persona: (typeof ONBOARDING_PERSONAS)[number]
  selected: boolean
  onPick: () => void
  /** First-run row: the label only. Vibe and changes stay in Settings. */
  choice?: boolean
}): JSX.Element {
  const Icon = PERSONA_ICONS[persona.id]
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onPick}
      className={'onboard-persona no-drag focus-ring' + (choice ? ' onboard-persona--choice' : '') + (selected ? ' is-selected' : '')}
    >
      {selected && <span key={persona.id} aria-hidden="true" className="persona-select-ring" />}
      <div className="flex items-center gap-1.5">
        <Icon size={13} className="text-[color:var(--color-ink)]" />
        <p className="onboard-persona-label">{persona.label}</p>
        {selected && (
          <Check
            data-persona-check=""
            size={15}
            strokeWidth={2.8}
            aria-hidden="true"
            className="ml-auto text-[color:var(--color-ink)]"
          />
        )}
      </div>
      {choice ? null : (
        <>
          <p className="onboard-persona-vibe">{persona.vibe}</p>
          <p className="onboard-persona-changes">{persona.changes}</p>
        </>
      )}
    </button>
  )
}
