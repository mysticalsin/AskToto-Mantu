/**
 * Settings -> Meetings card for read-only, idempotent import of existing local history:
 * Zoom local recordings, transcript/audio folders, and external dictation archives (flow.sqlite, JSON, CSV).
 */
import { useState } from 'react'
import { AlertCircle, CircleCheck, Database, FolderOpen, History, Loader2, Video } from 'lucide-react'

export type ImportSourceKind = 'zoom' | 'folder' | 'dictation-archive'

export interface ExternalImportOutcome {
  ok: boolean
  cancelled?: boolean
  imported: number
  skipped: number
  empty?: number
  untranscribed?: number
  audioImportBlocked?: boolean
  failed?: number
  expired?: number
  scanned: number
  /** One entry per file or folder that could not be read. */
  errors?: string[]
  error?: string
}

export interface ExternalImportBridge {
  runZoom(): Promise<ExternalImportOutcome>
  runFolder(): Promise<ExternalImportOutcome>
  runDictationArchive(): Promise<ExternalImportOutcome>
}

export interface ImportHistoryCardProps {
  /** Optional bridge override for tests or explicit wiring; defaults to window.toto.externalImport. */
  api?: ExternalImportBridge
  /** Optional initial busy state for pure view rendering. */
  initialBusy?: ImportSourceKind | null
  /** Optional initial outcome for pure view rendering. */
  initialOutcome?: { source: ImportSourceKind; result: ExternalImportOutcome } | null
}

const SOURCE_LABELS: Record<ImportSourceKind, string> = {
  zoom: 'Zoom local recordings',
  folder: 'Transcript/audio folder',
  'dictation-archive': 'External dictation archive'
}

function resolveBridge(propApi?: ExternalImportBridge): ExternalImportBridge | null {
  if (propApi) return propApi
  if (typeof window === 'undefined') return null
  const toto = (window as unknown as { toto?: { externalImport?: ExternalImportBridge } }).toto
  return toto?.externalImport ?? null
}

/** Formats a clear deduped summary sentence for a completed import run. */
export function formatImportSummary(result: ExternalImportOutcome): string {
  const { imported, skipped, empty = 0, untranscribed = 0, failed = 0, expired = 0, errors = [] } = result
  // Under a summary-only policy the button in History is off, so the card gives its reason instead of naming it.
  const audioWay = result.audioImportBlocked
    ? 'Your organization’s summary-only policy prevents recording import.'
    : `To turn ${untranscribed === 1 ? 'its' : 'their'} audio into text, use Import meetings in History.`
  const extra = [
    untranscribed
      ? `${untranscribed} ${untranscribed === 1 ? 'recording had no transcript and was' : 'recordings had no transcript and were'} not imported. ${audioWay}`
      : '',
    empty ? `${empty} ${empty === 1 ? 'item was' : 'items were'} empty.` : '',
    errors.length ? `${errors.length} ${errors.length === 1 ? 'item' : 'items'} could not be read.` : '',
    failed ? `${failed} ${failed === 1 ? 'item' : 'items'} could not be saved.` : '',
    expired
      ? `${expired} ${expired === 1 ? 'item was' : 'items were'} left out: older than your auto-delete limit.`
      : ''
  ].filter(Boolean)
  if (imported === 0 && skipped === 0 && extra.length === 0) {
    return 'No importable items found in that location.'
  }
  const itemWord = imported === 1 ? 'item' : 'items'
  return [`Imported ${imported} new ${itemWord}, skipped ${skipped} already imported.`, ...extra].join(' ')
}

export function ImportHistoryCard({
  api,
  initialBusy = null,
  initialOutcome = null
}: ImportHistoryCardProps): JSX.Element {
  const [busySource, setBusySource] = useState<ImportSourceKind | null>(initialBusy)
  const [outcome, setOutcome] = useState<{ source: ImportSourceKind; result: ExternalImportOutcome } | null>(
    initialOutcome
  )

  const runImport = async (source: ImportSourceKind): Promise<void> => {
    if (busySource) return
    const bridge = resolveBridge(api)
    if (!bridge) {
      setOutcome({
        source,
        result: {
          ok: false,
          imported: 0,
          skipped: 0,
          scanned: 0,
          error: 'History import is not available right now.'
        }
      })
      return
    }

    setBusySource(source)
    setOutcome(null)
    try {
      const result =
        source === 'zoom'
          ? await bridge.runZoom()
          : source === 'folder'
            ? await bridge.runFolder()
            : await bridge.runDictationArchive()

      if (result.cancelled) {
        setOutcome(null)
      } else {
        setOutcome({ source, result })
      }
    } catch {
      setOutcome({
        source,
        result: {
          ok: false,
          imported: 0,
          skipped: 0,
          scanned: 0,
          error: `Could not import ${SOURCE_LABELS[source].toLowerCase()}. Try again.`
        }
      })
    } finally {
      setBusySource(null)
    }
  }

  const buttonClass =
    'no-drag cl-focus flex items-center gap-1.5 rounded-lg bg-white/[0.05] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.1] disabled:cursor-not-allowed disabled:opacity-60'

  return (
    <div className="cl-card mt-2 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <History size={15} className="shrink-0 text-[color:var(--color-accent-text)]" aria-hidden="true" />
        <span className="truncate text-[12px] font-medium text-[color:var(--cl-foreground)]">
          Import existing history
        </span>
      </div>
      <p className="mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
        Read-only import (flow.sqlite, JSON, CSV). Duplicates are skipped.
      </p>

      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busySource !== null}
          onClick={() => void runImport('zoom')}
          className={buttonClass}
        >
          {busySource === 'zoom' ? (
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
          ) : (
            <Video size={12} aria-hidden="true" />
          )}
          Zoom local recordings
        </button>

        <button
          type="button"
          disabled={busySource !== null}
          onClick={() => void runImport('folder')}
          className={buttonClass}
        >
          {busySource === 'folder' ? (
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
          ) : (
            <FolderOpen size={12} aria-hidden="true" />
          )}
          Transcript/audio folder
        </button>

        <button
          type="button"
          disabled={busySource !== null}
          onClick={() => void runImport('dictation-archive')}
          className={buttonClass}
        >
          {busySource === 'dictation-archive' ? (
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
          ) : (
            <Database size={12} aria-hidden="true" />
          )}
          External dictation archive
        </button>
      </div>

      {busySource && (
        <div
          role="status"
          aria-live="polite"
          className="mt-2 flex items-center gap-1.5 rounded-lg bg-white/[0.04] px-2.5 py-2 text-[11px] text-[color:var(--cl-muted-foreground)]"
        >
          <Loader2
            size={12}
            className="shrink-0 animate-spin text-[color:var(--color-accent-text)]"
            aria-hidden="true"
          />
          <span>Importing {SOURCE_LABELS[busySource]}...</span>
        </div>
      )}

      {!busySource && outcome && (
        <div
          role={outcome.result.ok ? 'status' : 'alert'}
          className="mt-2 rounded-lg bg-white/[0.04] px-2.5 py-2 text-[11px] leading-snug"
        >
          {outcome.result.ok ? (
            <div className="flex items-center gap-1.5 text-[color:var(--cl-success)]">
              <CircleCheck size={12} className="shrink-0" aria-hidden="true" />
              <span>{formatImportSummary(outcome.result)}</span>
            </div>
          ) : (
            <div className="flex items-start gap-1.5 text-[color:var(--cl-destructive)]">
              <AlertCircle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{outcome.result.error || 'Import could not be completed.'}</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
