import { useId } from 'react'
import { Languages } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { LANGUAGE_OPTIONS } from '@shared/lang-id'
import { Section } from '../../ui/Section'
import { ManagedChip } from '../../ui/ManagedChip'
import { ctl } from '../../ui/ctl'
import { LiveTranslationRow } from './LiveTranslationRow'
import { summaryLanguageLine } from './language-copy'

type LanguageKey = 'asrLanguage' | 'outputLanguage' | 'summaryLanguage'

/** One language choice: a title, one visible line of help, and a select named by the title. */
function LanguageSelect({
  settings,
  patch,
  k,
  title,
  help,
  autoLabel,
  children
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => unknown
  k: LanguageKey
  title: string
  help: string
  autoLabel: string
  children?: JSX.Element
}): JSX.Element {
  const titleId = useId()
  const helpId = useId()
  const managed = settings.managedKeys.includes(k)
  return (
    <div className="flex flex-col gap-1 px-1 py-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
      <span className="flex items-center gap-2 text-[13px] text-[color:var(--cl-foreground)]">
        <span id={titleId}>{title}</span> <ManagedChip keys={settings.managedKeys} k={k} />
      </span>
      <span id={helpId}>{help}</span>
      <select
        aria-labelledby={titleId}
        aria-describedby={helpId}
        value={settings[k]}
        onChange={(e) => {
          const next: Partial<Pick<PublicSettings, LanguageKey>> = {}
          next[k] = e.target.value
          patch(next)
        }}
        disabled={managed}
        className={'w-full ' + ctl}
      >
        <option value="auto">{autoLabel}</option>
        {LANGUAGE_OPTIONS.map((l) => (
          <option key={l} value={l}>
            {l}
          </option>
        ))}
      </select>
      {children}
    </div>
  )
}

/**
 * Settings, Language (specs/006-settings-focus, DESIGN.md 4.2): what you speak and what Métis writes, in one place.
 * The keys and stored values are unchanged; the summary line follows the same chain as the prompt builder.
 */
export function LanguageSettings({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => unknown
}): JSX.Element {
  return (
    <Section title="Language" icon={Languages}>
      <LanguageSelect
        settings={settings}
        patch={patch}
        k="asrLanguage"
        title="Language spoken in your meetings"
        help="Leave on Detect automatically if your meetings mix languages. The default speech engine always detects the language itself. Changes apply at once, even during a meeting."
        autoLabel="Detect automatically"
      />
      <LanguageSelect
        settings={settings}
        patch={patch}
        k="outputLanguage"
        title="Write answers in"
        help="For answers to typed questions, screen questions and quick actions. Live reply suggestions always use the language of the person speaking."
        autoLabel="The language of the conversation"
      />
      <LanguageSelect
        settings={settings}
        patch={patch}
        k="summaryLanguage"
        title="Write meeting summaries in"
        help="For the summary saved after each meeting."
        autoLabel="Same as answers"
      >
        <p role="status" className="m-0 mt-0.5 text-[12px] font-medium text-[color:var(--cl-foreground)]">
          {summaryLanguageLine(settings.summaryLanguage, settings.outputLanguage)}
        </p>
      </LanguageSelect>
      <LiveTranslationRow settings={settings} patch={patch} />
    </Section>
  )
}
