/** AudioVocab.tsx — the vocabulary corrections editor and its suggestions, moved out of AudioTab (size cap). */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { TextButton } from '../../components/ui'
import {
  parseAsrCorrections,
  sameAsrCorrections,
  serializeAsrCorrections,
  splitAsrCorrections,
  suggestedAsrNames,
  vocabSuggestionEmptyCopy
} from '../../lib/asr-corrections'

type AsrCorrection = PublicSettings['asrCorrections'][number]

/**
 * Keeps in-progress typing intact while lossy correction parsing round-trips through settings. A pair over 80
 * characters on a side is refused by the settings schema; it stays in the box with a line under the field
 * instead of main dropping the whole list.
 */
export function VocabCorrectionsTextarea({
  corrections,
  onCommit,
  disabled,
  placeholder,
  className
}: {
  corrections: AsrCorrection[]
  onCommit: (next: AsrCorrection[]) => void
  disabled?: boolean
  placeholder?: string
  className?: string
}): JSX.Element {
  const [local, setLocal] = useState(() => serializeAsrCorrections(corrections))
  const lastCommitted = useRef(corrections)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!sameAsrCorrections(corrections, lastCommitted.current)) {
      lastCommitted.current = corrections
      setLocal(serializeAsrCorrections(corrections))
    }
  }, [corrections])

  const commit = (raw: string): void => {
    const parsed = parseAsrCorrections(raw)
    lastCommitted.current = parsed
    onCommit(parsed)
  }
  const onChange = (v: string): void => {
    setLocal(v)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => commit(v), 350)
  }
  const onBlur = (): void => {
    if (timer.current) clearTimeout(timer.current)
    commit(local)
  }

  const overLong = splitAsrCorrections(local).overLong

  return (
    <>
      <textarea
        value={local}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        rows={3}
        className={className}
      />
      {overLong.length > 0 && (
        <span role="alert" className="text-[11px] text-[color:var(--cl-destructive)]">
          {overLong.length === 1
            ? `Line ${overLong[0]} is over 80 characters on one side and is not saved.`
            : `Lines ${overLong.join(', ')} are over 80 characters on one side and are not saved.`}
        </span>
      )}
    </>
  )
}
/**
 * "Suggest names" — one-click seeding of the vocabulary-corrections list from the
 * brain's known people/account names (brain:entityNames). Fetches lazily on first click (not on every
 * Settings open), then shows names not already covered by an existing correction (same `from`, folded to
 * lowercase) or already present byte-identical as a correction's `to`. Clicking a chip appends
 * `<lowercased name> => <Canonical Name>`, respecting the same 100-entry cap the textarea itself enforces.
 * Chips are also limited to names that fit the 80-character pair rule, so every chip can be saved.
 */
export function VocabSuggestions({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const [names, setNames] = useState<string[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [savedMeetings, setSavedMeetings] = useState<number | null>(null)
  const locked = settings.managedKeys.includes('asrCorrections')
  useEffect(() => {
    let alive = true
    const read = typeof window === 'undefined' ? undefined : window.toto?.recallList
    if (typeof read !== 'function') return
    void Promise.resolve(read())
      .then((list) => {
        if (alive) setSavedMeetings(Array.isArray(list) ? list.length : null)
      })
      .catch(() => {
        if (alive) setSavedMeetings(null)
      })
    return () => {
      alive = false
    }
  }, [])

  const load = useCallback((): void => {
    setLoading(true)
    void window.toto
      .brainEntityNames()
      .then((r) => setNames(r.names))
      .catch(() => setNames([]))
      .finally(() => setLoading(false))
  }, [])

  if (names === null) {
    if (savedMeetings == null) {
      return (
        <div className="mt-0.5 text-[11px] text-[color:var(--cl-muted-foreground)]">
          Checking whether any meeting is saved.
        </div>
      )
    }
    if (savedMeetings === 0) {
      return (
        <div className="mt-0.5 text-[11px] text-[color:var(--cl-muted-foreground)]">
          {vocabSuggestionEmptyCopy(0)}
        </div>
      )
    }
    return (
      <div className="mt-0.5">
        <TextButton onClick={load} disabled={loading || locked}>
          {loading ? 'Looking…' : 'Suggest names'}
        </TextButton>
      </div>
    )
  }

  const suggestions = suggestedAsrNames(names, settings.asrCorrections)
  const atCap = settings.asrCorrections.length >= 100

  if (suggestions.length === 0) {
    return (
      <div className="mt-0.5 text-[11px] text-[color:var(--cl-muted-foreground)]">
        {vocabSuggestionEmptyCopy(names.length)}
      </div>
    )
  }

  return (
    <div className="mt-1 flex flex-wrap gap-1.5">
      {suggestions.slice(0, 20).map((name) => (
        <button
          key={name}
          type="button"
          disabled={locked || atCap}
          title={`Add "${name.toLowerCase()} => ${name}"`}
          onClick={() =>
            patch({
              asrCorrections: [...settings.asrCorrections, { from: name.toLowerCase(), to: name }].slice(0, 100)
            })
          }
          className="no-drag focus-ring rounded-full border border-[var(--cl-border)] bg-white/[0.04] px-2 py-0.5 text-[11px] text-[color:var(--cl-foreground)] hover:bg-white/[0.09] disabled:opacity-40"
        >
          + {name}
        </button>
      ))}
    </div>
  )
}
/** Seat Soniox API key for cloud STT (optional; Nova is the default transcript source). */
