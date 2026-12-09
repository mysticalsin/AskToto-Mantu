import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, Copy, ExternalLink, Newspaper, Pin, RefreshCw, Search } from 'lucide-react'
import {
  citationOf,
  shortDate,
  type IntelBrief,
  type IntelBullet,
  type IntelTestReply
} from '@shared/live-coach/company-intel'
import { safeHref } from '@shared/safe-url'

export interface RecentMeetingRef {
  id: string
  title: string
  date?: string
}

export type PrepDossierState =
  | { phase: 'idle' }
  | { phase: 'loading'; company: string }
  | { phase: 'needs-sources'; company: string }
  | { phase: 'ready'; company: string; brief: IntelBrief; openers: readonly string[] }
  | { phase: 'empty'; company: string }
  | { phase: 'error'; company: string }

export interface CompanyPrepPanelProps {
  initialCompany?: string
  recentMeetings?: readonly RecentMeetingRef[]
  onOpenMeeting?: (id: string) => void
  lookupCompany?: (company: string) => Promise<IntelTestReply>
  onEnableMajorMedia?: () => Promise<void>
  onPinToScratchpad?: (text: string) => void
  onBack?: () => void
}

const BUTTON =
  'no-drag cl-focus inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-3 py-1 text-[12px] font-medium text-[color:var(--color-ink)] transition-colors hover:border-[var(--color-hair-strong)] hover:bg-[var(--color-re-fill-10)] disabled:opacity-50'
const PRIMARY_BUTTON =
  'no-drag cl-focus inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--color-hair-strong)] bg-[var(--cl-primary)] px-3 py-1 text-[12px] font-medium text-[color:var(--cl-primary-foreground)] transition-opacity hover:opacity-90 disabled:opacity-50'
const SECTION_CARD =
  'flex flex-col gap-1.5 rounded-[10px] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash-quiet)] px-3 py-2.5'
const SECTION_HEADING =
  'text-[11px] font-semibold uppercase tracking-wider text-[color:var(--color-ink-3)]'
const LINE = 'text-[13px] leading-relaxed text-[color:var(--color-ink)]'
const CITATION_PILL =
  'inline-flex items-center rounded-full border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] px-2 py-px text-[11px] text-[color:var(--color-ink-3)]'
const CITATION_LINK =
  'no-drag cl-focus inline-flex items-center gap-1 rounded-full border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] px-2 py-px text-[11px] text-[color:var(--color-ink-2)] transition-colors hover:border-[var(--color-hair-strong)] hover:text-[color:var(--color-ink)]'

const FUNDING_RE = /\b(fund(?:ed|ing)|raise[sd]?|series\s+[a-f]|invest(?:ment|ed|ing|or))\b/i
const MA_RE = /\b(acquir(?:e[sd]?|ing)|acquisition|merger|buyout)\b/i
const HIRING_RE = /\b(hir(?:ing|es|ed)|open roles?|headcount|engineers)\b/i
const LAUNCH_RE = /\b(launch(?:es|ed)?|expand(?:s|ed|ing)?|expansion|partner(?:ship|s|ed)?|contract|unveil(?:s|ed)?|opens?|hub|region)\b/i
const FINANCIAL_RE = /\b(cost|cut(?:s|ting)?|layoff|restructur(?:e|ing)|earnings|revenue|results|cfo|ceo|steps down)\b/i
const FILING_RE = /\b(8-k|10-k|10-q|filing|current report)\b/i

function cleanHeadline(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').replace(/["'`]+/g, '').trim().replace(/[.?!:;]+$/, '')
  return collapsed.length <= 78 ? collapsed : `${collapsed.slice(0, 75).trimEnd()}...`
}

function openerForBullet(bullet: IntelBullet): string {
  const topic = cleanHeadline(bullet.text)
  const source = bullet.sourceName
  const date = shortDate(bullet.date)
  if (bullet.sourceId === 'job-boards' || HIRING_RE.test(bullet.text)) {
    return `Noticed the hiring activity on ${source} (${topic}); where is your team scaling fastest right now?`
  }
  if (bullet.sourceId === 'sec-edgar' || FILING_RE.test(bullet.text)) {
    return `Reviewed the ${source} filing from ${date} (${topic}); which priorities from that update affect your group most?`
  }
  if (FUNDING_RE.test(bullet.text)) {
    return `Saw ${source} report "${topic}"; how is that new investment shaping your roadmap over the next two quarters?`
  }
  if (MA_RE.test(bullet.text)) {
    return `Read the ${source} update on "${topic}"; how is the transition affecting your immediate priorities?`
  }
  if (FINANCIAL_RE.test(bullet.text)) {
    return `Noticed the ${source} coverage on "${topic}"; what measurable outcomes matter most to leadership this quarter?`
  }
  if (LAUNCH_RE.test(bullet.text)) {
    return `Saw the ${source} piece on "${topic}"; how does that initiative connect to your team's goals this year?`
  }
  return `Caught the recent ${source} piece on "${topic}"; how is that playing out on your side?`
}

/** Synthesizes up to 3 natural conversation openers directly from verified headlines without an extra model call. */
export function buildConversationOpeners(brief: IntelBrief): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const bullet of brief.bullets) {
    if (!bullet.text.trim()) continue
    const line = openerForBullet(bullet)
    const key = line.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(line)
    if (out.length >= 3) break
  }
  return out
}

/** Formats a verified company brief and its openers into clean plain text for the clipboard or Scratchpad. */
export function formatBriefForClipboard(
  company: string,
  brief: IntelBrief,
  openers: readonly string[]
): string {
  const title = company.trim() || brief.company
  const lines: string[] = [`Company prep: ${title}`]
  if (brief.bullets.length > 0) {
    lines.push('', 'Verified headlines:')
    for (const b of brief.bullets) {
      const tipPart = b.tip ? ` (${b.tip})` : ''
      lines.push(`- ${b.text} [${citationOf(b)}]${tipPart} ${b.url}`)
    }
  }
  if (openers.length > 0) {
    lines.push('', 'Conversation openers:')
    openers.forEach((line, idx) => {
      lines.push(`${idx + 1}. ${line}`)
    })
  }
  return lines.join('\n')
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchMeetings(
  meetings: readonly RecentMeetingRef[] | undefined,
  company: string
): RecentMeetingRef[] {
  const trimmed = company.trim()
  if (!meetings || meetings.length === 0 || trimmed.length < 2) return []
  const pattern = new RegExp(`\\b${escapeRegex(trimmed).replace(/\s+/g, '\\s+')}\\b`, 'i')
  return meetings.filter((m) => pattern.test(m.title))
}

function defaultLookupCompany(company: string): Promise<IntelTestReply> {
  const ask = typeof window !== 'undefined' ? window.toto?.liveCoach?.intelTest : undefined
  if (!ask) return Promise.resolve({ kind: 'off', brief: null })
  return ask(company)
}

export function CompanyPrepPanel({
  initialCompany = '',
  recentMeetings,
  onOpenMeeting,
  lookupCompany,
  onEnableMajorMedia,
  onPinToScratchpad,
  onBack
}: CompanyPrepPanelProps): JSX.Element {
  const [input, setInput] = useState(initialCompany)
  const [state, setState] = useState<PrepDossierState>({ phase: 'idle' })
  const [enabling, setEnabling] = useState(false)
  const [copied, setCopied] = useState(false)
  const [pinned, setPinned] = useState(false)

  const attemptRef = useRef(0)
  const mountedRef = useRef(true)
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lookupRef = useRef(lookupCompany)
  lookupRef.current = lookupCompany

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      attemptRef.current += 1
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current)
    }
  }, [])

  const runLookup = useCallback(async (rawCompany: string): Promise<void> => {
    const company = rawCompany.trim()
    if (company.length < 2) return
    const attempt = ++attemptRef.current
    setCopied(false)
    setPinned(false)
    setState({ phase: 'loading', company })
    const ask = lookupRef.current ?? defaultLookupCompany
    try {
      const reply = await ask(company)
      if (!mountedRef.current || attemptRef.current !== attempt) return
      if (reply.kind === 'off') {
        setState({ phase: 'needs-sources', company })
        return
      }
      if (reply.kind === 'ready' && reply.brief && reply.brief.bullets.length > 0) {
        const openers = buildConversationOpeners(reply.brief)
        setState({ phase: 'ready', company: reply.brief.company || company, brief: reply.brief, openers })
        return
      }
      setState({ phase: 'empty', company })
    } catch {
      if (!mountedRef.current || attemptRef.current !== attempt) return
      setState({ phase: 'error', company })
    }
  }, [])

  useEffect(() => {
    const trimmed = initialCompany.trim()
    setInput(initialCompany)
    if (trimmed.length >= 2) {
      void runLookup(trimmed)
    }
  }, [initialCompany, runLookup])

  const activeCompany = state.phase === 'idle' ? input.trim() : state.company
  const matchedMeetings = useMemo(
    () => matchMeetings(recentMeetings, activeCompany),
    [recentMeetings, activeCompany]
  )

  const handleEnableSources = useCallback(async (): Promise<void> => {
    if (!onEnableMajorMedia || enabling) return
    const target = state.phase === 'needs-sources' ? state.company : input.trim()
    setEnabling(true)
    try {
      await onEnableMajorMedia()
      if (!mountedRef.current) return
      setEnabling(false)
      if (target.length >= 2) {
        await runLookup(target)
      }
    } catch {
      if (!mountedRef.current) return
      setEnabling(false)
      setState({ phase: 'error', company: target })
    }
  }, [enabling, input, onEnableMajorMedia, runLookup, state])

  const handleCopy = useCallback((): void => {
    if (state.phase !== 'ready') return
    const text = formatBriefForClipboard(state.company, state.brief, state.openers)
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => undefined)
    }
    setCopied(true)
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current)
    feedbackTimerRef.current = setTimeout(() => setCopied(false), 1500)
  }, [state])

  const handlePin = useCallback((): void => {
    if (state.phase !== 'ready' || !onPinToScratchpad) return
    const text = formatBriefForClipboard(state.company, state.brief, state.openers)
    onPinToScratchpad(text)
    setPinned(true)
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current)
    feedbackTimerRef.current = setTimeout(() => setPinned(false), 1500)
  }, [onPinToScratchpad, state])

  const sourceCount =
    state.phase === 'ready' ? new Set(state.brief.bullets.map((b) => b.sourceName)).size : 0
  const sourceCountLabel = sourceCount === 1 ? '1 source' : `${sourceCount} sources`

  return (
    <section
      aria-label="Company prep"
      data-company-prep-panel
      data-prep-phase={state.phase}
      className="no-drag flex w-full flex-col gap-3 p-3 text-[color:var(--color-ink)]"
    >
      <div className="flex items-center gap-2">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to commands"
            className={BUTTON}
          >
            <ArrowLeft size={13} aria-hidden="true" />
            <span>Back</span>
          </button>
        )}
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-[10px] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2.5 py-1.5">
          <Search size={14} className="shrink-0 text-[color:var(--color-ink-3)]" aria-hidden="true" />
          <input
            type="text"
            aria-label="Company name"
            value={input}
            maxLength={80}
            autoFocus
            placeholder="Type a company name (e.g. Airbus, Stripe)"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void runLookup(input)
              }
            }}
            className="no-drag min-w-0 flex-1 bg-transparent text-[13px] text-[color:var(--color-ink)] placeholder:text-[color:var(--color-ink-3)] focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={() => void runLookup(input)}
          disabled={state.phase === 'loading' || input.trim().length < 2}
          className={PRIMARY_BUTTON}
        >
          Go
        </button>
      </div>

      {state.phase === 'idle' && (
        <div className={SECTION_CARD}>
          <p className="text-[12px] text-[color:var(--color-ink-2)]">
            Enter a company name to pull cited headlines and conversation openers from major media.
          </p>
        </div>
      )}

      {state.phase === 'loading' && (
        <div role="status" aria-live="polite" className={SECTION_CARD}>
          <p className="text-[12px] text-[color:var(--color-ink-2)]">
            {`Looking up ${state.company}...`}
          </p>
        </div>
      )}

      {state.phase === 'needs-sources' && (
        <div className={SECTION_CARD} data-prep-needs-sources>
          <p className="text-[12px] text-[color:var(--color-ink-2)]">
            Major media sources are currently off for Company Prep.
          </p>
          {onEnableMajorMedia && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => void handleEnableSources()}
                disabled={enabling}
                className={PRIMARY_BUTTON}
              >
                <Newspaper size={13} aria-hidden="true" />
                <span>{enabling ? 'Enabling...' : 'Enable major media sources'}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {state.phase === 'empty' && (
        <div className={SECTION_CARD} data-prep-empty>
          <p className="text-[12px] text-[color:var(--color-ink-2)]">
            {`No recent verified coverage found for ${state.company}.`}
          </p>
        </div>
      )}

      {state.phase === 'error' && (
        <div className={SECTION_CARD} data-prep-error>
          <p className="text-[12px] text-[color:var(--color-ink-2)]">
            {`Could not complete the lookup for ${state.company}.`}
          </p>
          <div className="pt-1">
            <button
              type="button"
              onClick={() => void runLookup(state.company)}
              className={BUTTON}
            >
              <RefreshCw size={12} aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        </div>
      )}

      {state.phase === 'ready' && (
        <div className="flex flex-col gap-2.5" data-prep-ready>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight text-[color:var(--color-ink)]">
                {state.company}
              </h2>
              <span data-prep-source-count className={CITATION_PILL}>
                {sourceCountLabel}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button type="button" onClick={handleCopy} className={BUTTON}>
                {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                <span>{copied ? 'Copied' : 'Copy brief'}</span>
              </button>
              {onPinToScratchpad && (
                <button type="button" onClick={handlePin} className={BUTTON}>
                  {pinned ? <Check size={12} aria-hidden="true" /> : <Pin size={12} aria-hidden="true" />}
                  <span>{pinned ? 'Pinned' : 'Pin to scratchpad'}</span>
                </button>
              )}
            </div>
          </div>

          <div className={SECTION_CARD}>
            <h3 className={SECTION_HEADING}>Verified headlines</h3>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {state.brief.bullets.map((bullet, idx) => {
                const href = safeHref(bullet.url)
                const label = citationOf(bullet)
                return (
                  <li key={`${bullet.url}-${idx}`} className={LINE}>
                    <span>{bullet.text} </span>
                    {href ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-prep-citation-link
                        aria-label={`Open ${label}`}
                        onClick={(e) => e.stopPropagation()}
                        className={CITATION_LINK}
                      >
                        <span>{label}</span>
                        <ExternalLink size={10} aria-hidden="true" />
                      </a>
                    ) : (
                      <span className={CITATION_PILL}>{label}</span>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>

          {state.openers.length > 0 && (
            <div className={SECTION_CARD}>
              <h3 className={SECTION_HEADING}>Conversation openers</h3>
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {state.openers.map((opener, idx) => (
                  <li key={`opener-${idx}`} className={LINE}>
                    {opener}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {matchedMeetings.length > 0 && (
        <div className={SECTION_CARD} data-prep-meetings>
          <h3 className={SECTION_HEADING}>Past meetings</h3>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {matchedMeetings.map((meeting) => (
              <li key={meeting.id}>
                <button
                  type="button"
                  onClick={() => onOpenMeeting?.(meeting.id)}
                  className="no-drag cl-focus flex w-full items-center justify-between gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12px] text-[color:var(--color-ink)] transition-colors hover:bg-[var(--color-re-fill-10)]"
                >
                  <span className="truncate font-medium">{meeting.title}</span>
                  {meeting.date && (
                    <span className="shrink-0 text-[11px] text-[color:var(--color-ink-3)]">
                      {meeting.date}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
