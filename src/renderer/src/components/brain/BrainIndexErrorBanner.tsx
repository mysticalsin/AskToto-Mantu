import { useState } from 'react'
import { RotateCcw } from 'lucide-react'

export function isUndecryptableIndexError(message: string | null | undefined): boolean {
  if (!message) return false
  return /encrypted with a key this device doesn't have/i.test(message)
}

export function BrainIndexErrorBanner({
  error,
  busy,
  onRebuilt,
  onError,
  actionOnly = false
}: {
  error: string | null
  busy: boolean
  onRebuilt: () => void
  onError: (msg: string | null) => void
  actionOnly?: boolean
}): JSX.Element | null {
  const [rebuilding, setRebuilding] = useState(false)
  if (!error) return null
  const canPreserveRebuild = isUndecryptableIndexError(error)
  if (actionOnly && !canPreserveRebuild) return null

  const handleRebuild = async (): Promise<void> => {
    if (rebuilding || busy) return
    setRebuilding(true)
    try {
      const fn = (
        window as unknown as {
          toto?: { brainRebuildAll?: (opts?: { preserveUnreadable?: boolean }) => Promise<{ queued: number; error?: string }> }
        }
      ).toto?.brainRebuildAll
      if (typeof fn !== 'function') return
      const res = await fn({ preserveUnreadable: true })
      if (res?.error && res.error !== 'cancelled') {
        onError(res.error)
      } else if (!res?.error) {
        onError(null)
        onRebuilt()
      }
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setRebuilding(false)
    }
  }

  if (actionOnly) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={rebuilding || busy}
          onClick={() => void handleRebuild()}
          className="no-drag focus-ring inline-flex items-center gap-1.5 rounded-full border border-[var(--color-danger)]/40 bg-[var(--color-danger)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--color-ink)] hover:bg-[var(--color-danger)]/25 disabled:opacity-50"
        >
          <RotateCcw size={11} />
          {rebuilding ? 'Rebuilding…' : 'Preserve & Rebuild Index'}
        </button>
        <span className="text-[10px] text-[color:var(--color-ink-3)]">
          Keeps a backup copy in .brain-preserved/ and rebuilds from your saved meetings.
        </span>
      </div>
    )
  }

  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-xl border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3 py-2 text-[11px] text-[var(--color-danger)]"
    >
      <span>{error}</span>
      {canPreserveRebuild && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={rebuilding || busy}
            onClick={() => void handleRebuild()}
            className="no-drag focus-ring inline-flex items-center gap-1.5 rounded-full border border-[var(--color-danger)]/40 bg-[var(--color-danger)]/15 px-2.5 py-1 text-[11px] font-semibold text-[color:var(--color-ink)] hover:bg-[var(--color-danger)]/25 disabled:opacity-50"
          >
            <RotateCcw size={11} />
            {rebuilding ? 'Rebuilding…' : 'Preserve & Rebuild Index'}
          </button>
          <span className="text-[10px] text-[color:var(--color-ink-3)]">
            Keeps a backup copy in .brain-preserved/ and rebuilds from your saved meetings.
          </span>
        </div>
      )}
    </div>
  )
}
