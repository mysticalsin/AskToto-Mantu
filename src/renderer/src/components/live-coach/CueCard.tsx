import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, Pin, Plus, Sparkles, X } from 'lucide-react'
import { LIVE_COACH_COPY, coachText } from '@shared/live-coach/copy'
import type { CoachLang } from '@shared/live-coach/language'
import { CUE_TTL_MS, type CoachCue, type CueType } from '@shared/live-coach/types'
import { accelLabel } from '../../lib/keys'

const BUTTON =
  'no-drag cl-focus inline-flex min-h-[28px] shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium'

const COPIED_RESET_MS = 1_500
const PINNED_RESET_MS = 1_500

export type CueTone = 'urgent' | 'caution' | 'context' | 'default'

/** Semantic urgency tier for visual hierarchy on CueCard. */
export function cueTone(type: CueType): CueTone {
  switch (type) {
    case 'answer':
    case 'objection':
      return 'urgent'
    case 'risk':
    case 'close':
      return 'caution'
    case 'next-move':
    case 'action':
    case 'reference':
    case 'context':
      return 'context'
    default:
      return 'default'
  }
}

interface HairlineAnimation {
  pause(): void
  play(): void
  cancel(): void
}

export interface CueCardProps {
  cue: CoachCue
  /** The language being spoken, for the button words. Absent means English. */
  lang?: CoachLang
  /** While true the 20 s hairline holds, and resumes from the same point. */
  paused?: boolean
  onDone(): void
  onNotUseful(): void
  /** Confirm for a suggested action. Only a click sends it. Enter never does. Absent means no button. */
  onAction?(): void
  /** Pin this cue cleanly to the persistent scratchpad. Absent means no button. */
  onPin?(cue: CoachCue): void
  /** Send this cue context into the Ask drawer for a deeper breakdown. Absent means no button. */
  onAskDeeper?(cue: CoachCue): void
}

const reducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** A direct call, with no renderer, has no dispatcher. That path returns the static card. */
const missingDispatcher = (err: unknown): boolean =>
  err instanceof TypeError && /use(Ref|State|Effect|Callback)|dispatcher/i.test(err.message)

function writeToClipboard(text: string): void {
  if (typeof navigator === 'undefined') return
  const clip = navigator.clipboard
  if (!clip || typeof clip.writeText !== 'function') return
  void Promise.resolve(clip.writeText(text)).catch(() => undefined)
}

function liveCueCard({
  cue,
  paused = false,
  onDone,
  onNotUseful,
  onAction,
  onPin,
  onAskDeeper,
  lang
}: CueCardProps): JSX.Element {
  const hairRef = useRef<HTMLDivElement | null>(null)
  const animRef = useRef<HairlineAnimation | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pinTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [epoch, setEpoch] = useState(0)
  const [copied, setCopied] = useState(false)
  const [pinned, setPinned] = useState(false)
  const bindHairline = useCallback((node: HTMLDivElement | null) => {
    if (node === hairRef.current) return
    hairRef.current = node
    setEpoch((n) => n + 1)
  }, [])

  useEffect(() => {
    setCopied(false)
    setPinned(false)
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
    if (pinTimerRef.current !== null) {
      clearTimeout(pinTimerRef.current)
      pinTimerRef.current = null
    }
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
      if (pinTimerRef.current !== null) {
        clearTimeout(pinTimerRef.current)
        pinTimerRef.current = null
      }
    }
  }, [cue.id])

  const handleCopy = useCallback(
    (e?: { stopPropagation?: () => void }) => {
      e?.stopPropagation?.()
      writeToClipboard(cue.say)
      setCopied(true)
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null
        setCopied(false)
      }, COPIED_RESET_MS)
    },
    [cue.say]
  )

  const handlePin = useCallback(
    (e?: { stopPropagation?: () => void }) => {
      e?.stopPropagation?.()
      if (!onPin) return
      onPin(cue)
      setPinned(true)
      if (pinTimerRef.current !== null) clearTimeout(pinTimerRef.current)
      pinTimerRef.current = setTimeout(() => {
        pinTimerRef.current = null
        setPinned(false)
      }, PINNED_RESET_MS)
    },
    [onPin, cue]
  )

  useEffect(() => {
    const el = hairRef.current
    if (!el || typeof el.animate !== 'function' || reducedMotion()) return
    const anim = el.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], {
      duration: CUE_TTL_MS,
      easing: 'linear',
      fill: 'forwards'
    })
    animRef.current = anim
    return () => {
      anim.cancel()
      if (animRef.current === anim) animRef.current = null
    }
  }, [cue.id, epoch])

  useEffect(() => {
    const anim = animRef.current
    if (!anim) return
    if (paused) anim.pause()
    else anim.play()
  }, [paused, cue.id, epoch])

  return card(
    { cue, lang, onDone, onNotUseful, onAction, onPin, onAskDeeper },
    bindHairline,
    copied,
    handleCopy,
    pinned,
    onPin ? handlePin : null
  )
}

/** A chip, the line to say, a short why, and two buttons. Enter on the card is Used it. Escape is Skip. */
export function CueCard(props: CueCardProps): JSX.Element {
  try {
    return liveCueCard(props)
  } catch (err) {
    if (!missingDispatcher(err)) throw err
    return card(
      props,
      null,
      false,
      (e) => {
        e?.stopPropagation?.()
        writeToClipboard(props.cue.say)
      },
      false,
      props.onPin
        ? (e) => {
            e?.stopPropagation?.()
            props.onPin?.(props.cue)
          }
        : null
    )
  }
}

function card(
  { cue, lang, onDone, onNotUseful, onAction, onAskDeeper }: CueCardProps,
  hairline: ((node: HTMLDivElement | null) => void) | null,
  copied: boolean,
  onCopy: (e?: { stopPropagation?: () => void }) => void,
  pinned: boolean,
  onPinClick: ((e?: { stopPropagation?: () => void }) => void) | null
): JSX.Element {
  const action = cue.action
  const tone = cueTone(cue.type)
  const words = coachText(lang)
  return (
    <div
      role="status"
      aria-live="polite"
      tabIndex={0}
      data-cue-card
      data-cue-tone={tone}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onNotUseful()
        } else if (e.key === 'Enter' && e.target === e.currentTarget && !action) {
          e.preventDefault()
          onDone()
        }
      }}
      className="coach-cue-card no-drag cl-focus fade-up glass-strong relative flex flex-col gap-2 overflow-hidden rounded-[12px] px-3 py-2.5"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          data-cue-chip
          className="coach-cue-chip w-fit shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium tracking-wide"
        >
          {cue.chip}
        </span>
        {cue.citation ? (
          <span
            data-cue-citation
            title={cue.citation}
            className="max-w-[180px] truncate text-[11px] text-[color:var(--color-ink-2)]"
          >
            {cue.citation}
          </span>
        ) : null}
        <button
          type="button"
          data-cue-copy
          data-copied={copied ? 'true' : 'false'}
          aria-label={words.copyCue.label}
          title={words.copyCue.label}
          onClick={onCopy}
          className="coach-cue-copy no-drag cl-focus ml-auto inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
        >
          {copied ? (
            <>
              <Check size={11} aria-hidden="true" />
              <span>{words.copyCue.copied}</span>
            </>
          ) : (
            <Copy size={11} aria-hidden="true" />
          )}
        </button>
      </div>
      <p className="font-serif text-[15px] italic leading-snug text-[color:var(--color-ink)]">{`“${cue.say}”`}</p>
      <p className="text-[12px] leading-snug text-[color:var(--color-ink-2)]">{cue.why}</p>
      {action && (
        <p className="text-[13px] leading-snug text-[color:var(--color-ink)]" data-cue-action-preview>
          {action.preview}
        </p>
      )}
      <div className="flex items-center gap-1.5">
        {action ? (
          onAction && (
            <button
              type="button"
              onClick={onAction}
              className={`${BUTTON} bg-[var(--cl-primary)] text-white hover:opacity-90`}
            >
              <Plus size={13} aria-hidden="true" />
              {LIVE_COACH_COPY.sources.actionButton.replace('{label}', () => action.connectionLabel)}
            </button>
          )
        ) : (
          <button
            type="button"
            aria-keyshortcuts="Enter"
            onClick={onDone}
            className={`${BUTTON} bg-[var(--cl-primary)] text-white hover:opacity-90`}
          >
            <Check size={13} aria-hidden="true" />
            {words.buttons.done}
            <kbd
              aria-hidden="true"
              data-cue-kbd
              className="coach-cue-kbd ml-0.5 rounded px-1 py-0.5 font-sans text-[11px] leading-none"
            >
              {accelLabel('Return')}
            </kbd>
          </button>
        )}
        <button
          type="button"
          aria-keyshortcuts="Escape"
          onClick={onNotUseful}
          className={`${BUTTON} bg-white/10 text-[color:var(--color-ink)] hover:bg-white/15`}
        >
          <X size={13} aria-hidden="true" />
          {words.buttons.notUseful}
          <kbd
            aria-hidden="true"
            data-cue-kbd
            className="coach-cue-kbd ml-0.5 rounded px-1 py-0.5 font-sans text-[11px] leading-none"
          >
            Esc
          </kbd>
        </button>
        {(onPinClick || onAskDeeper) && (
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {onPinClick && (
              <button
                type="button"
                data-cue-pin
                data-pinned={pinned ? 'true' : 'false'}
                aria-label={words.pinCue.label}
                title={words.pinCue.label}
                onClick={onPinClick}
                className={`coach-cue-copy no-drag cl-focus inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium ${
                  pinned
                    ? 'border-[color-mix(in_srgb,var(--color-success)_45%,transparent)] bg-[var(--color-success-soft)] text-[var(--color-success)]'
                    : ''
                }`}
              >
                {pinned ? (
                  <>
                    <Check size={11} aria-hidden="true" />
                    <span>{words.pinCue.pinned}</span>
                  </>
                ) : (
                  <>
                    <Pin size={11} aria-hidden="true" />
                    <span>{lang === 'fr' ? words.pinCue.label : 'Pin'}</span>
                  </>
                )}
              </button>
            )}
            {onAskDeeper && (
              <button
                type="button"
                data-cue-deeper
                aria-label={words.askDeeper.label}
                title={words.askDeeper.label}
                onClick={(e) => {
                  e?.stopPropagation?.()
                  onAskDeeper(cue)
                }}
                className="coach-cue-copy no-drag cl-focus inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium"
              >
                <Sparkles size={11} aria-hidden="true" />
                <span>{lang === 'fr' ? words.askDeeper.label : 'Deeper'}</span>
              </button>
            )}
          </div>
        )}
      </div>
      <div
        ref={hairline ?? undefined}
        aria-hidden="true"
        className="coach-cue-hairline absolute inset-x-0 bottom-0 h-[2px] origin-left bg-[var(--cl-primary)]"
      />
    </div>
  )
}
