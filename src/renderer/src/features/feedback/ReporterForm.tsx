import { useEffect, useRef, useState } from 'react'
import { FEEDBACK_TEXT_MAX_CHARS, type FeedbackKind } from '@shared/feedback-contract'
import type { FeedbackDraftInput, FeedbackPreview, FeedbackSendResult } from '@shared/feedback-ipc'
import { DEFAULT_FEEDBACK_RECIPIENTS } from '@shared/feedback-recipients'
import { ToggleRow } from '../../ui/Toggle'
import { ReporterPreview } from './ReporterPreview'

const QUEUED = 'Queued; it will send when Métis is online.'
const FAILED = 'The report could not be sent.'
// A draft that Métis only opened is not a sent report: the person still presses Send in the mail program.
const DRAFT_READY = {
  'outlook-desktop-eml': 'Your report is ready as a mail in Outlook. It is sent only when you press Send there.',
  'outlook-web': 'Your report is ready as a mail in Outlook Web. It is sent only when you press Send there.',
  mailto: 'Your report is ready as a mail. It is sent only when you press Send in your mail app.'
} as const
const DRAFT_CARD = {
  'outlook-desktop-eml': 'Opened in Outlook with log file attached. Not sent yet.',
  'outlook-web': 'Draft for Outlook Web, log file shown in Downloads. Not sent yet.',
  mailto: 'Mail draft, log file shown in Downloads. Not sent yet.'
} as const
// What the button does on this computer, in each of its three states.
const ROUTE_LINE = {
  operator:
    'Send passes the report to the Operator service of your organisation. If it cannot be reached, the report waits and goes later. If it refuses the report, a mail draft opens instead.',
  email: 'Send opens a mail draft. It goes only when you press Send there.',
  none: 'Save report writes it to a folder you choose. Nothing is sent.'
} as const
const SEGMENTS = ['problem', 'idea', 'feedback'] as const
const PLACEHOLDER = {
  problem: 'What happened?',
  idea: 'What would help?',
  feedback: 'Tell us anything'
} as const

const PREFILL_TEMPLATES = {
  bug: 'What happened:\n\nSteps to reproduce:\n1. \n2. \n\nExpected behavior:\n',
  crash:
    'What I was doing right before Metis crashed or froze:\n\nDid Metis freeze or quit unexpectedly:\n\nCan you reproduce it:\n',
  idea: 'Problem to solve:\n\nProposed feature:\n\nHow this would help:\n'
} as const

interface SentReceipt {
  queued: boolean
  ticketId?: string
  delivery?: FeedbackSendResult['delivery']
  attachedLogName?: string
  attachedLogFiles?: number
  attachedLogBytes?: number
  attachedZipName?: string
  attachedZipBytes?: number
  outlookWebUrl?: string
  mailtoUrl?: string
  copyText?: string
}

function formatBytesKb(bytes?: number): string {
  if (typeof bytes !== 'number' || bytes <= 0) return ''
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

type Segment = (typeof SEGMENTS)[number]
export type ReporterOpenKind = 'bug' | 'feature' | 'feedback' | 'crash'

let pendingKind: ReporterOpenKind | null = null
const listeners = new Set<(kind: ReporterOpenKind) => void>()

/** Tray and crash hints open Problem. Only an explicit crash hint keeps kind `crash`. */
export function reporterKindFromHint(hint: { kind?: string } | null | undefined): 'bug' | 'crash' {
  return hint?.kind === 'crash' ? 'crash' : 'bug'
}

/** Ask About to open the form. The kind stays until the form reads it, even if Settings is already listening. */
export function requestReporter(kind: ReporterOpenKind): void {
  pendingKind = kind
  for (const listener of listeners) listener(kind)
}

export function clearReporterRequest(): void {
  pendingKind = null
}

export function takeReporterRequest(): ReporterOpenKind | null {
  const kind = pendingKind
  pendingKind = null
  return kind
}

/** Settings uses this to select About. It does not consume the pending kind. */
export function subscribeReporterRequest(listener: (kind: ReporterOpenKind) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The form About is showing, including a request that arrived before this mount. */
export function useReporterOpen(enabled = true): [ReporterOpenKind | null, (kind: ReporterOpenKind | null) => void] {
  const [kind, setKind] = useState<ReporterOpenKind | null>(null)
  useEffect(() => {
    if (!enabled) return
    const queued = takeReporterRequest()
    if (queued) setKind(queued)
    return subscribeReporterRequest((next) => {
      pendingKind = null
      setKind(next)
    })
  }, [enabled])
  return [kind, setKind]
}

/** Tray item: open Settings on About. Does not send. */
export function FeedbackOpenBridge({ openSettings }: { openSettings?: (tab?: string) => void }): null {
  useEffect(() => {
    const listen = globalThis.window?.toto?.onFeedbackOpen
    if (typeof listen !== 'function') return
    return listen((hint) => {
      requestReporter(hint?.kind === 'crash' ? 'crash' : 'bug')
      if (typeof openSettings === 'function') openSettings('about')
    })
  }, [openSettings])
  return null
}

function segmentFor(kind: ReporterOpenKind): Segment {
  if (kind === 'feature') return 'idea'
  if (kind === 'feedback') return 'feedback'
  return 'problem'
}

function wireKind(segment: Segment, initialKind: ReporterOpenKind, leftCrash: boolean): FeedbackKind {
  if (segment === 'idea') return 'feature'
  if (segment === 'feedback') return 'feedback'
  if (initialKind === 'crash' && !leftCrash) return 'crash'
  return 'bug'
}

/** One report. Fields paint after `begin` settles. `cancel` runs on close when nothing was sent. */
export function ReporterForm({
  initialKind,
  onCancel
}: {
  initialKind: ReporterOpenKind
  onCancel: () => void
}): JSX.Element | null {
  const initialSegment = segmentFor(initialKind)
  const [segment, setSegment] = useState<Segment>(initialSegment)
  const [leftCrash, setLeftCrash] = useState(false)
  const [text, setText] = useState(initialKind === 'crash' ? PREFILL_TEMPLATES.crash : '')
  const [includeLogs, setIncludeLogs] = useState(true)
  const [includeScreenshot, setIncludeScreenshot] = useState(false)
  const [draftId, setDraftId] = useState<string | null>(null)
  const [route, setRoute] = useState<keyof typeof ROUTE_LINE | null>(null)
  const saveOnly = route === 'none'
  const [line, setLine] = useState('')
  const [shown, setShown] = useState<FeedbackPreview | null>(null)
  const [settled, setSettled] = useState(false)
  const [done, setDone] = useState(false)
  const [receipt, setReceipt] = useState<SentReceipt | null>(null)
  const [copied, setCopied] = useState(false)
  const draftRef = useRef<string | null>(null)
  const sentRef = useRef(false)
  const busy = useRef(false)
  const alive = useRef(true)
  const kind = wireKind(segment, initialKind, leftCrash)
  const placeholder = PLACEHOLDER[segment]
  const body = text.trim()
  const ready = draftId !== null && body.length >= 1 && body.length <= FEEDBACK_TEXT_MAX_CHARS

  function payload(): FeedbackDraftInput | null {
    if (!draftId || !ready) return null
    return { draftId, kind, text: body, includeLogs, includeScreenshot }
  }

  useEffect(() => {
    setShown(null)
  }, [text, kind, includeLogs, includeScreenshot])

  useEffect(() => {
    alive.current = true
    let gone = false
    const stop = (): void => {
      gone = true
      alive.current = false
      const id = draftRef.current
      const cancel = window.toto?.feedbackCancel
      if (!sentRef.current && id && typeof cancel === 'function') void cancel({ draftId: id })
    }
    const begin = window.toto?.feedbackBegin
    if (typeof begin !== 'function') {
      setSettled(true)
      setLine(FAILED)
      return stop
    }
    void Promise.resolve()
      .then(() => begin())
      .then((result) => {
        const id = result?.ok === true ? result.draftId : undefined
        if (!id) {
          if (!gone) {
            setSettled(true)
            setLine(FAILED)
          }
          return
        }
        if (gone || sentRef.current) {
          const cancel = window.toto?.feedbackCancel
          if (typeof cancel === 'function') void cancel({ draftId: id })
          return
        }
        draftRef.current = id
        setDraftId(id)
        setRoute(result?.availability?.transport ?? null)
        setSettled(true)
      })
      .catch(() => {
        if (!gone) {
          setSettled(true)
          setLine(FAILED)
        }
      })
    return stop
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation?.()
      onCancel()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [onCancel])

  async function showPreview(): Promise<void> {
    if (sentRef.current || busy.current) return
    const input = payload()
    if (!input) return
    busy.current = true
    try {
      const result = await window.toto.feedbackPreview(input)
      if (!alive.current || sentRef.current) return
      if (result?.ok !== true) {
        setLine(FAILED)
        setShown(null)
        return
      }
      setLine('')
      setShown({
        sha256: result.sha256,
        bytes: result.bytes,
        kind: result.kind,
        text: result.text,
        files: result.files,
        screenshot: result.screenshot,
        totalBytes: result.totalBytes,
        limitNote: result.limitNote,
        zip: result.zip ?? null
      })
    } catch {
      if (alive.current && !sentRef.current) setLine(FAILED)
    } finally {
      busy.current = false
    }
  }

  async function replaceDraft(): Promise<void> {
    const previous = draftRef.current
    draftRef.current = null
    setShown(null)
    setLine('')
    setDraftId(null)
    setSettled(false)
    await Promise.resolve()
    if (!alive.current || sentRef.current) return
    const cancel = window.toto?.feedbackCancel
    if (previous && typeof cancel === 'function') void cancel({ draftId: previous })
    const begin = window.toto?.feedbackBegin
    if (typeof begin !== 'function') {
      setSettled(true)
      setLine(FAILED)
      return
    }
    try {
      const restarted = await begin()
      const id = restarted?.ok === true ? restarted.draftId : undefined
      if (!alive.current || sentRef.current) {
        if (id && typeof cancel === 'function') void cancel({ draftId: id })
        return
      }
      if (!id) {
        setSettled(true)
        setLine(FAILED)
        return
      }
      draftRef.current = id
      setDraftId(id)
      setRoute(restarted?.availability?.transport ?? null)
      setLine('')
      setSettled(true)
    } catch {
      if (alive.current && !sentRef.current) {
        setSettled(true)
        setLine(FAILED)
      }
    }
  }

  async function submit(): Promise<void> {
    if (sentRef.current || busy.current || done) return
    const input = payload()
    if (!input) return
    busy.current = true
    const saving = saveOnly
    try {
      const result = await (saving ? window.toto.feedbackSave : window.toto.feedbackSend)(input)
      if (!alive.current || sentRef.current) return
      if (result?.ok) {
        sentRef.current = true
        setDone(true)
        const { delivery } = result
        setLine(
          result.status === 'queued'
            ? QUEUED
            : result.status === 'saved'
              ? 'Saved'
              : delivery && delivery !== 'operator'
                ? DRAFT_READY[delivery]
                : 'Sent'
        )
        if (result.ticketId || result.outlookWebUrl || result.mailtoUrl || result.copyText) {
          setReceipt({
            queued: result.status === 'queued',
            ticketId: result.ticketId,
            delivery: result.delivery,
            attachedLogName: result.attachedLogName,
            attachedLogFiles: result.attachedLogFiles,
            attachedLogBytes: result.attachedLogBytes,
            attachedZipName: result.attachedZipName,
            attachedZipBytes: result.attachedZipBytes,
            outlookWebUrl: result.outlookWebUrl,
            mailtoUrl: result.mailtoUrl,
            copyText: result.copyText
          })
        }
        return
      }
      await replaceDraft()
    } catch {
      if (alive.current && !sentRef.current) await replaceDraft()
    } finally {
      busy.current = false
    }
  }

  function applyPrefill(template: keyof typeof PREFILL_TEMPLATES): void {
    if (done) return
    if (template === 'idea') {
      setLeftCrash(true)
      setSegment('idea')
    } else {
      setSegment('problem')
    }
    setText(PREFILL_TEMPLATES[template])
  }

  async function copyReceiptText(): Promise<void> {
    if (!receipt?.copyText) return
    try {
      const write = globalThis.navigator?.clipboard?.writeText
      if (typeof write === 'function') {
        await write.call(globalThis.navigator.clipboard, receipt.copyText)
        if (alive.current) setCopied(true)
      }
    } catch {
      /* clipboard permission unavailable */
    }
  }

  if (!settled) return null

  return (
    <div data-reporter="form" className="fade-up motion-reduce:animate-none flex w-full flex-col gap-3 text-left">
      <div
        role="radiogroup"
        aria-label="Report type"
        className="grid grid-cols-3 gap-1 rounded-[10px] bg-[var(--cl-card)] p-1"
      >
        {SEGMENTS.map((id) => {
          const selected = segment === id
          const label = id === 'problem' ? 'Problem' : id === 'idea' ? 'Idea' : 'Feedback'
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => {
                if (id !== 'problem') setLeftCrash(true)
                setSegment(id)
              }}
              className={[
                'no-drag focus-ring rounded-[8px] px-2 py-1.5 text-[13px] font-medium',
                selected ? 'bg-[var(--cl-primary)] text-white' : 'text-[color:var(--cl-muted-foreground)]'
              ].join(' ')}
            >
              {label}
            </button>
          )
        })}
      </div>
      <p className="m-0 text-[12px] leading-snug text-[color:var(--cl-muted-foreground)]">
        Report bugs, crashes, or feature suggestions. Redacted logs and crash diagnostics are included by default.
        {route ? ` ${ROUTE_LINE[route]}` : null}
      </p>
      <div className="flex flex-wrap items-center gap-1.5" data-reporter="prefill-bar">
        <span className="text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">Prefill:</span>
        <button
          type="button"
          disabled={done}
          onClick={() => applyPrefill('bug')}
          className="no-drag focus-ring rounded-full border border-[var(--cl-border)] bg-[var(--cl-card)] px-2.5 py-0.5 text-[11px] font-medium text-[color:var(--cl-foreground)] transition-colors hover:border-[var(--cl-primary)]/40 disabled:opacity-40"
        >
          Prefill bug
        </button>
        <button
          type="button"
          disabled={done}
          onClick={() => applyPrefill('crash')}
          className="no-drag focus-ring rounded-full border border-[var(--cl-border)] bg-[var(--cl-card)] px-2.5 py-0.5 text-[11px] font-medium text-[color:var(--cl-foreground)] transition-colors hover:border-[var(--cl-primary)]/40 disabled:opacity-40"
        >
          Prefill crash
        </button>
        <button
          type="button"
          disabled={done}
          onClick={() => applyPrefill('idea')}
          className="no-drag focus-ring rounded-full border border-[var(--cl-border)] bg-[var(--cl-card)] px-2.5 py-0.5 text-[11px] font-medium text-[color:var(--cl-foreground)] transition-colors hover:border-[var(--cl-primary)]/40 disabled:opacity-40"
        >
          Prefill idea
        </button>
      </div>
      <textarea
        value={text}
        aria-label={placeholder}
        placeholder={placeholder}
        onChange={(event) => setText(event.target.value)}
        className={[
          'no-drag focus-ring min-h-[7.5rem] w-full resize-y rounded-[10px] bg-[var(--cl-card)] px-3 py-2',
          'text-left text-[13px] text-[color:var(--cl-foreground)]'
        ].join(' ')}
      />
      <ToggleRow label="Include logs" on={includeLogs} onChange={setIncludeLogs} />
      <ToggleRow
        label="Include a screenshot of the Métis window"
        on={includeScreenshot}
        onChange={setIncludeScreenshot}
      />
      <button
        type="button"
        disabled={!ready || done}
        onClick={() => void showPreview()}
        className="no-drag focus-ring self-start rounded-[10px] px-3 py-1.5 text-[13px] font-medium disabled:opacity-40"
      >
        Preview
      </button>
      {shown ? ReporterPreview({ preview: shown }) : null}
      <p aria-live="polite" className="min-h-[1.25rem] text-[13px] text-[color:var(--cl-foreground)]">
        {line}
      </p>
      {done && receipt ? (
        <div
          data-reporter="sent-receipt"
          className="flex flex-col gap-2 rounded-[10px] border border-[var(--cl-border)] bg-[var(--cl-card)] px-3 py-2.5 text-[12px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-[color:var(--cl-foreground)]">
              {receipt.ticketId ? `Ticket ${receipt.ticketId}` : 'Report ready'}
            </span>
            <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">
              {receipt.delivery && receipt.delivery !== 'operator'
                ? DRAFT_CARD[receipt.delivery]
                : receipt.queued
                  ? 'Waiting to go to Operator & local log bundle saved'
                  : 'Sent to Operator & local log bundle saved'}
            </span>
          </div>
          {receipt.delivery !== 'operator' ? (
            <p className="m-0 text-[11px] text-[color:var(--cl-muted-foreground)]">
              To: {DEFAULT_FEEDBACK_RECIPIENTS.join(', ')}
            </p>
          ) : null}
          {receipt.attachedLogName ? (
            <p className="m-0 text-[11px] font-medium text-[color:var(--cl-foreground)]" data-reporter="attached-log">
              Attached log file: {receipt.attachedLogName}
              {typeof receipt.attachedLogFiles === 'number' ? ` (${receipt.attachedLogFiles} files` : ''}
              {formatBytesKb(receipt.attachedLogBytes)
                ? `, ${formatBytesKb(receipt.attachedLogBytes)})`
                : typeof receipt.attachedLogFiles === 'number'
                  ? ')'
                  : ''}
            </p>
          ) : null}
          {receipt.attachedZipName ? (
            <p className="m-0 text-[11px] font-medium text-[color:var(--cl-foreground)]" data-reporter="attached-zip">
              {receipt.delivery === 'outlook-desktop-eml' ? 'Attached diagnostics zip' : 'Attach this diagnostics zip'}:{' '}
              {receipt.attachedZipName}
              {formatBytesKb(receipt.attachedZipBytes) ? ` (${formatBytesKb(receipt.attachedZipBytes)})` : ''}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2 pt-0.5">
            {receipt.outlookWebUrl ? (
              <a
                href={receipt.outlookWebUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="no-drag focus-ring rounded-[8px] bg-[var(--cl-primary)] px-2.5 py-1 text-[12px] font-medium text-white"
              >
                Open in Outlook Web
              </a>
            ) : null}
            {receipt.mailtoUrl ? (
              <a
                href={receipt.mailtoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="no-drag focus-ring rounded-[8px] border border-[var(--cl-border)] px-2.5 py-1 text-[12px] font-medium text-[color:var(--cl-foreground)]"
              >
                Open in Mail app
              </a>
            ) : null}
            {receipt.copyText ? (
              <button
                type="button"
                onClick={() => void copyReceiptText()}
                className="no-drag focus-ring rounded-[8px] border border-[var(--cl-border)] px-2.5 py-1 text-[12px] font-medium text-[color:var(--cl-foreground)]"
              >
                {copied ? 'Copied' : 'Copy report'}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!ready || done}
          onClick={() => void submit()}
          className={[
            'no-drag focus-ring rounded-[10px] bg-[var(--cl-primary)] px-3 py-2 text-[13px] font-semibold text-white',
            'disabled:opacity-40'
          ].join(' ')}
        >
          {saveOnly ? 'Save report…' : 'Send'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="no-drag focus-ring rounded-[10px] px-3 py-2 text-[13px] text-[color:var(--cl-foreground)]"
        >
          {done ? 'Close' : 'Cancel'}
        </button>
      </div>
    </div>
  )
}
