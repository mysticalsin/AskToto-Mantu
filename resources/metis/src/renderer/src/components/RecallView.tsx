import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Search,
  FolderOpen,
  FileDown,
  FileText,
  Network,
  ChevronLeft,
  Trash2,
  Pencil,
  Upload,
  Lock
} from 'lucide-react'
import { TextButton } from './ui'
import { useAudioDeviceCounts } from './CaptureRightRow'
import { AgentStatus } from './AgentStatus'
import { beginHistoryRequest, type HistoryRequest } from '../lib/history-trace'
import { DEFAULT_SHORTCUTS } from '@shared/ipc'
import { accelLabel } from '../lib/keys'
import { ImportQueueSection } from './ImportQueueSection'
import { UpcomingSection } from './UpcomingSection'
import { useImportQueue } from './useImportQueue'
import { RowIcon, RowStatusChip, useRecallHydration } from './history/RowStatusChip'
import { RowTrailing } from './history/RowTrailing'
import { CallTypeFilterBar, useCallTypeFilter } from './history/call-type-filter'
import { openOnRow, type RowHydration } from './history/hydration'
import { DegradedBanner } from './history/DegradedBanner'
import { GraphBar } from './history/GraphBar'
import { Related } from './history/Related'
import { fetchHistory, type HistoryItem } from './history/list-fetch'
import { tabStopFile } from './history/list-keyboard'
import { useRelistOnFocus } from './history/relist'
import { useRowKeyboard } from './history/use-row-keyboard'
import {
  armSlowNotice, degradedBanner, emptyHistoryCopy, historyListWait, listBody, nextListPhase, type ListPhase
} from './history/list-status'
import { historyFolderOpenedNote } from '../features/settings/meetings-folder'
import { RECALL_SEARCH_MAX_CHARS, searchCapNotice } from '@shared/recall-search'
import type { MeetingSummary, RecallHit } from '@shared/ipc'
import { useExportNotice } from '../features/export/ExportReceiptNotice'
import {
  meetingLengthLabel,
  meetingIndexStatus,
  meetingTime,
  groupByLocalDate,
  friendlyDate,
  type MeetingIndexStatus
} from './history/recall-view-helpers'

export {
  friendlyDate,
  groupByLocalDate,
  localDateKey,
  meetingIndexStatus,
  type MeetingIndexStatus
} from './history/recall-view-helpers'

const INITIAL_RENDER_CAP = 100

// ---------------------------------------------------------------------------
// One meeting row — memoized so re-renders of RecallView (e.g. a keystroke in the search box before the
// debounced search resolves) don't re-render every already-rendered row, only ones whose props changed.
// ---------------------------------------------------------------------------

/** Exported for unit testing. */
export const MeetingRow = memo(function MeetingRow({
  meeting,
  isSelected,
  isTabStop = true,
  isActive,
  isDeleting,
  isEditing,
  editingValue,
  isRenaming,
  isOpen,
  error,
  indexStatus,
  indexError,
  hydration,
  meetingsFolder = null,
  onSelect,
  onOpen,
  onDownload,
  onToggleConnections,
  onTrash,
  onExport,
  onStartEdit,
  onEditingChange,
  onCommitEdit,
  onCancelEdit
}: {
  meeting: MeetingSummary | RecallHit
  isSelected: boolean
  /** The one row whose buttons are Tab stops (roving tabindex); Up/Down move between rows. Default: every row. */
  isTabStop?: boolean
  isActive: boolean
  isDeleting: boolean
  /** This row's inline rename input is open. */
  isEditing: boolean
  /** The rename input's current value — only meaningful while isEditing (constant '' otherwise, so
   *  this memoized row never re-renders from keystrokes typed into a DIFFERENT row's rename input). */
  editingValue: string
  /** A rename request for this row is in flight — disables the pencil button (mirrors isDeleting). */
  isRenaming: boolean
  isOpen: boolean
  /** Most recent rename/delete failure for this row, or null — see onTrash/commitEdit. */
  error: string | null
  /** T6 6d: Mantu Intelligence status dot — null renders nothing (no ingest signal yet). */
  indexStatus: MeetingIndexStatus | null
  /** FIX 4: the failed source's own error string (bounded — up to 20 across the whole list, see
   *  ingestStatus above), shown as the failed dot's tooltip. Null when unknown/not failed. */
  indexError: string | null
  hydration: RowHydration | undefined // this row's explicit-open download (useRecallHydration), if any
  /** The folder this list is reading. OneDrive is named only when the path is one. */
  meetingsFolder?: string | null
  onSelect: (file: string) => void
  onOpen: (file: string) => void
  /** The explicit open of a cloud-only row (its Download/Retry action or a double-click) — see openOnRow. */
  onDownload: (file: string) => void
  onToggleConnections: (file: string) => void
  onTrash: (file: string, title: string) => void
  /** Export a decrypted .md copy via a native save dialog (main process) — see recallExportPlain. */
  onExport: (file: string) => void
  onStartEdit: (file: string, title: string) => void
  onEditingChange: (value: string) => void
  onCommitEdit: () => void
  onCancelEdit: () => void
}): JSX.Element {
  const m = meeting
  const tab = isTabStop ? undefined : -1
  const hit = 'snippet' in m ? (m as RecallHit) : null
  // One string for both the pointer tooltip and the accessible name — the dot is this row's only
  // per-meeting surface of the failure reason, so the two must never drift apart.
  const indexStatusText =
    indexStatus === 'indexed'
      ? 'Indexed in Mantu Intelligence'
      : indexStatus === 'failed'
        ? // FIX 4: name the actual reason when it's known, instead of a generic message.
          `Intelligence extraction failed${indexError ? `: ${indexError}` : ''}. Retry from Mantu Intelligence.`
        : 'Queued for Mantu Intelligence indexing'

  return (
    <div className={`rounded-lg transition-colors${isSelected ? ' bg-white/[0.08]' : ''}`}>
      {/* Row */}
      <div className="flex items-center gap-1">
        {isEditing ? (
          <div className="flex flex-1 items-center gap-2 rounded-lg px-2 py-1.5">
            <FileText size={12} className="shrink-0 text-[color:var(--color-ink-3)]" />
            <input
              autoFocus
              value={editingValue}
              onChange={(e) => onEditingChange(e.target.value)}
              onKeyDown={(e) => {
                // Keep Enter/Escape self-contained: without stopPropagation the keydown bubbles to App's
                // global Escape handler, which would close the whole History panel instead of just the
                // rename field.
                if (e.key === 'Enter') {
                  e.stopPropagation()
                  onCommitEdit()
                }
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  onCancelEdit()
                }
              }}
              onBlur={onCommitEdit}
              maxLength={120}
              spellCheck={false}
              aria-label="Meeting title"
              className="no-drag focus-ring min-w-0 flex-1 rounded-md bg-white/[0.08] px-2 py-1 text-[12px] font-medium text-[color:var(--color-ink)] outline-none"
            />
          </div>
        ) : (
          <>
            <button
              type="button"
              data-meeting-row={m.file}
              data-not-downloaded={m.notDownloaded ? 'true' : undefined}
              tabIndex={isTabStop ? 0 : -1}
              onClick={() => onSelect(m.file)}
              onDoubleClick={() => (m.notDownloaded ? onDownload : onOpen)(m.file)}
              className="no-drag focus-ring flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-white/[0.06]"
            >
              <RowIcon meeting={m} meetingsFolder={meetingsFolder} />
              {/* T6 6d: smallest-possible Mantu Intelligence indicator — a dot, color is state (never
                  color alone; title carries the text for pointer users, aria-label for assistive tech —
                  it must exist in the accessibility tree, not be aria-hidden decoration). */}
              {indexStatus && (
                <span
                  role="img"
                  aria-label={indexStatusText}
                  title={indexStatusText}
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    indexStatus === 'indexed'
                      ? 'bg-[var(--color-success)]'
                      : indexStatus === 'failed'
                        ? 'bg-[var(--color-danger)]'
                        : 'bg-[color:var(--color-ink-3)]'
                  }`}
                />
              )}
              <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[color:var(--color-ink)]">
                {m.title}
              </span>

              {m.recovered && (
                <span
                  role="img"
                  aria-label="Recovered after interruption"
                  title="Recovered after interruption"
                  className="shrink-0 rounded-full bg-[var(--color-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-accent-text)]"
                >
                  Recovered
                </span>
              )}

              <RowStatusChip meeting={m} hydration={hydration} meetingsFolder={meetingsFolder} />

              {/* Analyzing badge */}
              {isActive && (
                <span className="shrink-0 rounded-full bg-[var(--color-accent-soft)] px-2 py-0.5 text-[11px] text-[color:var(--color-accent-text)]">
                  Just saved
                </span>
              )}

              {/* Task MI-5 — confidential lock chip: excluded from every published wiki page. */}
              {m.confidential && (
                <span
                  title="Confidential: excluded from published intelligence"
                  className="flex shrink-0 items-center gap-1 rounded-full bg-[var(--color-danger)]/10 px-2 py-0.5 text-[11px] text-[var(--color-danger)]"
                >
                  <Lock size={10} /> Confidential
                </span>
              )}

              {/* Duration badge + time. durationMin rounds to 0 both for a genuinely empty capture (no
                  speech at all, participants: []) and for an older saved meeting whose real duration
                  was under a minute. participants.length > 0 means at least one line was captured
                  (see saveMeeting's participants derivation), so it distinguishes the two: show "<1m"
                  for a real quick meeting, hide the badge only when there is truly no content. */}
              <div className="ml-auto flex shrink-0 items-center gap-1.5">
                {(m.durationMin > 0 || m.participants.length > 0) && (
                  <span className="rounded-full bg-white/[0.06] px-1.5 text-[11px] text-[color:var(--color-ink-3)]">
                    {meetingLengthLabel(m)}
                  </span>
                )}
                <span className="tabular-nums text-[11px] text-[color:var(--color-ink-3)]">{meetingTime(m.date)}</span>
              </div>
            </button>

            <RowTrailing meeting={m} hydration={hydration} onOpen={onDownload} tabIndex={tab} />

            {/* Rename — opens an inline title input; see onStartEdit. */}
            <button
              type="button"
              aria-label="Rename meeting"
              tabIndex={tab}
              title="Rename"
              disabled={isRenaming}
              onClick={() => onStartEdit(m.file, m.title)}
              className="no-drag focus-ring grid h-7 w-7 shrink-0 place-items-center rounded-full text-[color:var(--color-ink-3)] transition-colors hover:bg-white/[0.06] hover:text-[color:var(--color-ink)] disabled:opacity-40"
            >
              <Pencil size={12} />
            </button>

            {/* Knowledge-graph expand — icon-only compact button */}
            <button
              type="button"
              aria-label="Show connections"
              tabIndex={tab}
              aria-expanded={isOpen}
              title="Connections"
              onClick={() => onToggleConnections(m.file)}
              className="no-drag focus-ring grid h-7 w-7 shrink-0 place-items-center rounded-full text-[color:var(--color-ink-3)] transition-colors hover:bg-white/[0.06] hover:text-[color:var(--color-ink)]"
            >
              <Network size={12} />
            </button>

            {/* Export a decrypted markdown copy (native save dialog) — the hand-off for external tools
                like Claude local ingesting this meeting into the second brain. */}
            <button
              type="button"
              aria-label="Export meeting copy"
              tabIndex={tab}
              title="Export copy (.md)"
              onClick={() => onExport(m.file)}
              className="no-drag focus-ring grid h-7 w-7 shrink-0 place-items-center rounded-full text-[color:var(--color-ink-3)] transition-colors hover:bg-white/[0.06] hover:text-[color:var(--color-ink)]"
            >
              <FileDown size={12} />
            </button>

            {/* Delete — single click opens a native confirm dialog (main process); see onTrash. */}
            <button
              type="button"
              aria-label="Delete meeting"
              tabIndex={tab}
              title="Delete"
              disabled={isDeleting}
              onClick={() => onTrash(m.file, m.title)}
              className="no-drag focus-ring grid h-7 w-7 shrink-0 place-items-center rounded-full text-[color:var(--color-ink-3)] transition-colors hover:bg-[var(--color-danger)]/10 hover:text-[var(--color-danger)] disabled:opacity-40"
            >
              <Trash2 size={12} />
            </button>
          </>
        )}
      </div>

      {/* Rename/delete/open error — transient inline message; see onTrash/commitEdit/openOnRow. */}
      {error && <div className="px-7 pb-1 text-[11px] text-[var(--color-danger)]">{error}</div>}

      {/* Search snippet (RecallHit only) */}
      {hit?.snippet && (
        <div className="line-clamp-2 px-7 pb-1 text-[11px] text-[color:var(--color-ink-2)]">…{hit.snippet}…</div>
      )}

      {/* Topic chips — up to 3, derived from the recap's "## Tags" section (see saveMeeting). */}
      {!!m.topics?.length && (
        <div className="flex flex-wrap gap-1 px-7 pb-1.5">
          {m.topics.slice(0, 3).map((t, i) => (
            <span
              key={`${t}-${i}`}
              className="truncate max-w-full rounded-full bg-[var(--color-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-accent-text)]"
            >
              {t}
            </span>
          ))}
        </div>
      )}

      {/* Connections panel */}
      {isOpen && (
        <div className="border-t border-[var(--color-hair-soft)]">
          <Related file={m.file} onOpen={onOpen} />
        </div>
      )}
    </div>
  )
})

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

export function RecallView({
  onOpenFolder,
  onBack,
  onConnectCalendar,
  activeFile,
  onNewChat,
  newChatAccel,
  onOpenMeeting,
  onIntelligence
}: {
  onOpenFolder: () => void | Promise<void | string | null>
  /** Optional: ← back button in the header. */
  onBack?: () => void
  /** Optional: called when the user clicks "Connect your calendar". */
  onConnectCalendar?: () => void
  /** Optional: any row whose file === activeFile shows a purple "Just saved" badge. */
  activeFile?: string
  /** Optional: called by the New chat footer button. */
  onNewChat?: () => void
  /** The live New chat shortcut. Empty means the person cleared it, so no keys are shown. */
  newChatAccel?: string
  /** Optional: open a meeting's recap in-app (Cluely recap detail). Falls back to OS-open when absent.
   *  `reportError`, when given, receives the failure instead of the app's window-wide notice. */
  onOpenMeeting?: (file: string, reportError?: (message: string) => void) => void
  /** History's only Intelligence action: opens the in-app Intelligence view. */
  onIntelligence?: () => void
  /** The parent still passes these. History does not open Settings or a second Intelligence window. */
  onOpenSettings?: () => void
  onDashboardOpen?: () => void
}): JSX.Element {
  const [q, setQ] = useState('')
  const [folderOpenedNote, setFolderOpenedNote] = useState<string | null>(null)
  const audioDevices = useAudioDeviceCounts()
  const canListen = audioDevices == null ? null : audioDevices.input > 0
  const noSpeaker = audioDevices != null && audioDevices.output === 0
  // Always the LATEST typed query, readable from a stable (empty-deps) callback — refreshList (below)
  // reads this instead of closing over `q` directly, so a call issued from an already-in-flight async
  // import always searches by what's currently in the box, not whatever was typed when import started.
  const qRef = useRef(q)
  qRef.current = q
  // Monotonic id shared by every recallList/recallSearch fetch (the debounced search effect below AND
  // refreshList's post-import refresh) — whichever request was issued LAST wins when it resolves, so a
  // slow earlier response (or an import's refresh landing well after the user kept typing/searching) can
  // never clobber a fresher result already on screen.
  const fetchSeqRef = useRef(0)
  // The traced list request whose response is waiting to be painted.
  const unpaintedRequestRef = useRef<HistoryRequest | null>(null)
  // The value actually sent to the IPC search / used for grouping — updates 250ms after `q` settles (same
  // delay the search IPC call itself already waited for below), so every keystroke's re-render groups
  // against this stable value instead of re-running groupByLocalDate synchronously on each keystroke.
  const [debouncedQ, setDebouncedQ] = useState('')
  const [items, setItems] = useState<HistoryItem[]>([])
  /** How many meetings the current search matched in all (main returns at most the top few). */
  const [matchTotal, setMatchTotal] = useState(0)
  /** The folder the list is reading. Null until settings answer. OneDrive is named only when the path is one. */
  const [meetingsFolder, setMeetingsFolder] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const read = window.toto?.getSettings
    if (typeof read !== 'function') return
    void read()
      .then((settings) => {
        if (live) setMeetingsFolder(settings?.resolvedMeetingsFolder ?? '')
      })
      .catch(() => {
        if (live) setMeetingsFolder('')
      })
    return () => {
      live = false
    }
  }, [])
  /** The list request's phase (list-status.ts): bounded loading, slow, failed or answered. */
  const [phase, setPhase] = useState<ListPhase>('loading')
  /** Bumped by the degraded banner's Retry to re-run the fetch effect below for the same query. */
  const [reloadKey, setReloadKey] = useState(0)
  /** File whose knowledge-graph Related panel is expanded. */
  const [open, setOpen] = useState<string | null>(null)
  /** Single-click selection for the "Open ↵" footer action. */
  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  /** Files mid-delete — disables each row's OWN trash button so a slow confirm dialog can't be
   *  double-clicked. A Set (not a single file) because starting a delete on row B must not re-enable row
   *  A's Trash while A's delete — whose blocking native confirm dialog can stay open a long time — is
   *  still pending: a single slot let a second delete start on A mid-confirm, whose second call then hit
   *  ENOENT and showed nothing. */
  const [deletingFiles, setDeletingFiles] = useState<Set<string>>(() => new Set())
  /** File whose inline rename input is open (null = no row is being renamed). */
  const [editingFile, setEditingFile] = useState<string | null>(null)
  /** The open rename input's current value. */
  const [editingValue, setEditingValue] = useState('')
  /** File mid-rename-save — disables its pencil button while the IPC call is in flight. */
  const [renaming, setRenaming] = useState<string | null>(null)
  /** Most recent rename/delete failure PER FILE, shown as an inline error under that row. Keyed by file
   *  (not a single {file,message}) so two rows failing close together don't clobber each other's error. */
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  /** Opt-in past the INITIAL_RENDER_CAP — set once the user clicks "Show all N meetings". */
  const [showAll, setShowAll] = useState(false)
  /** The scrollable meeting-list container — focused before a row unmounts (e.g. on delete) so a
   *  keyboard user's focus doesn't fall through to <body> when the focused Delete button is removed. */
  const listRef = useRef<HTMLDivElement>(null)
  /** T6 6d: per-meeting Mantu Intelligence status feed — indexed/failed filename sets plus whether a
   *  backfill is currently requested, everything meetingIndexStatus needs for the row dot. A separate
   *  poll from GraphBar's own brainStatus fetch below (that bar's status is local to it and the cadence
   *  tightens while a batch is running); this one only needs the plain sets.
   *  FIX 4: `errors` mirrors the bounded failedDetails payload (main never ships the whole ledger) — file
   *  → the same error string powering BrainView's expandable failure detail, so a failed row's tooltip
   *  can name the actual reason instead of a generic "extraction failed". */
  const [ingestStatus, setIngestStatus] = useState<{
    indexed: ReadonlySet<string>
    failed: ReadonlySet<string>
    errors: ReadonlyMap<string, string>
    backfillRequested: boolean
  } | null>(null)
  useEffect(() => {
    let stale = false
    const poll = (): void => {
      void window.toto
        .brainStatus()
        .then((b) => {
          if (stale || !b) return
          setIngestStatus({
            indexed: new Set(b.ingestedFiles ?? []),
            failed: new Set(b.failedFiles ?? []),
            errors: new Map(
              (b.failedDetails ?? []).map((d) => [d.file, d.exhausted ? `Exhausted: ${d.error}` : d.error])
            ),
            backfillRequested: !!b.backfillRequested
          })
        })
        .catch(() => {})
    }
    poll()
    const iv = setInterval(poll, 5000)
    return () => {
      stale = true
      clearInterval(iv)
    }
  }, [])

  // Clear/set one row's rename-or-delete error without touching any other row's — see rowErrors above.
  const clearRowError = useCallback((file: string): void => {
    setRowErrors((prev) => {
      if (!(file in prev)) return prev // bail without a new object identity when there's nothing to clear
      const next = { ...prev }
      delete next[file]
      return next
    })
  }, [])
  const flagRowError = useCallback((file: string, message: string): void => {
    setRowErrors((prev) => ({ ...prev, [file]: message }))
  }, [])

  /** Open the selected file (or the first item as a fallback) — in-app recap when wired, else OS-open. */
  const openMeeting = useCallback(
    (f: string, reportError?: (message: string) => void): void => {
      if (onOpenMeeting) {
        onOpenMeeting(f, reportError)
        return
      }
      // shell.openPath (behind recallOpen) resolves to an empty string on success, or an error message
      // on failure — that was the only signal a caller could get, and it went un-awaited, so a failure
      // (missing file, no default handler for .md, etc.) was a silent no-op. Surface it on the row, same
      // as a rename/delete failure.
      void window.toto.recallOpen(f).then((err) => {
        if (err) flagRowError(f, err)
      })
    },
    [onOpenMeeting, flagRowError]
  )
  const downloadMeeting = useCallback(
    (f: string): void => openOnRow(f, { clear: clearRowError, flag: flagRowError }, openMeeting),
    [clearRowError, flagRowError, openMeeting]
  )
  const selectFile = useCallback((file: string): void => setSelectedFile(file), [])
  const openFolder = useCallback((): void => {
    void Promise.resolve(onOpenFolder()).then((result) => {
      const opened = historyFolderOpenedNote(result)
      if (opened) setFolderOpenedNote(opened)
      else if (typeof result === 'string' && result) setFolderOpenedNote(null)
    })
  }, [onOpenFolder])
  const { rowKeyDown, focusAfterRemoval } = useRowKeyboard(listRef, selectFile, (file, notDownloaded) =>
    (notDownloaded ? downloadMeeting : openMeeting)(file)
  )

  // Meetings are always saved; deletion is the user's to undo that. The main process pops a native,
  // unmissable confirm dialog before actually deleting (single click here is unambiguous — no "did that
  // register?" two-click pattern), then removes the .md + its index row.
  const onTrash = useCallback(
    async (file: string, title: string): Promise<void> => {
      setDeletingFiles((s) => (s.has(file) ? s : new Set(s).add(file)))
      const r = await window.toto.recallDelete(file, title).catch((e): { ok: boolean; error?: string } => ({
        ok: false,
        error: e instanceof Error ? e.message : String(e)
      }))
      setDeletingFiles((s) => {
        if (!s.has(file)) return s
        const next = new Set(s)
        next.delete(file)
        return next
      })
      if (r.ok) {
        focusAfterRemoval(file) // before the row unmounts, so focus never falls through to <body>
        setItems((xs) => xs.filter((x) => x.file !== file))
        setSelectedFile((s) => (s === file ? null : s))
        setOpen((o) => (o === file ? null : o))
      } else if (r.error !== 'cancelled') {
        flagRowError(file, r.error || 'Could not delete meeting.')
      }
    },
    [flagRowError, focusAfterRemoval]
  )
  // Fire-and-forget wrapper matching MeetingRow's sync onTrash prop — kept stable via useCallback so the
  // memoized row doesn't re-render just because this component re-rendered.
  const trashMeeting = useCallback(
    (file: string, title: string): void => {
      void onTrash(file, title)
    },
    [onTrash]
  )
  // Export a decrypted .md copy: main owns the save dialog, preview and conflict choice; this shows the receipt.
  const exportNotice = useExportNotice()
  const exportMeeting = useCallback(
    (file: string): void => {
      void window.toto.recallExportPlain(file).then(exportNotice.report).catch(exportNotice.fail)
    },
    [exportNotice.report, exportNotice.fail]
  )
  const toggleConnections = useCallback((file: string): void => setOpen((o) => (o === file ? null : file)), [])

  // Rename: fix an auto-generated title after the fact. Opens an inline input pre-filled with the
  // current title; Enter/blur commits, Escape cancels (mirrors Settings.tsx's mode-rename idiom).
  // editingRef mirrors the editingFile/editingValue state so commitEdit/cancelEdit can read the latest
  // values with a STABLE (empty-deps) callback identity — every MeetingRow receives the same function
  // reference for these props, so a keystroke in one row's rename input only re-renders that row (the
  // memoized rows compare props shallowly; a changing callback identity would defeat that for all of them).
  const editingRef = useRef<{ file: string | null; value: string }>({ file: null, value: '' })
  const startEdit = useCallback(
    (file: string, title: string): void => {
      editingRef.current = { file, value: title }
      setEditingFile(file)
      setEditingValue(title)
      clearRowError(file)
    },
    [clearRowError]
  )
  const changeEditValue = useCallback((value: string): void => {
    editingRef.current.value = value
    setEditingValue(value)
  }, [])
  const cancelEdit = useCallback((): void => {
    const { file } = editingRef.current
    editingRef.current = { file: null, value: '' }
    setEditingFile(null)
    if (file) clearRowError(file)
  }, [clearRowError])
  const commitEdit = useCallback((): void => {
    const { file, value } = editingRef.current
    editingRef.current = { file: null, value: '' }
    setEditingFile(null)
    if (!file) return
    const title = value.trim()
    if (!title) return // empty after trim — nothing to save, just close the input
    setRenaming(file)
    window.toto
      .recallRename(file, title)
      .then((r) => {
        if (r.ok) {
          setItems((xs) => xs.map((x) => (x.file === file ? { ...x, title } : x)))
          clearRowError(file)
        } else {
          // Reopen the input with the attempted title so the user can retry — unless they've since
          // started renaming another row, in which case only surface the error, don't steal the editor.
          if (editingRef.current.file === null) {
            editingRef.current = { file, value: title }
            setEditingFile(file)
            setEditingValue(title)
          }
          flagRowError(file, r.error || 'Could not rename meeting.')
        }
      })
      .catch((e) => {
        if (editingRef.current.file === null) {
          editingRef.current = { file, value: title }
          setEditingFile(file)
          setEditingValue(title)
        }
        flagRowError(file, e instanceof Error ? e.message : 'Could not rename meeting.')
      })
      .finally(() => setRenaming(null))
  }, [clearRowError, flagRowError])

  // Re-runs the same list/search fetch the mount effect below uses, so a freshly imported meeting shows
  // up immediately — mirrors how onTrash/commitEdit update `items` after their own mutation. Reads the
  // LIVE query via qRef (not a closed-over `q`) and shares fetchSeqRef's ordering guard with the debounced
  // search effect below, so an import that finishes well after the user changed/kept typing a search can
  // neither search on a stale click-time query nor clobber a fresher, already-displayed result.
  const refreshList = useCallback((): void => {
    const query = qRef.current.trim()
    const seq = ++fetchSeqRef.current
    fetchHistory(query)
      .then((l) => {
        if (seq !== fetchSeqRef.current) return
        setItems(l.items)
        setMatchTotal(l.total)
        // This answer superseded whatever request was still out, so it also ends that request's spinner.
        setPhase((current) => nextListPhase(current, 'answered'))
      })
      .catch(() => {})
  }, [])
  useRelistOnFocus(refreshList, () => qRef.current.trim() === '') // a meeting synced while History stayed open
  const hydrations = useRecallHydration(refreshList) // a finished download re-lists, so its row shows the meeting

  const {
    jobs: importJobs,
    policyBlocked: importPolicyBlocked,
    policyHeldJobIds: policyHeldImportIds,
    inventoryOverflow: importInventoryOverflow,
    policyHoldOverflow,
    error: importError, notice: importNotice,
    assets: importAssets, dragOver: importDragOver,
    importAudio,
    onDragOver: onImportDragOver,
    onDragLeave: onImportDragLeave,
    onDrop: onImportDrop,
    cancel: cancelImport,
    resume: resumeImport,
    dismiss: dismissImport
  } = useImportQueue(refreshList)

  // Single fetch owner: immediate on mount / empty query, debounced for typed searches.
  // A stale-guard drops out-of-order resolutions so a slow earlier response can't overwrite a newer one.
  useEffect(() => {
    let stale = false
    let cancelSlow = (): void => {}
    const run = (): void => {
      setPhase((current) => nextListPhase(current, 'request'))
      // A source that has not answered within HISTORY_DEGRADED_MS turns the spinner into the degraded
      // banner, keeping the rows already shown; the answer, whenever it lands, still replaces them.
      cancelSlow = armSlowNotice(() => {
        if (!stale) setPhase((current) => nextListPhase(current, 'slow'))
      })
      const seq = ++fetchSeqRef.current
      const query = q.trim()
      const request = query ? null : beginHistoryRequest()
      fetchHistory(query, request?.trace)
        .then((l) => {
          request?.resolved()
          // fetchSeqRef guards against refreshList's post-import fetch (or another run of this same effect)
          // resolving out of order; `stale` additionally covers this effect's own cleanup (q changed again
          // before this particular run resolved).
          if (!stale && seq === fetchSeqRef.current) {
            setItems(l.items)
            setMatchTotal(l.total)
            setDebouncedQ(q)
            if (request) {
              unpaintedRequestRef.current?.discarded()
              unpaintedRequestRef.current = request
            }
          } else request?.discarded()
          if (!stale) setPhase((current) => nextListPhase(current, 'answered'))
        })
        .catch(() => {
          request?.failed()
          // A failure superseded by refreshList's newer answer is not a failed list.
          if (!stale) setPhase((current) => nextListPhase(current, seq === fetchSeqRef.current ? 'failed' : 'answered'))
        })
        .finally(() => cancelSlow())
    }
    if (!q.trim()) {
      run()
      return () => {
        stale = true
        cancelSlow()
      }
    }
    const t = setTimeout(run, 250)
    return () => {
      stale = true
      clearTimeout(t)
      cancelSlow()
    }
  }, [q, reloadKey])

  const retryList = useCallback((): void => setReloadKey((key) => key + 1), [])

  useEffect(() => {
    unpaintedRequestRef.current?.painted()
    unpaintedRequestRef.current = null
  }, [items])

  useEffect(() => () => unpaintedRequestRef.current?.discarded(), [])

  const openSelected = (): void => {
    // While a debounced search is still in flight, `items` still holds the PREVIOUS query's results —
    // don't fall back to items[0] until it actually reflects the current query text. An explicit
    // selectedFile (the user clicked/arrowed onto a row) is still honored regardless.
    if (!selectedFile && q.trim() !== debouncedQ) return
    const f = selectedFile ?? items[0]?.file
    if (f) openMeeting(f)
  }

  // Keyed on the debounced results, not the per-keystroke `q`: it recomputes once per real result. debouncedQ
  // only ties the memo to "the query these items answer". The call-type filter narrows to unclassified meetings.
  const callTypes = useCallTypeFilter(items)
  const allGroups = useMemo(() => groupByLocalDate(callTypes.shown), [callTypes.shown, debouncedQ])

  // Cap the first paint to the most recent INITIAL_RENDER_CAP meetings (across groups, in existing order —
  // recallList/recallSearch already return newest-first) unless the user opted into "Show all".
  const totalCount = items.length
  const groups = useMemo(() => {
    if (showAll || totalCount <= INITIAL_RENDER_CAP) return allGroups
    let remaining = INITIAL_RENDER_CAP
    const capped: [string, (MeetingSummary | RecallHit)[]][] = []
    for (const [date, meetingsForDate] of allGroups) {
      if (remaining <= 0) break
      const slice = meetingsForDate.slice(0, remaining)
      capped.push([date, slice])
      remaining -= slice.length
    }
    return capped
  }, [allGroups, showAll, totalCount])

  // Roving tabindex: the selected row (else the first shown) is the list's one Tab stop.
  const tabStop = useMemo(
    () =>
      tabStopFile(
        groups.flatMap(([, rows]) => rows.map((row) => row.file)),
        selectedFile
      ),
    [groups, selectedFile]
  )
  // A search answer holds only the best matches: say so when more meetings matched than are shown.
  const capNotice = debouncedQ ? searchCapNotice(items.length, matchTotal) : null
  const body = listBody(phase, totalCount)
  const banner = useMemo(() => degradedBanner(phase, items, meetingsFolder), [phase, items, meetingsFolder])

  return (
    <div
      className="flex h-full flex-col"
      onDragOver={onImportDragOver}
      onDragLeave={onImportDragLeave}
      onDrop={(e) => void onImportDrop(e)}
    >
      {/* ── HEADER ─────────────────────────────────────────────────────── */}
      <div className="mb-2 flex items-center gap-2">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="no-drag focus-ring grid h-7 w-7 shrink-0 place-items-center rounded-full text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
          >
            <ChevronLeft size={16} />
          </button>
        )}
        <div className="flex flex-1 items-center gap-2 rounded-xl border border-[var(--color-hair-soft)] bg-white/[0.05] px-3 py-2">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              // Ignore Enter while a debounced search (250ms) is still pending — q !== debouncedQ means
              // `items` (and therefore selectedFile/items[0] below) still reflects the PREVIOUS query, so
              // resolving "which file to open" now could open a stale-list result instead of what's
              // actually being typed. debouncedQ is set to the exact `q` a fetch resolved for (see the
              // search effect above), so this comparison is exact, not just "search settled".
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && q === debouncedQ) openSelected()
            }}
            placeholder="Search meetings"
            maxLength={RECALL_SEARCH_MAX_CHARS}
            spellCheck={false}
            aria-label="Search past meetings"
            className="no-drag font-body flex-1 bg-transparent text-[13px] text-[color:var(--color-ink)] placeholder:text-[color:var(--color-ink-3)]"
          />
          <Search size={14} className="shrink-0 text-[color:var(--color-ink-3)]" />
        </div>
        <TextButton
          icon={Upload}
          onClick={() => void importAudio()}
          disabled={importPolicyBlocked}
          title={
            importPolicyBlocked
              ? 'Your organization’s summary-only policy prevents recording import.'
              : 'Import one or more recordings. They keep processing in the background while you navigate.'
          }
        >
          Import meetings
        </TextButton>
      </div>
      <ImportQueueSection
        jobs={importJobs}
        policyBlocked={importPolicyBlocked}
        policyHeldJobIds={policyHeldImportIds}
        inventoryOverflow={importInventoryOverflow}
        policyHoldOverflow={policyHoldOverflow}
        error={importError}
        notice={importNotice}
        assets={importAssets}
        dragOver={importDragOver}
        onCancel={cancelImport}
        onResume={resumeImport}
        onDismiss={dismissImport}
        onOpenMeeting={openMeeting}
      />

      {/* ── UPCOMING CALENDAR SECTION ───────────────────────────────────── */}
      <UpcomingSection onConnectCalendar={onConnectCalendar} />

      {/* The status strip waits until there is a meeting, or the list is not the empty answer. */}
      {(items.length > 0 || body !== 'empty') && (
        <div className="mb-2">
          <GraphBar />
        </div>
      )}

      {banner && <DegradedBanner banner={banner} onRetry={retryList} />}
      <CallTypeFilterBar filter={callTypes} />

      {/* ── DATE-GROUPED MEETING LIST ───────────────────────────────────── */}
      <div
        ref={listRef}
        tabIndex={-1}
        onKeyDown={rowKeyDown}
        className="scroll-thin min-h-0 flex-1 overflow-y-auto pr-1"
      >
        {body === 'spinner' ? (
          <div className="py-2">
            <AgentStatus kind="searching" size="inline" caption={historyListWait(q)} />
          </div>
        ) : body === 'blank' ? null : body === 'empty' ? (
          <div className="py-2 text-[13px] text-[color:var(--color-ink-2)]">{emptyHistoryCopy(q, canListen, noSpeaker)}</div>
        ) : (
          <>
            {capNotice && <div className="px-1 pt-2 text-[11px] text-[color:var(--color-ink-3)]">{capNotice}</div>}
            {exportNotice.node}
            {groups.map(([date, meetingsForDate]) => (
              <div key={date}>
                {/* Date group header */}
                <div className="cl-eyebrow px-1 pb-1 pt-2 text-[color:var(--color-ink-3)]">{friendlyDate(date)}</div>

                {meetingsForDate.map((m) => (
                  <MeetingRow
                    key={m.file}
                    meeting={m}
                    isSelected={selectedFile === m.file}
                    isTabStop={m.file === tabStop}
                    isActive={activeFile === m.file}
                    isDeleting={deletingFiles.has(m.file)}
                    isEditing={editingFile === m.file}
                    editingValue={editingFile === m.file ? editingValue : ''}
                    isRenaming={renaming === m.file}
                    isOpen={open === m.file}
                    error={rowErrors[m.file] ?? null}
                    indexStatus={meetingIndexStatus(m.file, ingestStatus)}
                    indexError={ingestStatus?.errors.get(m.file) ?? null}
                    hydration={hydrations[m.file]}
                    meetingsFolder={meetingsFolder}
                    onSelect={selectFile}
                    onOpen={openMeeting}
                    onDownload={downloadMeeting}
                    onToggleConnections={toggleConnections}
                    onTrash={trashMeeting}
                    onExport={exportMeeting}
                    onStartEdit={startEdit}
                    onEditingChange={changeEditValue}
                    onCommitEdit={commitEdit}
                    onCancelEdit={cancelEdit}
                  />
                ))}
              </div>
            ))}
            {!showAll && totalCount > INITIAL_RENDER_CAP && (
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className="no-drag focus-ring mt-1 w-full rounded-lg px-2 py-1.5 text-center text-[11px] font-medium text-[color:var(--color-ink-3)] hover:bg-white/[0.06] hover:text-[color:var(--color-ink-2)]"
              >
                Show all {totalCount} meetings
              </button>
            )}
          </>
        )}
      </div>

      {/* ── BOTTOM ACTION BAR ───────────────────────────────────────────── */}
      <div className="mt-2 flex flex-col gap-1 border-t border-[var(--color-hair-soft)] pt-2">
        <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          {items.length > 0 ? (
            <TextButton onClick={openSelected}>
              Open
              <kbd className="rounded bg-white/[0.06] px-1 py-0.5 text-[11px] text-[color:var(--color-ink-3)]">
                {accelLabel('Return')}
              </kbd>
            </TextButton>
          ) : null}
          <TextButton icon={FolderOpen} onClick={openFolder}>
            Open folder
          </TextButton>
          {onIntelligence && (
            <TextButton onClick={onIntelligence} title="Open Intelligence">
              Intelligence
            </TextButton>
          )}
        </div>

        {onNewChat && (
          <TextButton onClick={onNewChat}>
            New chat
            {(newChatAccel ?? DEFAULT_SHORTCUTS.reset).trim() ? (
              <kbd className="rounded bg-white/[0.06] px-1 py-0.5 text-[11px] text-[color:var(--color-ink-3)]">
                {accelLabel(newChatAccel ?? DEFAULT_SHORTCUTS.reset)}
              </kbd>
            ) : null}
          </TextButton>
        )}
        </div>
        {folderOpenedNote ? (
          <p role="status" className="m-0 text-[11px] leading-snug text-[color:var(--color-ink-2)]">
            {folderOpenedNote}
          </p>
        ) : null}
      </div>
    </div>
  )
}
