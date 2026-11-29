import {
  GraduationCap,
  UserSearch,
  Users,
  TrendingUp,
  MessageSquare,
  Handshake,
  Presentation,
  Headset,
  PhoneCall,
  Sparkles
} from 'lucide-react'
import { BUILTIN_MODE_LABELS, type CustomMode } from '@shared/ipc'
import { ONBOARDING_MODE_CHOICES } from '../lib/persona-vibe'

const MODE_ICONS = {
  general: MessageSquare,
  meeting: Users,
  sales: TrendingUp,
  'cold-call': PhoneCall,
  interview: GraduationCap,
  recruiting: UserSearch,
  negotiation: Handshake,
  presentation: Presentation,
  support: Headset
} as const

const MODES: { id: string; label: string; icon: typeof Users }[] = ONBOARDING_MODE_CHOICES.map((id) => ({
  id,
  label: BUILTIN_MODE_LABELS[id],
  icon: MODE_ICONS[id]
}))

export function ModePicker({
  mode,
  onChange,
  customModes,
  size = 'md',
  disabled = false
}: {
  mode: string
  onChange: (m: string) => void
  customModes?: CustomMode[]
  size?: 'sm' | 'md'
  disabled?: boolean
}): JSX.Element {
  const pad = size === 'sm' ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-[12px]'
  return (
    <div className="no-drag scroll-thin flex max-w-[calc(100vw-24px)] flex-nowrap items-center gap-0.5 overflow-x-auto rounded-full bg-white/[0.05] p-0.5">
      {MODES.map((m) => {
        const active = m.id === mode
        return (
          <button
            key={m.id}
            type="button"
            aria-pressed={active}
            disabled={disabled}
            onClick={() => onChange(m.id)}
            className={[
              'focus-ring flex flex-none items-center gap-1.5 whitespace-nowrap rounded-full font-medium transition-colors duration-[var(--duration-hover)]',
              pad,
              active
                ? 'bg-[var(--color-accent)] text-white'
                : 'text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)]',
              disabled ? 'opacity-50 cursor-not-allowed' : ''
            ].join(' ')}
          >
            <m.icon size={13} className="shrink-0" />
            <span className="truncate">{m.label}</span>
          </button>
        )
      })}
      {customModes?.map((cm) => {
        const active = cm.id === mode
        return (
          <button
            key={cm.id}
            type="button"
            aria-pressed={active}
            disabled={disabled}
            onClick={() => onChange(cm.id)}
            className={[
              'focus-ring flex flex-none items-center gap-1.5 whitespace-nowrap rounded-full font-medium transition-colors duration-[var(--duration-hover)]',
              pad,
              active
                ? 'bg-[var(--color-accent)] text-white'
                : 'text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)]',
              disabled ? 'opacity-50 cursor-not-allowed' : ''
            ].join(' ')}
          >
            <Sparkles size={13} className="shrink-0" />
            <span className="max-w-[110px] truncate">{cm.label}</span>
          </button>
        )
      })}
    </div>
  )
}
