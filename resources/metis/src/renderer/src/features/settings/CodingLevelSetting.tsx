import { Code2 } from 'lucide-react'
import { CODING_LEVELS, CODING_LEVEL_LABEL, DEFAULT_CODING_LEVEL, isCodingLevel } from '@shared/coding-level'
import type { PublicSettings } from '@shared/ipc'
import { Section } from '../../ui/Section'

/** Settings > AI "Your coding level": how much a code answer explains. One line in the Ask prompt; a question that
 *  makes the level obvious ("I'm new to coding") overrides it for that turn. */
export function CodingLevelSetting({
  settings,
  patch
}: {
  settings: Pick<PublicSettings, 'codingLevel'>
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const level = isCodingLevel(settings.codingLevel) ? settings.codingLevel : DEFAULT_CODING_LEVEL
  return (
    <Section title="Your coding level" icon={Code2}>
      <div role="radiogroup" aria-label="Your coding level" className="flex gap-1.5">
        {CODING_LEVELS.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={level === id}
            onClick={() => patch({ codingLevel: id })}
            className={[
              'no-drag cl-focus flex-1 rounded-[8px] border px-3 py-1.5 text-[12px]',
              level === id
                ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)] text-[color:var(--cl-primary)]'
                : 'border-[var(--cl-border)] bg-white/[0.02] text-[color:var(--cl-foreground)] hover:bg-white/[0.05]'
            ].join(' ')}
          >
            {CODING_LEVEL_LABEL[id]}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
        Beginner explains step by step. Expert gets the code and little else.
      </p>
    </Section>
  )
}
