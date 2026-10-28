import { Undo2, X } from 'lucide-react'
import { TextButton } from './ui'

/** The "Merged A into B. Undo" strip at the top of a record, shown only on the record the merge ended on. */
export function MergeBanner({
  merge,
  onUndo,
  onDismiss
}: {
  /** The merge to announce, or null when it does not belong on the record being shown (the caller decides). */
  merge: { fromLabel: string; intoLabel: string } | null | undefined
  onUndo?: () => void
  onDismiss?: () => void
}): JSX.Element | null {
  if (!merge) return null
  return (
    <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--color-hair-soft)] bg-[var(--color-accent-soft)] px-3 py-2 text-[12px] text-[color:var(--color-ink-2)]">
      <span>
        Merged {merge.fromLabel} into {merge.intoLabel}.
      </span>
      <span className="flex items-center gap-1">
        <TextButton icon={Undo2} onClick={onUndo}>
          Undo
        </TextButton>
        <TextButton icon={X} ariaLabel="Dismiss" onClick={onDismiss} />
      </span>
    </div>
  )
}
