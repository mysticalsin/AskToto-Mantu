import { MessageSquareQuote } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { INTERRUPTION_MODES, type InterruptionMode } from '@shared/proactive-settings'
import { useAudioDeviceCounts } from '../../components/CaptureRightRow'
import { Section } from '../../ui/Section'
import { ManagedChip } from '../../ui/ManagedChip'
import { ctl } from '../../ui/ctl'

/** What the person is told: behavior per mode, not intensity. Kept in one place so it is reviewed together. */
export const PROACTIVE_CONTROLS_COPY = {
  title: 'When to answer',
  label: 'Automatic cards',
  modes: {
    manual: {
      label: 'Only when I ask',
      desc: 'No automatic cards. Métis answers only when you ask.'
    },
    questions: {
      label: 'When someone asks a question',
      desc: 'Answers questions automatically, up to 6 per 10 minutes, and skips repeats.'
    }
  } satisfies Record<InterruptionMode, { label: string; desc: string }>
} as const

/** A question in the room needs a microphone. "Only when I ask" stays available. */
export function questionsChoiceDisabled(noMic: boolean): boolean {
  return noMic
}

/**
 * The menu cannot offer a room question without a microphone. While that choice is hidden, the menu
 * must not be used: picking the stand-in would save "Only when I ask" over the choice that is waiting.
 */
export function automaticCardsSelectDisabled(input: { locked: boolean; noMic: boolean }): boolean {
  return input.locked || input.noMic
}

/** The choice the page shows. A saved room question stays saved, and the page shows the choice that can run. */
export function shownInterruptionMode(mode: InterruptionMode, noMic: boolean): InterruptionMode {
  if (noMic && mode === 'questions') return 'manual'
  return mode
}

/** The line under Automatic cards. A mode that cannot run says why, instead of promising cards. */
export function automaticCardsNote(input: {
  mode: InterruptionMode
  noMic: boolean | null
  canAnswer: boolean
}): string {
  if (input.mode === 'questions' && input.noMic == null) {
    return 'Checking whether a microphone is connected.'
  }
  if (input.mode === 'questions' && input.noMic) {
    return `No microphone was found, so a question in the room cannot start a card. The menu shows ${PROACTIVE_CONTROLS_COPY.modes.manual.label} until a microphone is connected.`
  }
  if (input.mode === 'questions' && !input.canAnswer) {
    return 'No AI is connected, so automatic cards stay off.'
  }
  return PROACTIVE_CONTROLS_COPY.modes[input.mode].desc
}

export function ProactiveControlsSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}) {
  const locked = settings.managedKeys.includes('interruptionMode')
  const audioDevices = useAudioDeviceCounts()
  const noMic: boolean | null = audioDevices == null ? null : audioDevices.input === 0
  const questionBlocked = noMic !== false
  const canAnswer = !!(settings.providerReady || settings.localFallbackReady || settings.localSuggestReady)
  const note = automaticCardsNote({ mode: settings.interruptionMode, noMic, canAnswer })
  return (
    <Section title={PROACTIVE_CONTROLS_COPY.title} icon={MessageSquareQuote}>
      <label className="flex flex-col gap-1 px-1 py-2 text-[12px] text-[color:var(--cl-muted-foreground)]">
        <span className="flex items-center gap-2 text-[13px] text-[color:var(--cl-foreground)]">
          {PROACTIVE_CONTROLS_COPY.label} <ManagedChip keys={settings.managedKeys} k="interruptionMode" />
        </span>
        <span id="automatic-cards-note">{note}</span>
        <select
          value={shownInterruptionMode(settings.interruptionMode, questionBlocked)}
          aria-describedby="automatic-cards-note"
          onChange={(e) => {
            if (automaticCardsSelectDisabled({ locked, noMic: questionBlocked })) return
            const next = e.target.value as InterruptionMode
            if (next === 'questions' && questionsChoiceDisabled(questionBlocked)) return
            patch({ interruptionMode: next })
          }}
          disabled={automaticCardsSelectDisabled({ locked, noMic: questionBlocked })}
          className={'w-full disabled:cursor-not-allowed disabled:opacity-60 ' + ctl}
        >
          {INTERRUPTION_MODES.filter((mode) => !(mode === 'questions' && questionsChoiceDisabled(questionBlocked))).map((mode) => (
            <option key={mode} value={mode}>
              {PROACTIVE_CONTROLS_COPY.modes[mode].label}
            </option>
          ))}
        </select>
      </label>
    </Section>
  )
}
