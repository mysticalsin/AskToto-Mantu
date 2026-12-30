import { useState } from 'react'
import { CalendarDays, Check, Copy } from 'lucide-react'
import { digestWordTotal, type DailyDigestEntryKind, type DailyDigestSummary } from '@shared/meeting-workflows'

export interface DailyDigestPanelProps {
  digest: DailyDigestSummary
  onCopyDigest?: (markdown: string) => void | Promise<void>
  className?: string
}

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
export function DailyDigestPanel({ digest, onCopyDigest, className = '' }: DailyDigestPanelProps): JSX.Element {
  const [copied, setCopied] = useState(false)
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
                      {entry.preview && (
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
    </section>
  )
}
