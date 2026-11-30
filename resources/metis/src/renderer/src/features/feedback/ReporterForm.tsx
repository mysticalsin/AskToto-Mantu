import { useEffect, useRef, useState } from 'react'
import { FEEDBACK_TEXT_MAX_CHARS, type FeedbackKind } from '@shared/feedback-contract'
import type { FeedbackDraftInput, FeedbackPreview } from '@shared/feedback-ipc'
import { DEFAULT_FEEDBACK_RECIPIENTS } from '@shared/feedback-recipients'
import { ReporterPreview } from './ReporterPreview'

const QUEUED = 'Queued; it will send when Métis is online.'
const FAILED = 'The report could not be sent.'
const SEGMENTS = ['problem', 'idea', 'feedback'] as const
const PLACEHOLDER = {
  problem: 'What happened?',
  idea: 'What would help?',
  feedback: 'Tell us anything'
} as const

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

function takeReporterRequest(): ReporterOpenKind | null {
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
export function useReporterOpen(): [ReporterOpenKind | null, (kind: ReporterOpenKind | null) => void] {
  const [kind, setKind] = useState<ReporterOpenKind | null>(null)
  useEffect(() => {
    const queued = takeReporterRequest()
    if (queued) setKind(queued)
    return subscribeReporterRequest((next) => {
      pendingKind = null
      setKind(next)
    })
  }, [])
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
  const [text, setText] = useState('')
  const [includeLogs, setIncludeLogs] = useState(true)
  const [includeScreenshot, setIncludeScreenshot] = useState(false)
  const [draftId, setDraftId] = useState<string | null>(null)
  const [saveOnly, setSaveOnly] = useState(false)
  const [line, setLine] = useState('')
  const [shown, setShown] = useState<FeedbackPreview | null>(null)
  const [settled, setSettled] = useState(false)
  const [done, setDone] = useState(false)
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
        setSaveOnly(result?.availability?.transport === 'none')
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
      onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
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
        limitNote: result.limitNote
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
      setSaveOnly(restarted?.availability?.transport === 'none')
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
        setLine(result.status === 'queued' ? QUEUED : result.status === 'saved' ? 'Saved' : 'Sent')
        return
      }
      await replaceDraft()
    } catch {
      if (alive.current && !sentRef.current) await replaceDraft()
    } finally {
      busy.current = false
    }
  }

  if (!settled) return null

  return (
    <div
      data-reporter="form"
      className="fade-up motion-reduce:animate-none flex w-full flex-col gap-3 text-left"
    >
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
        Reports notify {DEFAULT_FEEDBACK_RECIPIENTS.join(' & ')} and open an approval ticket for an agent to fix or
        build.
      </p>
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
      <button
        type="button"
        role="switch"
        aria-checked={includeLogs}
        aria-label="Include logs"
        onClick={() => setIncludeLogs((on) => !on)}
        className="no-drag focus-ring self-start text-[13px]"
      >
        Include logs
      </button>
      <button
        type="button"
        role="switch"
        aria-checked={includeScreenshot}
        aria-label="Include a screenshot of the Métis window"
        onClick={() => setIncludeScreenshot((on) => !on)}
        className="no-drag focus-ring self-start text-left text-[13px]"
      >
        Include a screenshot of the Métis window
      </button>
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
          Cancel
        </button>
      </div>
    </div>
  )
}
