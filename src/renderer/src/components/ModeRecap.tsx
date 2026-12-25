/**
 * Mode-specific recap layout. Each kept mode renders its own section cards.
 * Key Q&A and Action items / Next steps render as structured, executive cards
 * with Q/A hierarchy, interactive completion checkboxes, and owner/deadline pills.
 * A retired id uses the kept mode it folded into. Used by Review and Act 2.
 */
import { useState, type MouseEvent } from 'react'
import { Check, Clock, ListChecks, MessageSquareText, Plus, User, X } from 'lucide-react'
import { recapLayoutFor, type RecapSectionDef } from '@shared/mode-recap'
import { BUILTIN_MODE_LABELS, type BuiltinMode } from '@shared/ipc'
import { canonicalizeModeId } from '@shared/meeting-mode'
import {
  classifyRecapSection,
  isEmptyRecapBody,
  isHiddenRecapSection,
  parseActionItems,
  parseInlineBold,
  parseQaEntries,
  parseTagsList,
  normalizeTagList,
  containsMarkdownTable,
  type ParsedActionItem,
  type RecapQaEntry
} from './recap-section-parser'
import { Markdown } from './Markdown'

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(target.closest('button, input, textarea, select, a, [data-no-dblclick-edit]'))
}

export interface ModeRecapSectionView {
  heading: string
  body: string
}

export function modeRecapSections(markdown: string, mode: string): ModeRecapSectionView[] {
  // Imports, older summaries and translated/custom headings need a lossless reader. The shared
  // layout is a presentation preference, not an allow-list of content that may reach the user.
  const headings = [...markdown.matchAll(/^##[ \t]+([^\n]+)$/gm)]
  const sections: ModeRecapSectionView[] = []
  const preamble = markdown.slice(0, headings[0]?.index ?? markdown.length).trim()
  if (preamble) sections.push({ heading: 'Notes', body: preamble })
  headings.forEach((match, index) => {
    const raw = match[1].trim()
    const colon = raw.search(/[:：]/)
    const heading = (colon > 0 ? raw.slice(0, colon) : raw).trim()
    const inline = colon > 0 ? raw.slice(colon + 1).trim() : ''
    const body = markdown.slice(match.index + match[0].length, headings[index + 1]?.index ?? markdown.length).trim()
    if (isHiddenRecapSection(heading)) return
    sections.push({ heading, body: [inline, body].filter(Boolean).join('\n') })
  })
  if (sections.length > 0) return sections
  const layout = recapLayoutFor(mode)
  return layout.map((s) => ({ heading: s.heading, body: '' }))
}

function RichText({ text }: { text: string }): JSX.Element {
  const segments = parseInlineBold(text)
  return (
    <>
      {segments.map((seg, i) =>
        seg.bold ? (
          <strong key={i} className="font-semibold text-[color:var(--color-ink)]">
            {seg.text}
          </strong>
        ) : (
          <span key={i}>{seg.text}</span>
        )
      )}
    </>
  )
}

function KeyQaSectionCard({ heading, body }: { heading: string; body: string }): JSX.Element {
  if (isEmptyRecapBody(body)) {
    return (
      <section className="glass-strong rounded-[14px] px-3.5 py-2.5" data-recap-section="qa">
        <div className="flex items-center gap-1.5">
          <MessageSquareText size={13} className="shrink-0 text-[color:var(--color-accent-2)]" />
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-accent-2)]">
            {heading}
          </p>
        </div>
        <p className="m-0 mt-1.5 text-[12.5px] italic text-[color:var(--color-ink-3)]">{body.trim()}</p>
      </section>
    )
  }

  const entries: RecapQaEntry[] = parseQaEntries(body)
  const qaCount = entries.filter((e) => e.kind === 'qa').length

  return (
    <section
      className="glass-strong rounded-[14px] border border-[var(--color-accent)]/20 px-3.5 py-3"
      data-recap-section="qa"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <MessageSquareText size={13} className="shrink-0 text-[color:var(--color-accent-2)]" />
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-accent-2)]">
            {heading}
          </p>
        </div>
        {qaCount > 0 && (
          <span
            data-qa-count={qaCount}
            className="rounded-full border border-[var(--color-accent-2)]/30 bg-[var(--color-accent-soft)] px-2 py-0.5 text-[10px] font-semibold tabular-nums text-[color:var(--color-accent-text)]"
          >
            {qaCount} {qaCount === 1 ? 'exchange' : 'exchanges'}
          </span>
        )}
      </div>

      <div className="mt-2.5 flex flex-col gap-2">
        {entries.map((entry, idx) =>
          entry.kind === 'qa' ? (
            <article
              key={idx}
              data-qa-card=""
              data-qa-unresolved={entry.unresolved ? 'true' : 'false'}
              className={[
                'rounded-[12px] border px-3 py-2.5 transition-colors',
                entry.unresolved
                  ? 'border-[var(--color-warn)]/30 bg-[var(--color-warn)]/[0.05]'
                  : 'border-[var(--color-hair)] bg-white/[0.03] hover:border-[var(--color-accent)]/35'
              ].join(' ')}
            >
              <div className="flex items-start gap-2">
                <span className="mt-0.5 inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-[6px] border border-[var(--color-accent-2)]/30 bg-[var(--color-accent-soft)] px-1 text-[10px] font-bold tracking-wide text-[color:var(--color-accent-text)]">
                  Q
                </span>
                <p className="m-0 text-[13px] font-semibold leading-snug text-[color:var(--color-ink)]">
                  <RichText text={entry.question} />
                </p>
              </div>
              <div
                className={[
                  'mt-2 ml-[8px] border-l-2 pl-3',
                  entry.unresolved ? 'border-[var(--color-warn)]/65' : 'border-[var(--color-accent)]/50'
                ].join(' ')}
              >
                <div className="flex flex-wrap items-baseline gap-1.5 text-[12.5px] leading-relaxed text-[color:var(--color-ink-2)]">
                  {entry.unresolved ? (
                    <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--color-warn)]/15 px-1.5 py-0.2 text-[10px] font-semibold uppercase tracking-wide text-[color:var(--color-warn)]">
                      Open
                    </span>
                  ) : (
                    <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-[color:var(--color-ink-3)]">
                      A
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <RichText text={entry.answer} />
                  </span>
                </div>
              </div>
            </article>
          ) : (
            <div
              key={idx}
              className="rounded-[10px] border border-[var(--color-hair)] bg-white/[0.02] px-3 py-2 text-[13px] leading-snug text-[color:var(--color-ink)]"
            >
              <RichText text={entry.text} />
            </div>
          )
        )}
      </div>
    </section>
  )
}

const actionItemsOf = (body: string): ParsedActionItem[] => (isEmptyRecapBody(body) ? [] : parseActionItems(body))

function ActionItemsSectionCard({
  heading,
  body,
  onToggle
}: {
  heading: string
  body: string
  onToggle?: (index: number, done: boolean) => void
}): JSX.Element {
  const items = actionItemsOf(body)
  // Ticks of a text that cannot be saved. With `onToggle` the text holds them, so a failed save shows.
  const [checkedMap, setCheckedMap] = useState<Record<number, boolean>>({})
  const isDone = (idx: number): boolean => (onToggle ? undefined : checkedMap[idx]) ?? items[idx]!.initialDone

  if (items.length === 0) {
    return (
      <section className="glass-strong rounded-[14px] px-3.5 py-2.5" data-recap-section="action">
        <div className="flex items-center gap-1.5">
          <ListChecks size={13} className="shrink-0 text-[color:var(--color-accent-2)]" />
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-accent-2)]">
            {heading}
          </p>
        </div>
        <p className="m-0 mt-1.5 text-[12.5px] italic text-[color:var(--color-ink-3)]">{body.trim()}</p>
      </section>
    )
  }

  const doneCount = items.reduce((acc, _item, idx) => acc + (isDone(idx) ? 1 : 0), 0)

  const toggleItem = (idx: number): void => {
    if (onToggle) onToggle(idx, !isDone(idx))
    else setCheckedMap((prev) => ({ ...prev, [idx]: !isDone(idx) }))
  }

  return (
    <section
      className="glass-strong rounded-[14px] border border-[var(--color-success)]/25 px-3.5 py-3"
      data-recap-section="action"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <ListChecks size={13} className="shrink-0 text-[color:var(--color-success)]" />
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-success)]">
            {heading}
          </p>
        </div>
        <span
          data-action-count={items.length}
          className={[
            'rounded-full border px-2 py-0.5 text-[10px] font-semibold tabular-nums',
            doneCount === items.length
              ? 'border-[var(--color-success)]/40 bg-[var(--color-success-soft)] text-[color:var(--color-success)]'
              : doneCount > 0
                ? 'border-[var(--color-success)]/30 bg-[var(--color-success-soft)] text-[color:var(--color-success)]'
                : 'border-[var(--color-hair)] bg-white/[0.06] text-[color:var(--color-ink-2)]'
          ].join(' ')}
        >
          {doneCount > 0
            ? `${doneCount}/${items.length} done`
            : `${items.length} ${items.length === 1 ? 'action' : 'actions'}`}
        </span>
      </div>

      <div className="mt-2.5 flex flex-col gap-1.5">
        {items.map((item, idx) => {
          const done = isDone(idx)
          return (
            <div
              key={idx}
              data-action-card=""
              data-action-done={done ? 'true' : 'false'}
              className={[
                'group flex items-start gap-2.5 rounded-[12px] border px-3 py-2.5 transition-all',
                done
                  ? 'border-[var(--color-success)]/35 bg-[var(--color-success-soft)]/50 opacity-80'
                  : 'border-[var(--color-hair)] bg-white/[0.03] hover:border-[var(--color-accent)]/35 hover:bg-white/[0.045]'
              ].join(' ')}
            >
              <button
                type="button"
                aria-label={done ? `Mark "${item.task}" not done` : `Mark "${item.task}" done`}
                aria-pressed={done}
                onClick={() => toggleItem(idx)}
                className={[
                  'no-drag focus-ring mt-0.5 grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border transition-colors',
                  done
                    ? 'border-[var(--color-success)] bg-[var(--color-success)] text-[color:var(--color-ink-invert,black)]'
                    : 'border-[var(--color-ink-3)]/55 bg-transparent text-transparent group-hover:border-[var(--color-success)]'
                ].join(' ')}
              >
                <Check size={11} strokeWidth={2.8} />
              </button>

              <div className="min-w-0 flex-1">
                <p
                  className={[
                    'm-0 text-[13px] font-medium leading-snug',
                    done ? 'line-through text-[color:var(--color-ink-3)]' : 'text-[color:var(--color-ink)]'
                  ].join(' ')}
                >
                  <RichText text={item.task} />
                </p>
                {(item.owner || item.due) && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {item.owner && (
                      <span
                        data-action-owner={item.owner}
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--color-accent-2)]/35 bg-[var(--color-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-accent-text)]"
                      >
                        <User size={10} className="shrink-0" />
                        <span>{item.owner}</span>
                      </span>
                    )}
                    {item.due && (
                      <span
                        data-action-due={item.due}
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--color-warn)]/35 bg-[var(--color-warn)]/15 px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-warn)]"
                      >
                        <Clock size={10} className="shrink-0" />
                        <span>{item.due}</span>
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function TagsSectionCard({
  heading,
  body,
  onTagsChange
}: {
  heading: string
  body: string
  onTagsChange?: (nextTags: string[]) => void
}): JSX.Element {
  const tags = parseTagsList(body)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')

  const commitDraft = (): void => {
    const pieces = draft
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (pieces.length > 0 && onTagsChange) {
      const next = normalizeTagList([...tags, ...pieces])
      if (next.length !== tags.length) onTagsChange(next)
    }
    setDraft('')
    setAdding(false)
  }

  const removeTag = (target: string): void => {
    if (!onTagsChange) return
    onTagsChange(tags.filter((t) => t.toLowerCase() !== target.toLowerCase()))
  }

  return (
    <section className="glass-strong rounded-[14px] px-3.5 py-2.5" data-recap-section="tags" data-no-dblclick-edit="">
      <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-accent-2)]">
        {heading}
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {tags.map((tag) => (
          <span
            key={tag}
            data-tag-chip={tag}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--color-hair)] bg-white/[0.05] px-2.5 py-0.5 text-[11.5px] font-medium text-[color:var(--color-ink-2)]"
          >
            <span>{tag}</span>
            {onTagsChange && (
              <button
                type="button"
                data-tag-remove={tag}
                aria-label={`Remove tag ${tag}`}
                onClick={(e) => {
                  e.stopPropagation()
                  removeTag(tag)
                }}
                className="no-drag focus-ring -mr-1 inline-flex h-4 w-4 items-center justify-center rounded-full text-[color:var(--color-ink-3)] transition-colors hover:bg-white/[0.12] hover:text-[color:var(--color-ink)]"
              >
                <X size={10} strokeWidth={2.4} />
              </button>
            )}
          </span>
        ))}
        {onTagsChange &&
          (adding ? (
            <input
              type="text"
              data-tag-input=""
              value={draft}
              autoFocus
              maxLength={40}
              placeholder="New tag…"
              aria-label="Add a tag"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitDraft}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault()
                  e.stopPropagation()
                  commitDraft()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setDraft('')
                  setAdding(false)
                }
              }}
              className="no-drag focus-ring h-[24px] w-[112px] rounded-full border border-[var(--color-accent-2)]/50 bg-white/[0.07] px-2.5 text-[11.5px] text-[color:var(--color-ink)] placeholder:text-[color:var(--color-ink-3)]"
            />
          ) : (
            <button
              type="button"
              data-tag-add=""
              aria-label="Add tag"
              onClick={(e) => {
                e.stopPropagation()
                setAdding(true)
              }}
              className="no-drag focus-ring inline-flex items-center gap-1 rounded-full border border-dashed border-[var(--color-accent-2)]/40 bg-[var(--color-accent-soft)]/50 px-2.5 py-0.5 text-[11px] font-medium text-[color:var(--color-accent-text)] transition-colors hover:border-[var(--color-accent-2)] hover:bg-[var(--color-accent-soft)]"
            >
              <Plus size={10} strokeWidth={2.5} />
              <span>Add tag</span>
            </button>
          ))}
      </div>
    </section>
  )
}

function escapeRawHtmlTags(md: string): string {
  return md.replace(/<(\/?[a-zA-Z][^\n>]*>)/g, (match, inner: string) =>
    /^https?:\/\//i.test(inner) ? match : `&lt;${inner.slice(0, -1)}&gt;`
  )
}

function DefaultSectionCard({ heading, body }: { heading: string; body: string }): JSX.Element {
  return (
    <section className="glass-strong rounded-[14px] px-3.5 py-2.5">
      <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-accent-2)]">
        {heading}
      </p>
      <div className="mt-1.5 text-[13px] leading-snug text-[color:var(--color-ink)]">
        <Markdown>{escapeRawHtmlTags(body)}</Markdown>
      </div>
    </section>
  )
}

export function ModeRecapView({
  mode,
  sections,
  title,
  editable,
  onDoubleClickEdit,
  onTagsChange,
  onActionToggle
}: {
  mode: string
  sections: ModeRecapSectionView[]
  title?: string
  editable?: boolean
  onDoubleClickEdit?: () => void
  onTagsChange?: (nextTags: string[]) => void
  onActionToggle?: (index: number, done: boolean) => void
}): JSX.Element {
  const shown = canonicalizeModeId(mode) || 'general'
  const label = Object.prototype.hasOwnProperty.call(BUILTIN_MODE_LABELS, shown)
    ? BUILTIN_MODE_LABELS[shown as BuiltinMode]
    : 'Métis'
  const layout: readonly RecapSectionDef[] = recapLayoutFor(shown)
  const ranks = new Map(layout.map((section, index) => [section.heading.toLowerCase(), index]))
  // Known sections keep the mode's usual order. Everything else follows in source order, including
  // repeated headings: a Map keyed by heading used to overwrite their earlier bodies silently.
  const ordered = sections
    .map((section, index) => ({ ...section, index, rank: ranks.get(section.heading.toLowerCase()) ?? layout.length }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)

  // An item's number counts the action sections as written, not as laid out here.
  const actionOffsets = new Map<number, number>()
  let actionCount = 0
  sections.forEach((s, index) => {
    if (classifyRecapSection(s.heading) !== 'action') return
    actionOffsets.set(index, actionCount)
    actionCount += actionItemsOf(s.body).length
  })

  const hasTagsSection = ordered.some((s) => Boolean(s.body) && classifyRecapSection(s.heading) === 'tags')

  const handleDoubleClick = (e: MouseEvent<HTMLDivElement>): void => {
    if (!onDoubleClickEdit || isInteractiveTarget(e.target)) return
    onDoubleClickEdit()
  }

  return (
    <div
      className={[
        'mode-recap flex w-full flex-col gap-2.5 text-left',
        editable && onDoubleClickEdit ? 'cursor-text' : ''
      ].join(' ')}
      data-mode={shown}
      data-recap-editable={editable ? 'true' : undefined}
      onDoubleClick={onDoubleClickEdit ? handleDoubleClick : undefined}
      title={editable && onDoubleClickEdit ? 'Double-click to edit summary' : undefined}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]">
          {title ?? `${label} summary`}
        </div>
        {editable && onDoubleClickEdit && (
          <span className="text-[10.5px] text-[color:var(--color-ink-3)]/80">Double-click to edit</span>
        )}
      </div>
      {ordered.map((s) => {
        if (!s.body || isHiddenRecapSection(s.heading)) return null
        const kind = classifyRecapSection(s.heading)
        const key = `${s.heading}-${s.index}`
        if (kind === 'qa') return <KeyQaSectionCard key={key} heading={s.heading} body={s.body} />
        if (kind === 'action') {
          const offset = actionOffsets.get(s.index)!
          const toggle =
            onActionToggle && !containsMarkdownTable(s.body)
              ? (idx: number, done: boolean) => onActionToggle(offset + idx, done)
              : undefined
          return <ActionItemsSectionCard key={key} heading={s.heading} body={s.body} onToggle={toggle} />
        }
        if (kind === 'tags')
          return <TagsSectionCard key={key} heading={s.heading} body={s.body} onTagsChange={onTagsChange} />
        return <DefaultSectionCard key={key} heading={s.heading} body={s.body} />
      })}
      {!hasTagsSection && onTagsChange && <TagsSectionCard heading="Tags" body="" onTagsChange={onTagsChange} />}
    </div>
  )
}
