import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, Copy, ExternalLink, Newspaper, Pin, RefreshCw, Search } from 'lucide-react'
import {
  citationOf,
  shortDate,
  type IntelBrief,
  type IntelBullet,
  type IntelTestReply
} from '@shared/live-coach/company-intel'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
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
  | { phase: 'empty'; company: string; failed?: readonly string[]; unasked?: boolean }
  | { phase: 'error'; company: string }

export interface CompanyPrepPanelProps {
  initialCompany?: string
  recentMeetings?: readonly RecentMeetingRef[]
  onOpenMeeting?: (id: string) => void
  lookupCompany?: (company: string) => Promise<IntelTestReply>
  onEnableMajorMedia?: () => Promise<void>
  onPinToScratchpad?: (text: string) => void
  onBack?: () => void
  compact?: boolean
}

const BUTTON =
  'no-drag cl-focus inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-3 py-1 text-[12px] font-medium text-[color:var(--color-ink)] transition-colors hover:border-[var(--color-hair-strong)] hover:bg-[var(--color-re-fill-10)] disabled:opacity-50'
const COMPACT_BUTTON =
  'no-drag cl-focus inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-ink)] transition-colors hover:border-[var(--color-hair-strong)] hover:bg-[var(--color-re-fill-10)] disabled:opacity-50'
const PRIMARY_BUTTON =
  'no-drag cl-focus inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--color-hair-strong)] bg-[var(--cl-primary)] px-3 py-1 text-[12px] font-medium text-[color:var(--cl-primary-foreground)] transition-opacity hover:opacity-90 disabled:opacity-50'
const SECTION_CARD =
  'flex flex-col gap-1.5 rounded-[10px] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash-quiet)] px-3 py-2.5'
const COMPACT_SECTION_CARD =
  'flex flex-col gap-1 rounded-[10px] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash-quiet)] px-2.5 py-1.5'
const SECTION_HEADING = 'text-[11px] font-semibold uppercase tracking-wider text-[color:var(--color-ink-3)]'
const LINE = 'text-[13px] leading-relaxed text-[color:var(--color-ink)]'
const COMPACT_LINE = 'text-[12px] leading-[1.35] text-[color:var(--color-ink)]'
const EXPAND_BUTTON =
  'no-drag cl-focus mt-0.5 self-start rounded-full px-1.5 py-0.5 text-[11px] font-medium text-[color:var(--color-ink-2)] transition-colors hover:text-[color:var(--color-ink)]'
const CITATION_PILL =
  'inline-flex items-center rounded-full border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] px-2 py-px text-[11px] text-[color:var(--color-ink-3)]'
const CITATION_LINK =
  'no-drag cl-focus inline-flex items-center gap-1 rounded-full border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] px-2 py-px text-[11px] text-[color:var(--color-ink-2)] transition-colors hover:border-[var(--color-hair-strong)] hover:text-[color:var(--color-ink)]'

const NEWS_OFF = 'Major media sources are currently off for Company Prep.'

const couldNotReach = (sources: readonly string[]): string =>
  LIVE_COACH_COPY.intel.testFailed.replace('{sources}', sources.join(', '))

/** What a brief without headlines says. "Found none" only where news was searched and the sources answered. */
function noNewsLine(brief: IntelBrief, company: string): string {
  if (brief.news === 'off') return NEWS_OFF
  if (brief.news === 'unasked') return LIVE_COACH_COPY.intel.testUnasked
  return brief.unreached?.length
    ? couldNotReach(brief.unreached)
    : `No recent major-media headlines found for ${company}.`
}

const FUNDING_RE = /\b(fund(?:ed|ing)|raise[sd]?|series\s+[a-f]|invest(?:ment|ed|ing|or))\b/i
const MA_RE = /\b(acquir(?:e[sd]?|ing)|acquisition|merger|buyout)\b/i
const HIRING_RE = /\b(hir(?:ing|es|ed)|open roles?|headcount|engineers)\b/i
const LAUNCH_RE =
  /\b(launch(?:es|ed)?|expand(?:s|ed|ing)?|expansion|partner(?:ship|s|ed)?|contract|unveil(?:s|ed)?|opens?|hub|region)\b/i
const FINANCIAL_RE = /\b(cost|cut(?:s|ting)?|layoff|restructur(?:e|ing)|earnings|revenue|results|cfo|ceo|steps down)\b/i
const FILING_RE = /\b(8-k|10-k|10-q|filing|current report)\b/i

function cleanHeadline(raw: string): string {
  const collapsed = raw
    .replace(/\s+/g, ' ')
    .replace(/["'`]+/g, '')
    .trim()
    .replace(/[.?!:;]+$/, '')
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

/** Formats a verified company brief (and executive dossier when present) into clean plain text for the clipboard or Scratchpad. */
export function formatBriefForClipboard(company: string, brief: IntelBrief, openers: readonly string[]): string {
  const title = company.trim() || brief.company
  const lines: string[] = [`Company prep: ${title}`]
  if (brief.dossier) {
    const { dossier } = brief
    lines.push('', 'News recap:')
    if (brief.bullets.length > 0) {
      for (const b of brief.bullets) {
        const tipPart = b.tip ? ` (${b.tip})` : ''
        lines.push(`- ${b.text} [${citationOf(b)}]${tipPart} ${b.url}`)
      }
    } else if (dossier.newsRecap.length > 0) {
      for (const item of dossier.newsRecap) lines.push(`- ${item}`)
    } else {
      lines.push(`- ${noNewsLine(brief, title)}`)
    }

    lines.push('', `${memoryHeading(dossier.memoryContext)}:`)
    if (dossier.memoryContext.length > 0) {
      for (const mem of dossier.memoryContext) {
        const datePart = mem.date ? ` (${shortDate(mem.date)})` : ''
        const tag = mem.source === 'research' ? 'Research, ' : ''
        lines.push(`- ${tag}${mem.title}${datePart}: ${mem.summary}`)
      }
    } else {
      lines.push(`- No prior meetings or notes found for ${title} yet.`)
    }

    if (dossier.howToWorkWithThem.length > 0) {
      lines.push('', 'How we can work with them:')
      for (const angle of dossier.howToWorkWithThem) {
        lines.push(`- ${angle}`)
      }
    }

    if (dossier.callGamePlan.length > 0) {
      lines.push('', 'How to tackle the call:')
      dossier.callGamePlan.forEach((move, idx) => {
        lines.push(`${idx + 1}. ${move}`)
      })
    }
    return lines.join('\n')
  }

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

function hasBriefContent(brief: IntelBrief): boolean {
  if (brief.bullets.length > 0) return true
  const d = brief.dossier
  return Boolean(d && (d.memoryContext.length > 0 || d.newsRecap.length > 0 || d.howToWorkWithThem.length > 0))
}

function splitLabeledMove(text: string): { label: string | null; body: string } {
  const m = /^(Opening hook|Discovery angle|Watch-out|Next step):\s*(.+)$/i.exec(text)
  if (!m) return { label: null, body: text }
  return { label: m[1]!, body: m[2]! }
}

/** Research is named as such: it is not a past conversation with the company. */
function memoryHeading(items: readonly { source: string }[]): string {
  const research = items.some((item) => item.source === 'research')
  return `Mantu Intelligence & past conversations${research ? ', and research' : ''}`
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchMeetings(meetings: readonly RecentMeetingRef[] | undefined, company: string): RecentMeetingRef[] {
  const trimmed = company.trim()
  if (!meetings || meetings.length === 0 || trimmed.length < 2) return []
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_])${escapeRegex(trimmed).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}_])`,
    'iu'
  )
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
  onBack,
  compact = false
}: CompanyPrepPanelProps): JSX.Element {
  const [input, setInput] = useState(initialCompany)
  const [state, setState] = useState<PrepDossierState>({ phase: 'idle' })
  const [refreshing, setRefreshing] = useState(false)
  const [enabling, setEnabling] = useState(false)
  const [copied, setCopied] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [showAllHeadlines, setShowAllHeadlines] = useState(false)
  const [showAllOpeners, setShowAllOpeners] = useState(false)

  const attemptRef = useRef(0)
  const mountedRef = useRef(true)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pinTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lookupRef = useRef(lookupCompany)
  lookupRef.current = lookupCompany
  const stateRef = useRef(state)
  stateRef.current = state
  const lastAutoCompanyRef = useRef('')

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      attemptRef.current += 1
      lastAutoCompanyRef.current = ''
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      if (pinTimerRef.current) clearTimeout(pinTimerRef.current)
    }
  }, [])

  const runLookup = useCallback(async (rawCompany: string): Promise<void> => {
    const company = rawCompany.trim()
    if (company.length < 2) return
    const attempt = ++attemptRef.current
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
    if (pinTimerRef.current) {
      clearTimeout(pinTimerRef.current)
      pinTimerRef.current = null
    }
    setCopied(false)
    setPinned(false)
    if (stateRef.current.phase === 'ready') {
      setRefreshing(true)
    } else {
      setRefreshing(false)
      setState({ phase: 'loading', company })
    }
    const ask = lookupRef.current ?? defaultLookupCompany
    try {
      const reply = await ask(company)
      if (!mountedRef.current || attemptRef.current !== attempt) return
      setRefreshing(false)
      setShowAllHeadlines(false)
      setShowAllOpeners(false)
      if (reply.kind === 'off') {
        setState({ phase: 'needs-sources', company })
        return
      }
      if (reply.kind === 'ready' && reply.brief && hasBriefContent(reply.brief)) {
        const openers = buildConversationOpeners(reply.brief)
        setState({ phase: 'ready', company: reply.brief.company || company, brief: reply.brief, openers })
        return
      }
      setState({ phase: 'empty', company, failed: reply.failed, unasked: reply.unasked })
    } catch {
      if (!mountedRef.current || attemptRef.current !== attempt) return
      setRefreshing(false)
      setState({ phase: 'error', company })
    }
  }, [])

  useEffect(() => {
    const trimmed = initialCompany.trim()
    const normalized = trimmed.toLowerCase()
    if (normalized === lastAutoCompanyRef.current) return
    lastAutoCompanyRef.current = normalized
    setInput(trimmed)
    if (trimmed.length >= 2) {
      void runLookup(trimmed)
    }
  }, [initialCompany, runLookup])

  const activeCompany = state.phase === 'idle' ? input.trim() : state.company
  const matchedMeetings = useMemo(() => matchMeetings(recentMeetings, activeCompany), [recentMeetings, activeCompany])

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
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null
      setCopied(false)
    }, 1500)
  }, [state])

  const handlePin = useCallback((): void => {
    if (state.phase !== 'ready' || !onPinToScratchpad) return
    const text = formatBriefForClipboard(state.company, state.brief, state.openers)
    onPinToScratchpad(text)
    setPinned(true)
    if (pinTimerRef.current) clearTimeout(pinTimerRef.current)
    pinTimerRef.current = setTimeout(() => {
      pinTimerRef.current = null
      setPinned(false)
    }, 1500)
  }, [onPinToScratchpad, state])

  const dossier = state.phase === 'ready' ? state.brief.dossier : undefined
  const sourceCount = state.phase === 'ready' ? new Set(state.brief.bullets.map((b) => b.sourceName)).size : 0
  const memoryCount = dossier?.memoryContext.length ?? 0
  const sourceCountLabel =
    sourceCount > 0
      ? sourceCount === 1
        ? '1 source'
        : `${sourceCount} sources`
      : memoryCount === 1
        ? '1 note'
        : `${memoryCount} notes`
  const isLoading = state.phase === 'loading' || refreshing
  const cardClass = compact ? COMPACT_SECTION_CARD : SECTION_CARD
  const lineClass = compact ? COMPACT_LINE : LINE
  const actionButtonClass = compact ? COMPACT_BUTTON : BUTTON
  const headlineCap = dossier ? (compact ? 3 : 4) : compact ? 3 : Infinity
  const visibleBullets =
    state.phase === 'ready'
      ? !showAllHeadlines && Number.isFinite(headlineCap)
        ? state.brief.bullets.slice(0, headlineCap)
        : state.brief.bullets
      : []
  const hiddenBulletCount = state.phase === 'ready' ? state.brief.bullets.length - visibleBullets.length : 0
  const showHeadlineToggle =
    state.phase === 'ready' &&
    Number.isFinite(headlineCap) &&
    (hiddenBulletCount > 0 || (showAllHeadlines && state.brief.bullets.length > headlineCap))
  const visibleOpeners =
    state.phase === 'ready' ? (compact && !showAllOpeners ? state.openers.slice(0, 2) : state.openers) : []
  const hiddenOpenerCount = state.phase === 'ready' ? state.openers.length - visibleOpeners.length : 0

  return (
    <section
      aria-label="Company prep"
      data-company-prep-panel
      data-prep-phase={state.phase}
      data-prep-loading={isLoading ? 'true' : 'false'}
      className={
        compact
          ? 'no-drag flex w-full flex-col gap-2 p-0 text-[color:var(--color-ink)]'
          : 'no-drag flex w-full flex-col gap-3 p-3 text-[color:var(--color-ink)]'
      }
    >
      <div className="flex items-center gap-1.5">
        {onBack && (
          <button type="button" onClick={onBack} aria-label="Back to commands" className={BUTTON}>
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
          data-prep-go
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void runLookup(input)}
          disabled={isLoading || input.trim().length < 2}
          className={PRIMARY_BUTTON}
        >
          {refreshing ? '...' : 'Go'}
        </button>
      </div>

      {state.phase === 'idle' && (
        <div className={cardClass}>
          <p className="text-[12px] text-[color:var(--color-ink-2)]">
            Enter a company name to pull cited headlines and conversation openers from major media.
          </p>
        </div>
      )}

      {state.phase === 'loading' && (
        <div role="status" aria-live="polite" className={cardClass}>
          <p className="text-[12px] text-[color:var(--color-ink-2)]">{`Looking up ${state.company}...`}</p>
        </div>
      )}

      {state.phase === 'needs-sources' && (
        <div className={cardClass} data-prep-needs-sources>
          <p className="text-[12px] text-[color:var(--color-ink-2)]">{NEWS_OFF}</p>
          {onEnableMajorMedia && (
            <div className="pt-1">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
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
        <div className={cardClass} data-prep-empty>
          <p className="text-[12px] text-[color:var(--color-ink-2)]">
            {state.failed?.length
              ? couldNotReach(state.failed)
              : state.unasked
                ? LIVE_COACH_COPY.intel.testUnasked
                : `No recent verified coverage found for ${state.company}.`}
          </p>
        </div>
      )}

      {state.phase === 'error' && (
        <div className={`${cardClass} motion-error-shake`} data-prep-error data-error-shake="true">
          <p className="text-[12px] text-[color:var(--color-ink-2)]">
            {`Could not complete the lookup for ${state.company}.`}
          </p>
          <div className="pt-1">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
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
        <div
          className={`flex flex-col transition-opacity ${compact ? 'gap-2' : 'gap-2.5'} ${
            refreshing ? 'pointer-events-none opacity-60' : ''
          }`}
          data-prep-ready
          data-prep-refreshing={refreshing ? 'true' : 'false'}
        >
          <div className={`flex items-center justify-between gap-1.5 ${compact ? 'flex-nowrap' : 'flex-wrap gap-2'}`}>
            <div className="flex min-w-0 items-center gap-1.5">
              <h2
                className={`truncate font-semibold tracking-tight text-[color:var(--color-ink)] ${
                  compact ? 'text-[13px]' : 'text-[15px]'
                }`}
              >
                {state.company}
              </h2>
              <span data-prep-source-count className={`${CITATION_PILL} shrink-0`}>
                {sourceCountLabel}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button type="button" aria-label="Copy brief" onClick={handleCopy} className={actionButtonClass}>
                {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
                <span>{copied ? 'Copied' : compact ? 'Copy' : 'Copy brief'}</span>
              </button>
              {onPinToScratchpad && (
                <button type="button" aria-label="Pin to scratchpad" onClick={handlePin} className={actionButtonClass}>
                  {pinned ? <Check size={11} aria-hidden="true" /> : <Pin size={11} aria-hidden="true" />}
                  <span>{pinned ? 'Pinned' : compact ? 'Pin' : 'Pin to scratchpad'}</span>
                </button>
              )}
            </div>
          </div>

          {dossier ? (
            <>
              <div className={cardClass} data-prep-section="news">
                <h3 className={SECTION_HEADING}>News recap</h3>
                {visibleBullets.length > 0 ? (
                  <>
                    <ul className={`m-0 flex list-none flex-col p-0 ${compact ? 'gap-1' : 'gap-2'}`}>
                      {visibleBullets.map((bullet, idx) => {
                        const href = safeHref(bullet.url)
                        const label = citationOf(bullet)
                        const displayText = bullet.text.replace(
                          /^(?:BBC|Reuters|Bloomberg|Forbes|CNBC|Financial Times|FT|WSJ|Wall Street Journal|The Guardian|TechCrunch|AP|AFP)\s*:\s*/i,
                          ''
                        )
                        return (
                          <li key={`${bullet.url}-${idx}`} className={lineClass}>
                            <span>{displayText} </span>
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
                    {showHeadlineToggle && (
                      <button
                        type="button"
                        data-prep-headlines-toggle
                        onClick={() => setShowAllHeadlines((v) => !v)}
                        className={EXPAND_BUTTON}
                      >
                        {showAllHeadlines ? 'Show fewer' : `+${hiddenBulletCount} more`}
                      </button>
                    )}
                  </>
                ) : dossier.newsRecap.length > 0 ? (
                  <ul className={`m-0 flex list-none flex-col p-0 ${compact ? 'gap-1.5' : 'gap-2'}`}>
                    {dossier.newsRecap.map((item, idx) => (
                      <li key={`recap-${idx}`} className={lineClass}>
                        {item}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[12px] text-[color:var(--color-ink-2)]">
                    {noNewsLine(state.brief, state.company)}
                  </p>
                )}
              </div>

              <div className={cardClass} data-prep-section="memory">
                <h3 className={SECTION_HEADING}>{memoryHeading(dossier.memoryContext)}</h3>
                {dossier.memoryContext.length > 0 ? (
                  <ul className={`m-0 flex list-none flex-col p-0 ${compact ? 'gap-1.5' : 'gap-2'}`}>
                    {dossier.memoryContext.map((item, idx) => (
                      <li key={`${item.title}-${item.date ?? ''}-${idx}`} className="flex flex-col gap-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[12px] font-medium text-[color:var(--color-ink)]">{item.title}</span>
                          {item.date && <span className={CITATION_PILL}>{shortDate(item.date)}</span>}
                          <span className={CITATION_PILL}>
                            {item.source === 'meeting'
                              ? 'Meeting'
                              : item.source === 'research'
                                ? 'Research'
                                : 'Mantu Intelligence'}
                          </span>
                        </div>
                        <p className="m-0 text-[12px] leading-snug text-[color:var(--color-ink-2)]">{item.summary}</p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="m-0 text-[12px] text-[color:var(--color-ink-2)]">
                    {`No prior Mantu Intelligence history for ${state.company} yet. Past meetings and contacts are indexed automatically in Mantu Intelligence.`}
                  </p>
                )}
              </div>

              {dossier.howToWorkWithThem.length > 0 && (
                <div className={cardClass} data-prep-section="work">
                  <h3 className={SECTION_HEADING}>How we can work with them</h3>
                  <ul className={`m-0 flex list-disc flex-col pl-4 ${compact ? 'gap-1' : 'gap-1.5'}`}>
                    {dossier.howToWorkWithThem.map((angle, idx) => (
                      <li key={`work-${idx}`} className={lineClass}>
                        {angle}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {dossier.callGamePlan.length > 0 && (
                <div className={cardClass} data-prep-section="gameplan">
                  <h3 className={SECTION_HEADING}>How to tackle the call</h3>
                  <ul className={`m-0 flex list-none flex-col p-0 ${compact ? 'gap-1.5' : 'gap-2'}`}>
                    {dossier.callGamePlan.map((move, idx) => {
                      const parts = splitLabeledMove(move)
                      return (
                        <li key={`move-${idx}`} className={lineClass}>
                          {parts.label ? (
                            <>
                              <span className="font-medium text-[color:var(--color-ink)]">{`${parts.label}: `}</span>
                              <span>{parts.body}</span>
                            </>
                          ) : (
                            move
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <>
              <div className={cardClass}>
                <h3 className={SECTION_HEADING}>Verified headlines</h3>
                <ul className={`m-0 flex list-none flex-col p-0 ${compact ? 'gap-1.5' : 'gap-2'}`}>
                  {visibleBullets.map((bullet, idx) => {
                    const href = safeHref(bullet.url)
                    const label = citationOf(bullet)
                    return (
                      <li key={`${bullet.url}-${idx}`} className={lineClass}>
                        <span className={compact ? 'line-clamp-2' : ''}>{bullet.text} </span>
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
                {compact && showHeadlineToggle && (
                  <button
                    type="button"
                    data-prep-headlines-toggle
                    onClick={() => setShowAllHeadlines((v) => !v)}
                    className={EXPAND_BUTTON}
                  >
                    {showAllHeadlines ? 'Show fewer' : `Show +${hiddenBulletCount} more`}
                  </button>
                )}
              </div>

              {state.openers.length > 0 && (
                <div className={cardClass}>
                  <h3 className={SECTION_HEADING}>Conversation openers</h3>
                  <ul className={`m-0 flex list-none flex-col p-0 ${compact ? 'gap-1' : 'gap-1.5'}`}>
                    {visibleOpeners.map((opener, idx) => (
                      <li key={`opener-${idx}`} className={lineClass}>
                        {opener}
                      </li>
                    ))}
                  </ul>
                  {compact && (hiddenOpenerCount > 0 || (showAllOpeners && state.openers.length > 2)) && (
                    <button
                      type="button"
                      data-prep-openers-toggle
                      onClick={() => setShowAllOpeners((v) => !v)}
                      className={EXPAND_BUTTON}
                    >
                      {showAllOpeners ? 'Show fewer' : `+${hiddenOpenerCount} more`}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {matchedMeetings.length > 0 && (
        <div className={cardClass} data-prep-meetings>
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
                    <span className="shrink-0 text-[11px] text-[color:var(--color-ink-3)]">{meeting.date}</span>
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
