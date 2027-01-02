import { useState } from 'react'
import { CalendarDays, Check, Copy } from 'lucide-react'
import {
  digestWordTotal,
  type DailyDigestEntryKind,
  type DailyDigestSummary,
  type VoiceMemoRecord
} from '@shared/meeting-workflows'
import { useConfirm } from '../ui/confirm-context'

export interface DailyDigestPanelProps {
  digest: DailyDigestSummary
  onCopyDigest?: (markdown: string) => void | Promise<void>
  className?: string
  /** A memo was deleted: the digest and its copy text are out of date. */
  onChanged?: () => void
}

/** Rows of earlier memos drawn at once: an imported dictation history can hold thousands. */
const EARLIER_ROWS = 50

const SMALL_BUTTON =
  'no-drag focus-ring rounded-[var(--radius-sm)] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-ink-2)] transition-colors hover:border-[var(--color-hair-strong)] hover:text-[color:var(--color-ink)]'

function kindMeta(kind: DailyDigestEntryKind): { label: string; badgeClass: string } {
  if (kind === 'meeting') {
    return {
      label: 'Meeting',
      badgeClass: 'bg-[var(--color-accent-soft)] text-[color:var(--color-accent-text)]'
    }
  }
  if (kind === 'memo') {
    return {
      label: 'Memo',
      badgeClass: 'bg-[var(--color-success-soft)] text-[color:var(--color-success)]'
    }
  }
  return {
    label: 'Dictation',
    badgeClass: 'bg-[var(--color-chip-wash)] text-[color:var(--color-ink-2)]'
  }
}

/**
 * Clean chronological Today digest card for History / Recall showing meetings,
 * voice memos, and dictations grouped into 15-minute timeline blocks with
 * 1-click Copy Digest.
 */
export function DailyDigestPanel({
  digest,
  onCopyDigest,
  className = '',
  onChanged
}: DailyDigestPanelProps): JSX.Element {
  const [copied, setCopied] = useState(false)
  const ask = useConfirm()
  /** The memos read in full, by id. */
  const [opened, setOpened] = useState<Record<string, string>>({})
  /** Null while the list of earlier memos is folded. */
  const [earlier, setEarlier] = useState<VoiceMemoRecord[] | null>(null)
  const [earlierRows, setEarlierRows] = useState(EARLIER_ROWS)
  const [memoError, setMemoError] = useState('')

  const listMemos = async (): Promise<VoiceMemoRecord[]> => {
    const api = window.toto?.meetingWorkflows
    if (!api) throw new Error('no memo store')
    return api.listVoiceMemos()
  }

  const toggleFull = async (id: string): Promise<void> => {
    setMemoError('')
    if (opened[id] !== undefined) {
      setOpened(({ [id]: _closed, ...rest }) => rest)
      return
    }
    try {
      const memo = (await listMemos()).find((m) => m.id === id)
      if (!memo) {
        setMemoError('This memo is no longer saved.')
        onChanged?.()
        return
      }
      setOpened((now) => ({ ...now, [id]: memo.transcript }))
    } catch {
      setMemoError('Could not read this memo.')
    }
  }

  const toggleEarlier = async (): Promise<void> => {
    setMemoError('')
    if (earlier) {
      setEarlier(null)
      return
    }
    try {
      const today = new Set(digest.blocks.flatMap((b) => b.entries.map((e) => e.id)))
      setEarlierRows(EARLIER_ROWS)
      setEarlier((await listMemos()).filter((m) => !today.has(m.id)))
    } catch {
      setMemoError('Could not read your memos.')
    }
  }

  const deleteMemo = async (id: string, title: string): Promise<void> => {
    setMemoError('')
    const yes = await ask({
      title: 'Delete this memo?',
      message: `"${title}" is removed from this computer for good. This cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true
    })
    if (!yes) return
    const deleted = await window.toto?.meetingWorkflows?.deleteVoiceMemo(id).catch(() => null)
    if (!deleted?.ok) {
      setMemoError('Could not delete this memo.')
      return
    }
    setEarlier((now) => now && now.filter((m) => m.id !== id))
    onChanged?.()
  }

  /** The words of one memo and what can be done with it. */
  const memoBody = (id: string, title: string, preview: string | undefined, full: string | undefined): JSX.Element => (
    <>
      {(full ?? preview) && (
        <p
          dir="auto"
          className={[
            'pl-1 text-start text-[11px] leading-snug text-[color:var(--color-ink-3)]',
            full === undefined ? 'line-clamp-2' : 'whitespace-pre-wrap break-words'
          ].join(' ')}
        >
          {full ?? preview}
        </p>
      )}
      <div className="flex gap-1.5 pl-1">
        <button type="button" className={SMALL_BUTTON} onClick={() => void toggleFull(id)}>
          {opened[id] === undefined ? 'Show all' : 'Show less'}
        </button>
        <button type="button" className={SMALL_BUTTON} onClick={() => void deleteMemo(id, title)}>
          Delete
        </button>
      </div>
    </>
  )
  // A meeting that could not be read is not in the sum, so the sum does not claim to be all of it.
  const { partial } = digestWordTotal(digest.blocks.flatMap((block) => block.entries))
  const total = `${digest.totalWords} ${digest.totalWords === 1 ? 'word' : 'words'}`

  const handleCopy = async (): Promise<void> => {
    if (onCopyDigest) {
      await onCopyDigest(digest.markdown)
    } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(digest.markdown)
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  return (
    <section
      aria-label="Daily work digest"
      className={[
        'flex flex-col gap-3 rounded-[var(--radius-lg)] border border-[var(--color-hair)]',
        'bg-[var(--glass-fill)] p-4 text-[color:var(--color-ink)]',
        className
      ].join(' ')}
    >
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-[color:var(--color-accent-text)]">
            <CalendarDays size={14} aria-hidden="true" />
          </span>
          <div>
            <h3 className="text-[13px] font-semibold leading-tight text-[color:var(--color-ink)]">Daily Digest</h3>
            <p className="text-[11px] text-[color:var(--color-ink-3)]">{digest.date}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className={[
            'no-drag focus-ring inline-flex items-center gap-1.5 rounded-[var(--radius-sm)]',
            'border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2.5 py-1.5',
            'text-[12px] font-medium text-[color:var(--color-ink)] transition-colors duration-[var(--duration-hover)]',
            'hover:border-[var(--color-hair-strong)]'
          ].join(' ')}
        >
          {copied ? (
            <>
              <Check size={12} aria-hidden="true" className="text-[color:var(--color-success)]" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy size={12} aria-hidden="true" />
              <span>Copy Digest</span>
            </>
          )}
        </button>
      </header>

      <p className="text-[11px] text-[color:var(--color-ink-3)] tabular-nums">
        {[
          `${digest.meetingCount} ${digest.meetingCount === 1 ? 'meeting' : 'meetings'}`,
          `${digest.memoCount} ${digest.memoCount === 1 ? 'memo' : 'memos'}`,
          ...(digest.dictationCount > 0
            ? [`${digest.dictationCount} ${digest.dictationCount === 1 ? 'dictation' : 'dictations'}`]
            : []),
          !partial ? total : digest.totalWords ? `at least ${total}` : 'words not read'
        ].join(' · ')}
      </p>

      {digest.blocks.length === 0 ? (
        <p className="rounded-[var(--radius-sm)] bg-[var(--color-chip-wash-quiet)] px-3 py-4 text-center text-[12px] text-[color:var(--color-ink-3)]">
          Nothing captured today.
        </p>
      ) : (
        <div className="flex flex-col gap-2.5">
          {digest.blocks.map((block) => (
            <div
              key={`${block.slotStart}-${block.slotEnd}`}
              className="rounded-[var(--radius-md)] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash-quiet)] p-2.5"
            >
              <div className="mb-1.5 text-[11px] font-medium text-[color:var(--color-ink-3)]">
                {block.slotStart} - {block.slotEnd}
              </div>
              <ul className="flex flex-col gap-1.5">
                {block.entries.map((entry) => {
                  const meta = kindMeta(entry.kind)
                  return (
                    <li key={entry.id} className="flex flex-col gap-0.5">
                      <div className="flex items-center gap-1.5 text-[12px]">
                        <span
                          className={['shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold', meta.badgeClass].join(
                            ' '
                          )}
                        >
                          {meta.label}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium text-[color:var(--color-ink)]">
                          {entry.title}
                        </span>
                        <span className="shrink-0 text-[11px] text-[color:var(--color-ink-3)]">
                          {entry.wordCount === undefined ? 'not read' : `${entry.wordCount}w`}
                        </span>
                      </div>
                      {entry.kind === 'memo'
                        ? memoBody(entry.id, entry.title, entry.preview, opened[entry.id])
                        : entry.preview && (
                            <p className="line-clamp-2 pl-1 text-[11px] leading-snug text-[color:var(--color-ink-3)]">
                              {entry.preview}
                            </p>
                          )}
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
        </div>
      )}

      <button
        type="button"
        aria-expanded={earlier !== null}
        className={`${SMALL_BUTTON} self-start`}
        onClick={() => void toggleEarlier()}
      >
        Earlier memos
      </button>
      {earlier &&
        (earlier.length === 0 ? (
          <p className="text-[11px] text-[color:var(--color-ink-3)]">No earlier memos.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {earlier.slice(0, earlierRows).map((memo) => (
              <li key={memo.id} className="flex flex-col gap-0.5">
                <div className="flex items-center gap-1.5 text-[12px]">
                  <span className="min-w-0 flex-1 truncate font-medium text-[color:var(--color-ink)]">
                    {memo.title}
                  </span>
                  <span className="shrink-0 text-[11px] text-[color:var(--color-ink-3)]">
                    {new Date(memo.createdAt).toLocaleDateString()}
                  </span>
                </div>
                {memoBody(memo.id, memo.title, memo.transcript, opened[memo.id])}
              </li>
            ))}
          </ul>
        ))}
      {earlier && earlier.length > earlierRows && (
        <button
          type="button"
          className={`${SMALL_BUTTON} self-start`}
          onClick={() => setEarlierRows((rows) => rows + EARLIER_ROWS)}
        >
          Show more of {earlier.length} memos
        </button>
      )}
      {memoError && (
        <p role="alert" className="text-[11px] text-[color:var(--color-ink-2)]">
          {memoError}
        </p>
      )}
    </section>
  )
}
