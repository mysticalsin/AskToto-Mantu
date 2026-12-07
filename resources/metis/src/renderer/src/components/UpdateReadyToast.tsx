import { Suspense, lazy, useEffect, useState } from 'react'
import { Download, X, ChevronDown } from 'lucide-react'
import { UPDATE_DEFERRED_COPY } from '@shared/update-lifecycle'

// MQA-270 (B2): lazy, because a static import here dragged streamdown + shiki/core + parse5 + marked +
// micromark into the BOOT chunk — this toast is imported statically by App.tsx, so the overlay paid
// 592 kB (63% of its entry) at launch for markdown that renders only after an update has downloaded AND
// the user clicked "What's new". Measured: entry 944.85 kB -> 352.57 kB with this one change. The
// Suspense boundary is required — same React #426 hazard App.tsx documents for its own lazy views.
const Markdown = lazy(() => import('./Markdown').then((m) => ({ default: m.Markdown })))

export interface UpdateReadyToastProps {
  open: boolean
  /** True when an update has been announced and is waiting for the user to download. */
  available?: boolean
  version?: string
  /** Release notes (the GitHub release body, markdown), shown in the "What's new" panel. */
  notes?: string
  /** 0-100 while the update is downloading (before it is ready); undefined once ready. */
  percent?: number
  onDownload?: () => void
  onRestart: () => void
  onDismiss: () => void
}

export function UpdateReadyToast({
  open,
  available,
  version,
  notes,
  percent,
  onDownload,
  onRestart,
  onDismiss
}: UpdateReadyToastProps): JSX.Element | null {
  const [showNotes, setShowNotes] = useState(false)
  // G86: Install and relaunch waits while a meeting, dictation or task is running; say so instead of doing nothing.
  const [deferred, setDeferred] = useState(false)
  useEffect(() => {
    const read = (s: { phase: string }): void => setDeferred(s.phase === 'install-deferred')
    void window.toto.getUpdateState().then(read)
    return window.toto.onUpdateState(read)
  }, [])
  if (!open) return null
  const trimmed = notes?.trim()
  // While downloading (not available, no ready version yet, progress present) show a progress state;
  // the ready state (Restart + What's new) takes over when update-downloaded lands.
  const downloading = !available && version == null && percent != null
  const pct = Math.max(0, Math.min(100, Math.round(percent ?? 0)))

  if (available) {
    return (
      <div role="status" aria-live="polite" className="fade-up glass-strong rounded-[14px] px-3.5 py-2.5">
        <div className="flex items-center gap-3">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-soft)]">
            <Download size={14} className="text-[var(--color-accent-2)]" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium text-[color:var(--color-ink)]">
              Update available{version ? ` · v${version}` : ''}
            </div>
            <div className="flex items-center gap-1.5 text-[11px] leading-snug text-[color:var(--color-ink-2)]">
              <span className="truncate">Download now and restart whenever you are ready.</span>
              {trimmed && (
                <button
                  type="button"
                  onClick={() => setShowNotes((v) => !v)}
                  aria-expanded={showNotes}
                  className="no-drag focus-ring inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 font-medium text-[color:var(--color-accent-2)] hover:bg-white/10"
                >
                  What&apos;s new
                  <ChevronDown size={11} className={showNotes ? 'rotate-180' : ''} />
                </button>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {onDownload && (
              <button
                type="button"
                onClick={onDownload}
                className="no-drag focus-ring h-[30px] shrink-0 rounded-full border border-white/10 bg-[var(--color-accent)] px-3.5 text-[12px] font-semibold text-white shadow-[0_2px_12px_var(--color-accent-glow)] transition-[filter] duration-[var(--duration-hover)] hover:brightness-110"
              >
                Download update
              </button>
            )}
            <button
              type="button"
              onClick={onDismiss}
              className="no-drag focus-ring grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
              aria-label="Dismiss"
            >
              <X size={14} />
            </button>
          </div>
        </div>
        {trimmed && showNotes && (
          <div className="scroll-thin mt-2 max-h-52 overflow-y-auto rounded-[10px] border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px] leading-relaxed text-[color:var(--color-ink-2)]">
            <Suspense fallback={null}>
              <Markdown>{trimmed}</Markdown>
            </Suspense>
          </div>
        )}
      </div>
    )
  }

  if (downloading) {
    return (
      <div role="status" aria-live="polite" className="fade-up glass-strong rounded-[14px] px-3.5 py-2.5">
        <div className="flex items-center gap-3">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-soft)]">
            <Download size={14} className="text-[var(--color-accent-2)]" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium text-[color:var(--color-ink)]">Downloading update… {pct}%</div>
            <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-[var(--color-accent)] transition-[width] duration-200"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="no-drag focus-ring grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
            aria-label="Dismiss"
          >
            <X size={14} />
          </button>
        </div>
      </div>
    )
  }

  return (
    <div role="alert" aria-live="polite" className="fade-up glass-strong rounded-[14px] px-3.5 py-2.5">
      <div className="flex items-center gap-3">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-soft)]">
          <Download size={14} className="text-[var(--color-accent-2)]" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium text-[color:var(--color-ink)]">
            Update ready{version ? ` · v${version}` : ''}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] leading-snug text-[color:var(--color-ink-2)]">
            <span className="truncate">
              {deferred ? UPDATE_DEFERRED_COPY : 'Your meetings are kept. Restart when you are ready.'}
            </span>
            {trimmed && (
              <button
                type="button"
                onClick={() => setShowNotes((v) => !v)}
                aria-expanded={showNotes}
                className="no-drag focus-ring inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 font-medium text-[color:var(--color-accent-2)] hover:bg-white/10"
              >
                What&apos;s new
                <ChevronDown size={11} className={showNotes ? 'rotate-180' : ''} />
              </button>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onRestart}
            className="no-drag focus-ring h-[30px] shrink-0 rounded-full border border-white/10 bg-[var(--color-accent)] px-3.5 text-[12px] font-semibold text-white shadow-[0_2px_12px_var(--color-accent-glow)] transition-[filter] duration-[var(--duration-hover)] hover:brightness-110"
          >
            Install and relaunch
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className="no-drag focus-ring grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
            aria-label="Dismiss"
          >
            <X size={14} />
          </button>
        </div>
      </div>
      {trimmed && showNotes && (
        <div className="scroll-thin mt-2 max-h-52 overflow-y-auto rounded-[10px] border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px] leading-relaxed text-[color:var(--color-ink-2)]">
          <Suspense fallback={null}>
            <Markdown>{trimmed}</Markdown>
          </Suspense>
        </div>
      )}
    </div>
  )
}
