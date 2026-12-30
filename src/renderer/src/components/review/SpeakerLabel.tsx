import { useState } from 'react'
import { RenameSpeakerPayloadSchema } from '@shared/speaker-rename'
import { useConfirm } from '../../ui/confirm-context'
import { mergeSpeakersConfirmation } from './review-confirmations'
import { savedLinesChanged, speakerRenamed } from './useReviewLines'

type Renamed = { ok: boolean; error?: string }

/**
 * Renames a speaker of a saved meeting. A name another voice already has is asked about first, typed or clicked,
 * because the two become one voice. Null when the person says no.
 */
export function useSavedSpeakerRename(
  file: string | null | undefined,
  names: () => readonly string[]
): (from: string, to: string) => Promise<Renamed | null> {
  const askToConfirm = useConfirm()
  return async (from, to) => {
    // Compared as the file will hold it.
    const typed = RenameSpeakerPayloadSchema.shape.to.safeParse(to).data ?? to
    const other = names().find((name) => name !== from && name.toLowerCase() === typed.toLowerCase())
    if (other && !(await askToConfirm(mergeSpeakersConfirmation(from, other)))) return null
    return renameSavedSpeaker(file ?? '', from, other ?? to)
  }
}

/** A speaker's label in a saved meeting. Click it to rename every line of that speaker in the file. */
export function SpeakerLabel({
  file,
  label,
  onRename
}: {
  file?: string | null
  label: string
  onRename: (from: string, to: string) => Promise<Renamed | null>
}): JSX.Element {
  const [editing, setEditing] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  if (!file) return <>{label}</>
  if (!editing)
    return (
      <button
        type="button"
        className="no-drag focus-ring cursor-text rounded uppercase hover:underline"
        aria-label={`Rename speaker ${label}`}
        onClick={() => setEditing(true)}
      >
        {label}
      </button>
    )
  const rename = async (to: string): Promise<void> => {
    if (!to.trim() || to.trim() === label) return setEditing(false)
    const result = await onRename(label, to)
    if (!result) return setEditing(false)
    setFailed(result.ok ? null : (result.error ?? 'Could not rename.'))
    // Opened again on a failure: a question on the way takes the focus, which closes the box.
    setEditing(!result.ok)
  }
  return (
    <span className="inline-flex items-center gap-1 normal-case">
      <input
        autoFocus
        // The old name is selected, so typing replaces it.
        onFocus={(event) => event.currentTarget.select()}
        defaultValue={label}
        maxLength={80}
        aria-label={`New name for ${label}`}
        className="no-drag focus-ring w-28 rounded bg-white/[0.08] px-1 text-[11px]"
        onKeyDown={(event) => {
          if (event.key === 'Enter') void rename(event.currentTarget.value)
          if (event.key === 'Escape') {
            event.stopPropagation()
            setEditing(false)
          }
        }}
        onBlur={() => setEditing(false)}
      />
      {failed ? <span className="text-[var(--color-danger)]">{failed}</span> : null}
    </span>
  )
}

/** Renames in the saved file, then has the Review read it again. */
export async function renameSavedSpeaker(
  file: string,
  from: string,
  to: string
): Promise<{ ok: boolean; error?: string }> {
  const name = file.split(/[\\/]/).pop() ?? file
  const result = await window.toto
    .renameSavedSpeaker(name, from, to)
    .catch(() => ({ ok: false, error: 'Could not rename.' }))
  if (result.ok) {
    savedLinesChanged.notify()
    // As the file writes it.
    const written = RenameSpeakerPayloadSchema.shape.to.safeParse(to).data ?? to
    for (const listener of speakerRenamed) listener(name, from, written)
  }
  return result
}
