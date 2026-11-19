import { useEffect, useState, type KeyboardEvent } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { validateSpeakerName, type SpeakerScope } from '@shared/speaker-identity-ipc'
import { TextButton } from '../ui'
import { renameFailureNote, renameNote, SPEAKER_COPY } from './speaker-copy'

export interface SpeakerRenamePopoverProps {
  scope: SpeakerScope
  /** The label being renamed, as the transcript shows it. */
  from: string
  /** Closes the popover; the chip puts focus back on itself. */
  onClose: () => void
  /** The app accepted the rename: the screen applies it to the lines it shows. */
  onRenamed: (change: { from: string; to: string }) => void
}

type Phase = { kind: 'edit' } | { kind: 'busy' } | { kind: 'failed'; note: string } | { kind: 'done'; note: string }

/**
 * One click on a speaker label opens this: a name, suggestions from the invite, and a choice to remember the voice on
 * this computer. Nothing is sent until Save. Ticking "remember" shows the consent line, and the save-voiceprints
 * setting is switched on only when Save is pressed with the box ticked.
 */
export function SpeakerRenamePopover({ scope, from, onClose, onRenamed }: SpeakerRenamePopoverProps): JSX.Element {
  const [name, setName] = useState('')
  const [remember, setRemember] = useState(false)
  const [suggestions, setSuggestions] = useState<string[]>([])
  // Unknown until read; treated as already on so the consent line never flashes for a user who consented before.
  const [speakerSettings, setSpeakerSettings] = useState<PublicSettings['speakerId'] | null>(null)
  const [phase, setPhase] = useState<Phase>({ kind: 'edit' })

  useEffect(() => {
    let live = true
    void window.toto
      .getSpeakerSuggestions(scope)
      .then((found) => live && setSuggestions(found.names))
      .catch(() => undefined)
    void window.toto
      .getSettings()
      .then((settings) => live && setSpeakerSettings(settings.speakerId))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [scope])

  const clean = validateSpeakerName(name)
  const needsConsent = remember && speakerSettings !== null && !speakerSettings.saveVoiceprints
  const finished = phase.kind === 'done'

  const submit = async (): Promise<void> => {
    if (!clean || phase.kind === 'busy' || finished) return
    setPhase({ kind: 'busy' })
    try {
      if (needsConsent && speakerSettings) {
        await window.toto.setSettings({ speakerId: { ...speakerSettings, saveVoiceprints: true } })
      }
      const result = await window.toto.renameSpeaker({ scope, from, to: clean, remember })
      if (result.ok) {
        onRenamed({ from, to: clean })
        setPhase({ kind: 'done', note: renameNote(result) })
      } else {
        setPhase({ kind: 'failed', note: renameFailureNote(result) })
      }
    } catch {
      setPhase({ kind: 'failed', note: SPEAKER_COPY.failed })
    }
  }

  const onEscape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    onClose()
  }
  const onEnter = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    void submit()
  }

  return (
    <div
      role="dialog"
      aria-label={SPEAKER_COPY.popoverTitle}
      onKeyDown={onEscape}
      className="no-drag absolute left-0 top-full z-30 mt-1 flex w-64 flex-col gap-2 rounded-xl border border-white/15 bg-[var(--color-surface)] p-3 text-left text-[12px] font-normal normal-case tracking-normal text-[color:var(--color-ink)] shadow-2xl"
    >
      <div className="text-[12px] font-semibold">{SPEAKER_COPY.popoverTitle}</div>
      {finished ? (
        <>
          <div role="status" className="text-[12px] text-[color:var(--color-ink-2)]">
            {phase.note}
          </div>
          <div className="flex justify-end">
            <TextButton onClick={onClose}>{SPEAKER_COPY.close}</TextButton>
          </div>
        </>
      ) : (
        <>
          <input
            type="text"
            autoFocus
            value={name}
            maxLength={80}
            placeholder={SPEAKER_COPY.inputPlaceholder}
            aria-label={SPEAKER_COPY.inputLabel}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={onEnter}
            className="focus-ring w-full rounded-md border border-white/15 bg-white/[0.04] px-2 py-1 text-[12px] text-[color:var(--color-ink)] placeholder:text-[color:var(--color-ink-3)]"
          />
          {suggestions.length > 0 && (
            <div className="flex flex-col gap-1">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]">
                {SPEAKER_COPY.suggestionsHeader}
              </div>
              <div className="flex flex-wrap gap-1">
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => setName(suggestion)}
                    className="no-drag focus-ring rounded-full bg-white/[0.08] px-2 py-0.5 text-[11px] text-[color:var(--color-ink-2)] hover:bg-white/15 hover:text-[color:var(--color-ink)]"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          )}
          <label className="flex items-start gap-2 text-[11px] text-[color:var(--color-ink-2)]">
            <input
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
              className="mt-0.5"
            />
            {SPEAKER_COPY.rememberLabel}
          </label>
          {needsConsent && (
            <p className="text-[11px] leading-snug text-[color:var(--color-ink-3)]">{SPEAKER_COPY.consent}</p>
          )}
          {phase.kind === 'failed' && (
            <div role="alert" className="text-[11px] text-[var(--color-danger)]">
              {phase.note}
            </div>
          )}
          <div className="flex justify-end gap-1">
            <TextButton onClick={onClose}>{SPEAKER_COPY.cancel}</TextButton>
            <TextButton onClick={() => void submit()} disabled={!clean || phase.kind === 'busy'}>
              {phase.kind === 'busy' ? SPEAKER_COPY.saving : SPEAKER_COPY.save}
            </TextButton>
          </div>
        </>
      )}
    </div>
  )
}
