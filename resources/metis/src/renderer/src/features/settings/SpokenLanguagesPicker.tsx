import { LANGUAGE_OPTIONS } from '@shared/lang-id'
import { ASR_SPOKEN_LANGUAGES_MAX } from '@shared/asr-settings'
import { ManagedChip } from '../../ui/ManagedChip'

export function toggleSpokenLanguage(current: readonly string[], language: string): string[] {
  if (current.includes(language)) return current.filter((item) => item !== language)
  if (current.length >= ASR_SPOKEN_LANGUAGES_MAX) return [...current]
  return [...current, language]
}

export function SpokenLanguagesPicker(props: {
  settings: { asrSpokenLanguages: readonly string[]; managedKeys: readonly string[] }
  patch: (next: { asrSpokenLanguages: string[] }) => void
}): JSX.Element {
  const selected = props.settings.asrSpokenLanguages
  const managed = props.settings.managedKeys.includes('asrSpokenLanguages')
  const atCap = selected.length >= ASR_SPOKEN_LANGUAGES_MAX
  const extra = selected.filter((name) => !(LANGUAGE_OPTIONS as readonly string[]).includes(name))
  const options = [...extra, ...LANGUAGE_OPTIONS]
  return (
    <div className="flex flex-col gap-1.5 px-1 py-1">
      <div className="flex items-center gap-2 text-[13px] text-[color:var(--cl-foreground)]">
        <span id="spoken-languages-label">Languages you speak</span>
        <ManagedChip keys={[...props.settings.managedKeys]} k="asrSpokenLanguages" />
      </div>
      <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
        Empty means auto-detect may use any language. Pick up to {ASR_SPOKEN_LANGUAGES_MAX} so accented speech
        is not switched to a language you do not speak.
      </p>
      <div role="group" aria-labelledby="spoken-languages-label" className="flex flex-wrap gap-1">
        {options.map((language) => {
          const on = selected.includes(language)
          const disabled = managed || (atCap && !on)
          return (
            <button
              key={language}
              type="button"
              role="checkbox"
              aria-label={language}
              aria-checked={on}
              disabled={disabled}
              onClick={() => {
                if (disabled) return
                props.patch({ asrSpokenLanguages: toggleSpokenLanguage(selected, language) })
              }}
              className={
                'rounded-full border px-2 py-0.5 text-[11px] ' +
                (on
                  ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)] text-[color:var(--cl-foreground)]'
                  : 'border-[var(--cl-input)] text-[color:var(--cl-muted-foreground)]') +
                (disabled ? ' opacity-60' : '')
              }
            >
              {language}
            </button>
          )
        })}
      </div>
    </div>
  )
}
