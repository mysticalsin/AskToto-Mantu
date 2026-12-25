import { useState } from 'react'
import { UserX } from 'lucide-react'
import { TextButton } from './ui'

type Stage = 'idle' | 'confirm' | 'working' | 'partial' | 'done'

/** In place of a record that is gone: what its erasure reported, otherwise the two ways a record goes. */
export function RecordGone({ told }: { told: string }): JSX.Element {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-[var(--color-hair-soft)] bg-white/[0.02] px-4 py-8 text-center text-[12px] text-[color:var(--color-ink-3)]">
      <p role="status">
        {told ||
          'This record no longer exists. It was merged into another one, or none of its meetings counts for it any more.'}
      </p>
    </div>
  )
}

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
  onTold,
  onDone,
  onError
}: {
  id: string
  name: string
  /** What the erasure reported, before the refresh: a finished one takes this record, and so this card, off the page. */
  onTold: (summary: string) => void
  /** The caller reports its own refresh failures and must not reject: erase() swallows a rejection. */
  onDone: () => Promise<void>
  onError: (msg: string | null) => void
}): JSX.Element | null {
  const [stage, setStage] = useState<Stage>('idle')
  const [summary, setSummary] = useState('')

  const erase = async (): Promise<void> => {
    setStage('working')
    onError(null)
    let r: Awaited<ReturnType<typeof window.toto.brainForgetPerson>>
    try {
      r = await window.toto.brainForgetPerson(id)
    } catch {
      onError('Could not forget this person.')
      setStage('confirm')
      return
    }
    if (!r.ok) {
      onError(r.error)
      setStage('confirm')
      return
    }
    const items = r.found ? r.counts.items + r.counts.entities : 0
    const unread = r.found ? (r.counts.unverifiable ?? 0) : 0
    const left = unread
      ? ` ${unread} saved ${unread === 1 ? 'copy' : 'copies'} could not be read and may still mention them.`
      : ''
    const told = !r.found
      ? 'Nothing to forget: this person is already gone.'
      : r.complete
        ? `Forgotten. ${items} ${items === 1 ? 'item' : 'items'} removed from the brain.${left}`
        : 'Part of the erasure could not finish. Nothing else was lost; try again.'
    setSummary(told)
    onTold(told)
    const partial = r.found && !r.complete
    setStage(partial ? 'partial' : 'done')
    try {
      await onDone()
    } catch {
      // The erasure result stands whatever the refresh does; the refresh reports its own failure.
    }
  }

  if (id === 'you') return null // the user's own list of promises is not a contact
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
