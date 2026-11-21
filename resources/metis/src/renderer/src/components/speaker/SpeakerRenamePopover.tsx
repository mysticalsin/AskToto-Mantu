import { useEffect, useState, type KeyboardEvent } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { validateSpeakerName, type SpeakerScope } from '@shared/speaker-identity-ipc'
import { TextButton } from '../ui'
import { renameFailureNote, renameNote, SPEAKER_COPY } from './speaker-copy'

export interface SpeakerRenamePopoverProps {
  scope: SpeakerScope
  /** The label being renamed, as the transcript shows it. */
  from: string
  /** A room voice heard on the microphone: offer This is me. */
  mic?: boolean
  /** The owner's own line: offer Not me and nothing else. */
  owner?: boolean
  /** Closes the popover; the chip puts focus back on itself. */
  onClose: () => void
  /** The app accepted the rename: the screen applies it to the lines it shows. */
  onRenamed: (change: { from: string; to: string }) => void
  /** This is me or Not me was accepted. */
  onRelabel?: (relabel: Record<string, string>) => void
}

/**
 * A managed lock that holds saving off beats the tick everywhere. A saved meeting has voice data only while Save
 * voiceprints is on, so with it off there is nothing to remember there either.
 */
function rememberOffReason(scope: SpeakerScope, settings: PublicSettings): 'saved-needs-saving' | 'locked' | null {
  if (settings.speakerId.saveVoiceprints) return null
  if (settings.managedKeys?.includes('speakerId')) return 'locked'
  return scope.kind === 'saved' ? 'saved-needs-saving' : null
}

type Phase = { kind: 'edit' } | { kind: 'busy' } | { kind: 'failed'; note: string } | { kind: 'done'; note: string }

/**
 * One click on a speaker label opens this: a name, suggestions from the invite, and a choice to remember the voice on
 * this computer. Nothing is sent until Save. Ticking "remember" shows the consent line: it saves this one voice and
 * never changes the save-voiceprints setting. The box is hidden when a managed lock holds saving off, and in a saved
 * meeting while saving is off (its voice data exists only while saving is on).
 */
export function SpeakerRenamePopover({
  scope,
  from,
  mic = false,
  owner = false,
  onClose,
  onRenamed,
  onRelabel
}: SpeakerRenamePopoverProps): JSX.Element {
  const [name, setName] = useState('')
  const [remember, setRemember] = useState(false)
  const [suggestions, setSuggestions] = useState<string[]>([])
  // Why remembering is unavailable here, once the settings are read; until then the tick shows and main decides.
  const [rememberOff, setRememberOff] = useState<'saved-needs-saving' | 'locked' | null>(null)
  const [phase, setPhase] = useState<Phase>({ kind: 'edit' })

  useEffect(() => {
    let live = true
    void window.toto
      .getSpeakerSuggestions(scope)
      .then((found) => live && setSuggestions(found.names))
      .catch(() => undefined)
    void window.toto
      .getSettings()
      .then((settings) => live && setRememberOff(rememberOffReason(scope, settings)))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [scope])

  const clean = validateSpeakerName(name)
  const finished = phase.kind === 'done'

  const submit = async (): Promise<void> => {
    if (!clean || phase.kind === 'busy' || finished) return
    setPhase({ kind: 'busy' })
    try {
      const result = await window.toto.renameSpeaker({ scope, from, to: clean, remember: remember && !rememberOff })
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

  const claim = async (kind: 'me' | 'not'): Promise<void> => {
    if (phase.kind === 'busy' || finished) return
    setPhase({ kind: 'busy' })
    try {
      const result =
        kind === 'me'
          ? await window.toto.speakerThisIsMe({ scope, label: from })
          : await window.toto.speakerNotMe({ scope })
      if (result.ok) {
        onRelabel?.(result.relabel)
        setPhase({ kind: 'done', note: kind === 'me' ? SPEAKER_COPY.thisIsMeDone : SPEAKER_COPY.notMeDone })
      } else {
        setPhase({ kind: 'failed', note: renameFailureNote(result) })
      }
    } catch {
      setPhase({ kind: 'failed', note: SPEAKER_COPY.failed })
    }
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
      ) : owner ? (
        <>
          {phase.kind === 'failed' && (
            <div role="alert" className="text-[11px] text-[var(--color-danger)]">
              {phase.note}
            </div>
          )}
          <div className="flex justify-end gap-1">
            <TextButton onClick={onClose}>{SPEAKER_COPY.cancel}</TextButton>
            <TextButton onClick={() => void claim('not')} disabled={phase.kind === 'busy'}>
              {SPEAKER_COPY.notMe}
            </TextButton>
          </div>
        </>
      ) : (
        <>
          {mic && (
            <div className="flex justify-start">
              <TextButton onClick={() => void claim('me')}>{SPEAKER_COPY.thisIsMe}</TextButton>
            </div>
          )}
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
          {rememberOff ? (
            <p className="text-[11px] leading-snug text-[color:var(--color-ink-3)]">
              {rememberOff === 'locked' ? SPEAKER_COPY.savingLocked : SPEAKER_COPY.savedNeedsSaving}
            </p>
          ) : (
            <label className="flex items-start gap-2 text-[11px] text-[color:var(--color-ink-2)]">
              <input
                type="checkbox"
                checked={remember}
                onChange={(event) => setRemember(event.target.checked)}
                className="mt-0.5"
              />
              {SPEAKER_COPY.rememberLabel}
            </label>
          )}
          {remember && !rememberOff && (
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
