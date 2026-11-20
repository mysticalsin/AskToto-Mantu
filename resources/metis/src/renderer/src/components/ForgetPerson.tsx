import { useState } from 'react'
import { UserX } from 'lucide-react'
import { TextButton } from './ui'

type Stage = 'idle' | 'confirm' | 'working' | 'partial' | 'done'

/**
 * "Forget this person": a data-subject erasure. Two steps (ask, then confirm in words), because it cannot be undone.
 * The wording says exactly what goes and what stays: the person disappears from every record, quote, promise and
 * correction the brain derived, and a hashed note keeps them from being added again; the saved transcripts are the
 * user's own and stay until a meeting is deleted.
 * A partial result (main kept the entity so the erasure can be run again) is not final: the dialog stays with a Try
 * again button.
 */
export function ForgetPerson({
  id,
  name,
  onDone,
  onError
}: {
  id: string
  name: string
  onDone: () => Promise<void>
  onError: (msg: string | null) => void
}): JSX.Element {
  const [stage, setStage] = useState<Stage>('idle')
  const [summary, setSummary] = useState('')

  const erase = async (): Promise<void> => {
    setStage('working')
    onError(null)
    try {
      const r = await window.toto.brainForgetPerson(id)
      if (!r.ok) {
        onError(r.error)
        setStage('confirm')
        return
      }
      const items = r.found ? r.counts.items + r.counts.entities : 0
      setSummary(
        !r.found
          ? 'Nothing to forget: this person is already gone.'
          : r.complete
            ? `Forgotten. ${items} ${items === 1 ? 'item' : 'items'} removed from the brain.`
            : 'Part of the erasure could not finish. Nothing else was lost; try again.'
      )
      const partial = r.found && !r.complete
      setStage(partial ? 'partial' : 'done')
      // The erasure result is already decided. A failing refresh must not offer the confirm step again.
      try {
        await onDone()
      } catch {
        onError(
          partial
            ? 'Part of the erasure could not finish, but this page could not refresh. Reopen it.'
            : 'Forgotten, but this page could not refresh. Reopen it.'
        )
      }
    } catch {
      onError('Could not forget this person.')
      setStage('confirm')
    }
  }

  if (stage === 'done')
    return (
      <p role="status" className="text-[12px] text-[color:var(--color-ink-3)]">
        {summary}
      </p>
    )
  if (stage === 'idle')
    return (
      <div className="flex">
        <TextButton icon={UserX} onClick={() => setStage('confirm')}>
          Forget this person
        </TextButton>
      </div>
    )
  return (
    <div
      role="alertdialog"
      aria-label="Forget this person"
      className="flex flex-col gap-2 rounded-xl border border-[var(--color-danger)]/40 bg-black/20 px-3 py-3 text-[12px] text-[color:var(--color-ink-2)]"
    >
      <p>
        Forget <strong>{name}</strong>? This removes them from every person, account and deal, from quotes, promises,
        call analysis and recruiting notes, and from your saved corrections. Métis will not add them again. Your saved
        transcripts are not changed. This cannot be undone.
      </p>
      {stage === 'partial' && (
        <p role="status" className="text-[12px] text-[color:var(--color-ink-3)]">
          {summary}
        </p>
      )}
      <div className="flex items-center gap-1">
        <TextButton icon={UserX} onClick={() => void erase()} disabled={stage === 'working'}>
          {stage === 'working' ? 'Forgetting…' : stage === 'partial' ? 'Try again' : 'Forget permanently'}
        </TextButton>
        <TextButton onClick={() => setStage('idle')} disabled={stage === 'working'}>
          Cancel
        </TextButton>
      </div>
    </div>
  )
}
