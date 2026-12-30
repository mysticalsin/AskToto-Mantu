import { useState } from 'react'
import { savedLinesChanged } from './useReviewLines'

/** A speaker's label in a saved meeting. Click it to rename every line of that speaker in the file. */
export function SpeakerLabel({ file, label }: { file?: string | null; label: string }): JSX.Element {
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
    const result = await renameSavedSpeaker(file, label, to)
    setFailed(result.ok ? null : (result.error ?? 'Could not rename.'))
    if (result.ok) setEditing(false)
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
  if (result.ok) savedLinesChanged.notify()
  return result
}
