import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Share2 } from 'lucide-react'
import type { EntityKind } from '@shared/brain'
import type { BrainStructureView } from '@shared/brain-structure'
import { Chip, TextButton } from './ui'
import {
  acceptablePreviewLine,
  beginShare,
  endShare,
  parseShareResult,
  parseShareView,
  recordSharePath,
  shareOpen,
  watchShare
} from './record-share'

const PREVIEW_MS = 15_000
const SHARE_MS = 15_000

type ShareRead = (request: { op: 'share-preview' | 'share'; path: string }) => Promise<BrainStructureView>

type Model =
  | { phase: 'idle' }
  | { phase: 'preparing' }
  | {
      phase: 'ready'
      path: string
      line: string
      sending: boolean
      /** True after a timeout, while that send can still land. Blocks a second send. */
      holding?: boolean
      notice?: string
    }
  | { phase: 'done' }
  | { phase: 'finishing' }
  | { phase: 'error'; message: string; path?: string; line?: string }

function previewMessage(error: string): string {
  if (error === 'refused') return 'This page cannot be shared.'
  if (error === 'invalid')
    return 'There is no page for this record yet. While Publish meeting intelligence is on, Reorganize in Settings, Intelligence writes it.'
  if (error === 'signed-out') return 'Sign in to share a page.'
  if (error === 'unavailable') return 'Sharing is not set up on this computer.'
  return 'Share is not available.'
}

function lineMessage(line: string): string {
  return line.trim().length === 0 ? 'There is nothing to preview.' : 'Share is not available.'
}

/** The preview line, as text. The record page shows this before it sends share. */
export function SharePreviewText({ line }: { line: string }): JSX.Element {
  return (
    <p
      role="status"
      aria-live="polite"
      className="m-0 whitespace-pre-wrap break-words text-[12px] text-[color:var(--color-ink-2)]"
    >
      {line}
    </p>
  )
}

export function BrainRecordShare({ kind, id }: { kind: EntityKind; id: string }): JSX.Element {
  const path = recordSharePath(kind, id)
  const [model, setModel] = useState<Model>({ phase: 'idle' })
  const generation = useRef(0)
  /** Token of a share that has not settled. Zero when none is open. */
  const shareFlight = useRef(0)
  const busy = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const modelRef = useRef(model)
  modelRef.current = model

  const clearTimer = (): void => {
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
  }

  useEffect(() => {
    const requested = recordSharePath(kind, id)
    if (requested && shareOpen(requested)) setModel({ phase: 'finishing' })
    else setModel({ phase: 'idle' })
    const stop = requested
      ? watchShare(requested, (ok) => {
          if (shareFlight.current !== 0) return
          setModel(ok ? { phase: 'done' } : { phase: 'error', message: 'The page was not shared.' })
        })
      : () => undefined
    return () => {
      stop()
      generation.current += 1
      shareFlight.current = 0
      busy.current = false
      if (timer.current !== null) {
        clearTimeout(timer.current)
        timer.current = null
      }
    }
  }, [kind, id])

  const cancel = (): void => {
    const current = modelRef.current
    if (current.phase === 'ready' && current.sending) return
    if (current.phase === 'finishing' || shareFlight.current !== 0) {
      if (shareFlight.current !== 0) {
        clearTimer()
        setModel({ phase: 'finishing' })
      }
      return
    }
    generation.current += 1
    busy.current = false
    clearTimer()
    setModel({ phase: 'idle' })
  }

  const readBridge = (): ShareRead | null => {
    const api = window.toto?.brainStructure
    return typeof api === 'function' ? api : null
  }

  const preview = (): void => {
    if (busy.current || shareFlight.current !== 0 || !path) return
    if (shareOpen(path)) {
      setModel({ phase: 'finishing' })
      return
    }
    const read = readBridge()
    if (!read) {
      setModel({ phase: 'error', message: 'Share is not available.' })
      return
    }
    const token = ++generation.current
    const requested = path
    busy.current = true
    clearTimer()
    setModel({ phase: 'preparing' })
    timer.current = setTimeout(() => {
      if (token !== generation.current) return
      generation.current += 1
      busy.current = false
      timer.current = null
      setModel({ phase: 'error', message: 'The preview took too long. Nothing was shared.' })
    }, PREVIEW_MS)
    void Promise.resolve()
      .then(() => read({ op: 'share-preview', path: requested }))
      .then(
        (raw) => {
          if (token !== generation.current) return
          clearTimer()
          busy.current = false
          const parsed = parseShareView(raw)
          if (!parsed) {
            setModel({ phase: 'error', message: 'Share is not available.' })
            return
          }
          if (!parsed.ok) {
            setModel({ phase: 'error', message: previewMessage(parsed.error) })
            return
          }
          if (!acceptablePreviewLine(parsed.line)) {
            setModel({ phase: 'error', message: lineMessage(parsed.line) })
            return
          }
          setModel({ phase: 'ready', path: requested, line: parsed.line, sending: false })
        },
        () => {
          if (token !== generation.current) return
          clearTimer()
          busy.current = false
          setModel({ phase: 'error', message: 'Could not share this page.' })
        }
      )
  }

  const commit = (): void => {
    const current = modelRef.current
    if (busy.current || shareFlight.current !== 0) return
    if (current.phase !== 'ready' || current.sending || current.holding) return
    if (recordSharePath(kind, id) !== current.path) {
      setModel({ phase: 'error', message: 'Share is not available.' })
      return
    }
    const read = readBridge()
    if (!read) {
      setModel({ phase: 'error', message: 'Share is not available.', path: current.path, line: current.line })
      return
    }
    if (!beginShare(current.path)) {
      setModel({ phase: 'finishing' })
      return
    }
    const token = ++generation.current
    const requested = current.path
    const line = current.line
    shareFlight.current = token
    busy.current = true
    clearTimer()
    setModel({ phase: 'ready', path: requested, line, sending: true })
    const finish = (notice: string): void => {
      setModel({ phase: 'ready', path: requested, line, sending: false, notice })
    }
    const settled = (ok: boolean): boolean => {
      endShare(requested, ok)
      if (token !== generation.current || shareFlight.current !== token) return false
      clearTimer()
      shareFlight.current = 0
      busy.current = false
      return true
    }
    timer.current = setTimeout(() => {
      if (token !== generation.current || shareFlight.current !== token) return
      busy.current = false
      timer.current = null
      setModel({
        phase: 'ready',
        path: requested,
        line,
        sending: false,
        holding: true,
        notice: 'Share timed out. Nothing else was sent.'
      })
    }, SHARE_MS)
    void Promise.resolve()
      .then(() => read({ op: 'share', path: requested }))
      .then(
        (raw) => {
          const ok = parseShareResult(raw)?.ok === true
          if (!settled(ok)) return
          if (!ok) {
            finish('The page was not shared.')
            return
          }
          setModel({ phase: 'done' })
        },
        () => {
          if (!settled(false)) return
          finish('Could not share this page.')
        }
      )
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Escape') return
    const current = modelRef.current
    if (current.phase === 'idle' || current.phase === 'done') return
    if (current.phase === 'ready' && current.sending) return
    event.preventDefault()
    event.stopPropagation()
    cancel()
  }

  if (!path) {
    return <p className="m-0 text-[12px] text-[color:var(--color-ink-3)]">This record cannot be shared.</p>
  }

  const line = model.phase === 'ready' ? model.line : model.phase === 'error' ? model.line : undefined
  const message = model.phase === 'error' ? model.message : model.phase === 'ready' ? model.notice : undefined
  const sending = model.phase === 'ready' && model.sending
  const holding = model.phase === 'ready' && model.holding === true
  const showActions = model.phase !== 'done' && model.phase !== 'finishing'

  return (
    <div className="flex flex-col gap-1.5" onKeyDown={onKeyDown}>
      {model.phase === 'done' ? (
        <p role="status" className="m-0 text-[12px] text-[color:var(--color-ink-2)]">
          Shared.
        </p>
      ) : null}
      {model.phase === 'finishing' ? (
        <p role="status" aria-live="polite" className="m-0 text-[12px] text-[color:var(--color-ink-2)]">
          Sharing is still finishing.
        </p>
      ) : null}
      {line ? <SharePreviewText line={line} /> : null}
      {message ? (
        <p role="alert" className="m-0 text-[12px] text-[var(--color-danger)]">
          {message}
        </p>
      ) : null}
      {showActions ? (
        <div className="flex flex-wrap items-center gap-1">
          {model.phase === 'ready' ? (
            <Chip onClick={commit} variant="accent" disabled={sending || holding} autoFocus>
              Share this page
            </Chip>
          ) : (
            <TextButton icon={Share2} onClick={preview} disabled={model.phase === 'preparing'}>
              {model.phase === 'preparing' ? 'Preparing preview' : 'Share'}
            </TextButton>
          )}
          {model.phase === 'preparing' || model.phase === 'ready' || model.phase === 'error' ? (
            <TextButton onClick={cancel} disabled={sending}>
              Cancel
            </TextButton>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
