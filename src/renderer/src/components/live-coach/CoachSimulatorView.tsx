import { useCallback, useEffect, useReducer } from 'react'
import { ArrowRight, Building2, CheckCircle2, Newspaper, RotateCcw, X } from 'lucide-react'
import type { IntelBrief } from '@shared/live-coach/company-intel'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import {
  SIMULATOR_BEATS,
  currentSimulatorStep,
  initialSimulatorState,
  nextBeatDelayMs,
  reduceSimulator,
  type SimulatorState
} from '@shared/live-coach/simulator'
import type { CoachCue } from '@shared/live-coach/types'
import { CueCard } from './CueCard'

export interface CoachSimulatorViewProps {
  /** Optional verified Company Intel brief to feed directly into beat 2. */
  intelBrief?: IntelBrief | null
  onPin?: (cue: CoachCue) => void
  onAskDeeper?: (cue: CoachCue) => void
  onPrepCompany?: () => void
  onClose?: () => void
  compact?: boolean
}

function startState(intelBrief?: IntelBrief | null): SimulatorState {
  return reduceSimulator(initialSimulatorState(intelBrief), { type: 'start', intelBrief })
}

const SECONDARY_BUTTON =
  'no-drag cl-focus inline-flex items-center gap-1.5 rounded-full border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-3 py-1.5 text-[12px] font-medium text-[color:var(--color-ink)] transition-colors hover:border-[var(--color-hair-strong)] hover:bg-[var(--color-hair)]'
const COMPACT_SECONDARY_BUTTON =
  'no-drag cl-focus inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2.5 py-1 text-[11.5px] font-medium text-[color:var(--color-ink)] transition-colors hover:border-[var(--color-hair-strong)] hover:bg-[var(--color-hair)]'

/**
 * Self-contained 10-second interactive Live Coach preview.
 * Walks through instant reflex -> urgent objection CueCard -> verified media intel CueCard using the real CueCard.
 */
export function CoachSimulatorView({
  intelBrief,
  onPin,
  onAskDeeper,
  onPrepCompany,
  onClose,
  compact = false
}: CoachSimulatorViewProps): JSX.Element {
  const [sim, dispatch] = useReducer(reduceSimulator, intelBrief, startState)
  const step = currentSimulatorStep(sim)
  const copy = LIVE_COACH_COPY

  useEffect(() => {
    const delayMs = nextBeatDelayMs(sim)
    if (delayMs === null) return
    const timer = setTimeout(() => {
      dispatch({ type: 'advance' })
    }, delayMs)
    return () => clearTimeout(timer)
  }, [sim.phase, sim.beatIndex, sim.steps])

  const handleDoneCue = useCallback(() => {
    dispatch({ type: 'done-cue' })
  }, [])

  const handleSkipCue = useCallback(() => {
    dispatch({ type: 'skip-cue' })
  }, [])

  const handleNext = useCallback(() => {
    dispatch({ type: 'advance' })
  }, [])

  const handleReplay = useCallback(() => {
    dispatch({ type: 'start', intelBrief })
  }, [intelBrief])

  const isIntelBeat = Boolean(step?.cue && step.cue.type === 'context' && step.cue.key.startsWith('intel:'))
  const footerButton = compact ? COMPACT_SECONDARY_BUTTON : SECONDARY_BUTTON

  return (
    <div
      data-coach-simulator
      data-sim-phase={sim.phase}
      data-sim-beat={step?.id ?? 'done'}
      className={
        compact
          ? 'no-drag flex flex-col gap-2 rounded-[12px] border border-[var(--color-hair)] bg-[var(--color-chip-wash-quiet)] p-2.5'
          : 'no-drag flex flex-col gap-3 rounded-[14px] border border-[var(--color-hair)] bg-[var(--color-chip-wash-quiet)] p-3.5'
      }
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            data-sim-badge
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--color-re-chip-border)] bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[color:var(--color-ink)]"
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full bg-[var(--cl-primary)] ${
                sim.phase === 'running' ? 'motion-safe:animate-pulse' : ''
              }`}
            />
            {copy.tryCoach.badge}
          </span>
          <div aria-hidden="true" className="flex items-center gap-1">
            {SIMULATOR_BEATS.map((beat, idx) => {
              const active = sim.phase === 'running' && idx === sim.beatIndex
              const passed = sim.phase === 'done' || idx < sim.beatIndex
              return (
                <span
                  key={beat.id}
                  data-sim-dot={beat.id}
                  data-sim-dot-state={active ? 'active' : passed ? 'passed' : 'pending'}
                  className={`h-1.5 rounded-full transition-all ${
                    active
                      ? 'w-4 bg-[var(--cl-primary)]'
                      : passed
                        ? 'w-1.5 bg-[var(--color-ink-2)]'
                        : 'w-1.5 bg-[var(--color-hair-strong)]'
                  }`}
                />
              )
            })}
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            data-sim-close
            aria-label="Close preview"
            onClick={onClose}
            className="no-drag cl-focus inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-ink-2)] transition-colors hover:bg-[var(--color-hair)] hover:text-[color:var(--color-ink)]"
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>

      {step && (
        <div
          data-sim-transcript
          className={`rounded-[10px] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] ${
            compact ? 'px-2.5 py-1.5' : 'px-3 py-2'
          }`}
        >
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[color:var(--color-ink-3)]">
            Buyer
          </span>
          <p className="mt-0.5 text-[12px] leading-snug text-[color:var(--color-ink)]">{step.transcriptLine}</p>
        </div>
      )}

      {step?.reflex && !step.cue && (
        <div
          role="status"
          aria-live="polite"
          data-coach-reflex
          data-reflex-kind={step.reflex.kind}
          className="fade-up flex items-center gap-2 rounded-full border border-[var(--color-re-chip-border)] bg-[var(--color-accent-soft)] px-3 py-1.5 text-[12px] font-medium text-[color:var(--color-ink)] backdrop-blur-md"
        >
          <span
            aria-hidden="true"
            className="h-2 w-2 shrink-0 rounded-full bg-[var(--cl-primary)] motion-safe:animate-pulse"
          />
          <span className="min-w-0 truncate">{step.reflex.label}</span>
        </div>
      )}

      {step?.cue && (
        <div className="flex flex-col gap-1.5">
          {isIntelBeat && (
            <div
              data-coach-intel-cue
              className="flex items-center gap-1.5 px-0.5 text-[11px] font-medium text-[color:var(--color-ink-2)]"
            >
              <Newspaper size={12} aria-hidden="true" className="shrink-0 text-[color:var(--color-ink-3)]" />
              <span className="uppercase tracking-wider text-[color:var(--color-ink-3)]">{copy.intel.title}</span>
              {step.cue.citation && (
                <span
                  data-coach-intel-outlet
                  className="rounded-full border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] px-1.5 py-px text-[10px] font-medium text-[color:var(--color-ink)]"
                >
                  {step.cue.citation}
                </span>
              )}
            </div>
          )}
          <CueCard
            key={step.cue.id}
            cue={step.cue}
            onDone={handleDoneCue}
            onNotUseful={handleSkipCue}
            {...(onPin ? { onPin } : {})}
            {...(onAskDeeper ? { onAskDeeper } : {})}
          />
        </div>
      )}

      {sim.phase === 'done' && (
        <div
          data-sim-done
          className={`fade-up flex flex-col gap-2 rounded-[12px] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] ${
            compact ? 'px-3 py-2.5' : 'px-3.5 py-3'
          }`}
        >
          <div className="flex items-center gap-2 text-[13px] font-medium text-[color:var(--color-ink)]">
            <CheckCircle2 size={15} aria-hidden="true" className="shrink-0 text-[var(--color-success)]" />
            <span>Preview complete</span>
          </div>
          <p className="text-[12px] leading-snug text-[color:var(--color-ink-2)]">
            Live Coach stays quiet until a real objection, question, or verified company signal hits.
          </p>
        </div>
      )}

      <div className={compact ? 'flex items-center gap-1.5 pt-0.5' : 'flex flex-wrap items-center gap-2 pt-0.5'}>
        {sim.phase === 'running' && (
          <button type="button" data-sim-next onClick={handleNext} className={footerButton}>
            <span>{compact ? 'Next' : 'Next beat'}</span>
            <ArrowRight size={12} aria-hidden="true" />
          </button>
        )}
        <button type="button" data-sim-replay onClick={handleReplay} className={footerButton}>
          <RotateCcw size={12} aria-hidden="true" />
          <span>{copy.tryCoach.replay}</span>
        </button>
        {onPrepCompany && (
          <button type="button" data-sim-prep onClick={onPrepCompany} className={`${footerButton} ml-auto`}>
            <Building2 size={12} aria-hidden="true" />
            <span>{compact ? 'Prep' : 'Prep a company'}</span>
          </button>
        )}
      </div>
    </div>
  )
}
