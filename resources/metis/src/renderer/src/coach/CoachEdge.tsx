import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type Ref } from 'react'
import { Building2, Eye, EyeOff, Lock, PanelRightClose, Unlock } from 'lucide-react'
import {
  COACH_FIRST_OPEN_MS, COACH_HOVER_GRACE_MS, coachActionNotice, coachEdgeContentHeight, isCoachEdgeLive,
  type CoachEdgeAction, type CoachEdgeView
} from '@shared/coach-edge'
import {
  COACH_EDGE_CLOSE_FALLBACK_MS, COACH_EDGE_ENTER_FALLBACK_MS, COACH_EDGE_REDUCED_CLOSE_FALLBACK_MS,
  COACH_EDGE_REDUCED_ENTER_FALLBACK_MS, coachEdgeMachineStep, initialCoachEdgeMachine,
  type CoachEdgeEffect, type CoachEdgeMachineEvent, type CoachEdgeMachineState, type CoachEdgePhase
} from '@shared/coach-edge-machine'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CoachMeetingContext } from '@shared/live-coach/meeting-context'
import type { CoachCue } from '@shared/live-coach/types'
import { FloatingScratchpadView, type FloatingScratchpadViewProps } from '../components/FloatingScratchpad'
import { CompanyPrepPanel } from '../components/CompanyPrepPanel'
import { LiveCoachMount } from '../components/live-coach/LiveCoachMount'
export type { CoachSimulatorViewProps } from '../components/live-coach/CoachSimulatorView'
import type { IntelTestReply } from '@shared/live-coach/company-intel'
import type { CoachBriefApi } from '../lib/live-coach/use-coach-brief'
import type { LiveCoachApi } from '../lib/live-coach/use-live-coach'
import { useCoachPanel } from '../lib/right-edge/use-coach-panel'

const act = (action: CoachEdgeAction): void => void window.toto.coachEdge.act(action)

type TimerKey = 'grace' | 'first' | 'enter' | 'close'

const prefersReduced = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** The overlay owns the engine; this window only draws what it published and sends taps back. */
export function CoachEdge(): JSX.Element | null {
  const [machine, setMachine] = useState<CoachEdgeMachineState>(() => ({
    ...initialCoachEdgeMachine(),
    reducedMotion: prefersReduced()
  }))
  const machineRef = useRef(machine)
  machineRef.current = machine
  const dispatchRef = useRef<(event: CoachEdgeMachineEvent) => void>(() => {})
  const timers = useRef<Partial<Record<TimerKey, number>>>({})
  const surfaceRef = useRef<HTMLDivElement | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const tabRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const keyboard = useRef(false)
  const returnFocus = useRef(false)
  const wasOpen = useRef(false)
  const lastRaw = useRef<number | null>(null)
  const lastSent = useRef<number | null>(null)
  const frame = useRef(0)
  const coachEdgeRef = useRef<{ park: () => void }>({ park: () => undefined })
  const [scratchOpen, setScratchOpen] = useState(false)
  const [scratchNotes, setScratchNotes] = useState<string[]>(() => loadCoachScratchpadNotes())
  const [scratchDraft, setScratchDraft] = useState('')
  const [scratchSaving, setScratchSaving] = useState(false)
  const [scratchSaved, setScratchSaved] = useState(false)
  const [activeTool, setActiveTool] = useState<'prep' | null>(null)
  const [externallyRequestedCompany, setExternallyRequestedCompany] = useState('')
  const [prepEpoch, setPrepEpoch] = useState(0)
  const activeToolRef = useRef<'prep' | null>(null)
  activeToolRef.current = activeTool
  const lastToolSeqRef = useRef<number | undefined>(undefined)
  const prepSeqRef = useRef(0)
  const isPrepLoadingRef = useRef(false)
  const prepResolversRef = useRef<
    Array<{ seq: number; resolve: (reply: IntelTestReply) => void; reject: (err: Error) => void }>
  >([])

  const clearTimer = (key: TimerKey): void => {
    const id = timers.current[key]
    if (id !== undefined) window.clearTimeout(id)
    timers.current[key] = undefined
  }

  const arm = (key: TimerKey, ms: number, event: CoachEdgeMachineEvent): void => {
    clearTimer(key)
    timers.current[key] = window.setTimeout(() => dispatchRef.current(event), ms)
  }

  const runEffect = (effect: CoachEdgeEffect): void => {
    const reduced = machineRef.current.reducedMotion
    switch (effect.type) {
      case 'open-window':
        void window.toto.coachEdge.open(lastSent.current ?? undefined)
        return
      case 'shut-window':
        lastSent.current = null
        lastRaw.current = null
        void window.toto.coachEdge.shut()
        // A focus-loss close never passes pointer-leave, so release the pointer when the panel is actually shut.
        void window.toto.coachEdge.hit?.(false)
        return
      case 'hold-on':
        act('hover-pause')
        return
      case 'hold-off':
        act('hover-resume')
        return
      case 'start-grace':
        arm('grace', COACH_HOVER_GRACE_MS, { type: 'grace-elapsed' })
        return
      case 'cancel-grace':
        clearTimer('grace')
        return
      case 'start-first-open':
        arm('first', COACH_FIRST_OPEN_MS, { type: 'first-open-elapsed' })
        return
      case 'cancel-first-open':
        clearTimer('first')
        return
      case 'start-enter-fallback':
        arm('enter', reduced ? COACH_EDGE_REDUCED_ENTER_FALLBACK_MS : COACH_EDGE_ENTER_FALLBACK_MS, {
          type: 'enter-done'
        })
        return
      case 'cancel-enter-fallback':
        clearTimer('enter')
        return
      case 'start-close-fallback':
        arm('close', reduced ? COACH_EDGE_REDUCED_CLOSE_FALLBACK_MS : COACH_EDGE_CLOSE_FALLBACK_MS, {
          type: 'exit-done'
        })
        return
      case 'cancel-close-fallback':
        clearTimer('close')
        return
    }
  }

  const commit = (event: CoachEdgeMachineEvent): void => {
    const next = coachEdgeMachineStep(machineRef.current, event)
    if (next.state === machineRef.current && next.effects.length === 0) return
    machineRef.current = next.state
    setMachine(next.state)
    for (const effect of next.effects) runEffect(effect)
  }

  const dispatch = (event: CoachEdgeMachineEvent): void => {
    // The window can grow under a still pointer, which never fires mouseenter.
    const mayClose = event.type === 'view' || event.type === 'first-open-elapsed' || event.type === 'grace-elapsed'
    const root = rootRef.current
    const inside =
      mayClose &&
      !machineRef.current.folded &&
      !machineRef.current.hovered &&
      root !== null &&
      typeof root.matches === 'function' &&
      root.matches(':hover')
    if (inside) commit({ type: 'pointer-enter' })
    commit(event)
  }
  const clearActiveTool = (): void => {
    isPrepLoadingRef.current = false
    prepResolversRef.current = []
    setActiveTool(null)
    setExternallyRequestedCompany('')
    act('prep-clear')
  }
  dispatchRef.current = dispatch
  coachEdgeRef.current.park = () => {
    if (activeToolRef.current !== null || machineRef.current.view?.openTool) clearActiveTool()
    dispatchRef.current({ type: 'fold' })
  }
  const { onCoachKey, foldCoach } = useCoachPanel(
    coachEdgeRef.current,
    true,
    machine.phase === 'shut' && machine.folded
  )

  const dismiss = (): void => {
    const curView = machineRef.current.view
    const hasTool = activeToolRef.current !== null || !!curView?.openTool
    const hasBrief = !!curView?.brief.shown && !curView.listening && !curView.stopping
    if (hasTool || hasBrief || machineRef.current.locked) {
      if (hasTool) clearActiveTool()
      commit({ type: 'fold' })
    } else {
      commit({ type: 'focus-out' })
      commit({ type: 'pointer-leave' })
      commit({ type: 'grace-elapsed' })
      commit({ type: 'first-open-elapsed' })
    }
    if (machineRef.current.phase === 'closing') commit({ type: 'exit-done' })
    if (machineRef.current.phase === 'shut') void window.toto.coachEdge.hit?.(false)
  }
  const dismissRef = useRef(dismiss)
  dismissRef.current = dismiss
  const revealed = machine.view !== null && machine.phase !== 'shut'
  useEffect(() => {
    if (revealed) {
      if (keyboard.current) {
        keyboard.current = false
        returnFocus.current = true
        focusFirstControl(panelRef.current)
      }
    } else if (wasOpen.current && returnFocus.current) {
      returnFocus.current = false
      tabRef.current?.focus()
    }
    wasOpen.current = revealed
  }, [revealed])
  useEffect(() => {
    if (!revealed || machine.view?.consentNeeded) return
    if (typeof window.addEventListener !== 'function') return
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      returnFocus.current = true
      dismissRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [revealed, machine.view?.consentNeeded])

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const apply = (): void => dispatchRef.current({ type: 'reduced-motion', value: mq.matches })
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [])

  useEffect(() => {
    let live = true
    const stop = window.toto.coachEdge.onView((payload) => {
      if (!live) return
      dispatchRef.current({ type: 'view', view: isCoachEdgeLive(payload) ? payload : null })
    })
    return () => {
      live = false
      stop()
    }
  }, [])

  useEffect(() => {
    if (machine.phase === 'shut') {
      lastRaw.current = null
      lastSent.current = null
    }
    const el = surfaceRef.current
    const measuring = machine.phase === 'opening' || machine.phase === 'open'
    if (!el || !measuring || typeof ResizeObserver === 'undefined') return
    let live = true
    const measure = (entry?: ResizeObserverEntry): void => {
      if (!live) return
      const box = entry?.borderBoxSize
      const block = Array.isArray(box) ? box[0]?.blockSize : undefined
      const raw = el.scrollHeight > 0 ? el.scrollHeight : typeof block === 'number' ? block : 0
      const height = coachEdgeContentHeight(raw, lastRaw.current)
      if (height === null) return
      // Never shrink downward mid-lookup while a prep request is in flight.
      if (isPrepLoadingRef.current && lastSent.current !== null && height < lastSent.current) return
      lastRaw.current = raw
      if (height === lastSent.current) return
      lastSent.current = height
      void window.toto.coachEdge.open(height)
    }
    const schedule = (entry?: ResizeObserverEntry): void => {
      if (typeof requestAnimationFrame !== 'function') {
        measure(entry)
        return
      }
      if (frame.current) cancelAnimationFrame(frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0
        measure(entry)
      })
    }
    const observer = new ResizeObserver((entries) => schedule(entries[entries.length - 1]))
    observer.observe(el)
    measure()
    return () => {
      live = false
      observer.disconnect()
      if (frame.current) cancelAnimationFrame(frame.current)
      frame.current = 0
    }
  }, [machine.phase, activeTool, prepEpoch])

  useEffect(
    () => () => {
      for (const key of ['grace', 'first', 'enter', 'close'] as const) clearTimer(key)
    },
    []
  )

  const view = machine.view
  useEffect(() => {
    if (view?.listening || view?.consentNeeded) {
      setActiveTool(null)
      setExternallyRequestedCompany('')
    }
  }, [view?.listening, view?.consentNeeded])

  const localToolOpen = !view?.listening && !view?.consentNeeded && activeTool !== null
  useEffect(() => {
    dispatchRef.current({ type: 'tool-active', active: localToolOpen })
  }, [localToolOpen])

  useEffect(() => {
    if (view?.openTool === 'prep' && view.openToolSeq !== lastToolSeqRef.current) {
      lastToolSeqRef.current = view.openToolSeq
      setActiveTool('prep')
      setExternallyRequestedCompany(view.openToolCompany?.trim() ?? '')
    }
  }, [view?.openTool, view?.openToolSeq, view?.openToolCompany])

  // Resolve pending CompanyPrepPanel lookups only when the overlay publishes a matching seq.
  useEffect(() => {
    const p = view?.prep
    if (!p || p.phase === 'idle' || p.phase === 'loading' || p.seq === undefined) return
    const matched = prepResolversRef.current.filter((w) => w.seq === p.seq)
    if (matched.length === 0) return
    prepResolversRef.current = prepResolversRef.current.filter((w) => w.seq > p.seq!)
    if (prepResolversRef.current.length === 0) {
      isPrepLoadingRef.current = false
      setPrepEpoch((n) => n + 1)
    }
    if (p.phase === 'error') {
      for (const w of matched) w.reject(new Error('Company prep lookup failed'))
      return
    }
    const reply: IntelTestReply =
      p.phase === 'ready'
        ? { kind: 'ready', brief: p.brief }
        : p.phase === 'off'
          ? { kind: 'off', brief: null }
          : { kind: 'empty', brief: null }
    for (const w of matched) w.resolve(reply)
  }, [view?.prep])

  const lookupCompanyViaCoachEdge = (company: string): Promise<IntelTestReply> =>
    new Promise((resolve, reject) => {
      const seq = ++prepSeqRef.current
      isPrepLoadingRef.current = true
      prepResolversRef.current.push({ seq, resolve, reject })
      act({ type: 'prep-company', company, seq })
    })
  const scratchpadPath =
    (view as (CoachEdgeView & { meetingFilePath?: string | null }) | null)?.meetingFilePath ?? null
  const commitScratchNotes = async (next: string[]): Promise<void> => {
    setScratchNotes(next)
    setScratchSaved(false)
    setScratchSaving(true)
    try {
      await persistCoachScratchpadNotes(next, scratchpadPath)
      if (next.length > 0) setScratchSaved(true)
    } finally {
      setScratchSaving(false)
    }
  }
  const scratchpadProps: FloatingScratchpadViewProps = {
    open: scratchOpen,
    notes: scratchNotes,
    draft: scratchDraft,
    saving: scratchSaving,
    savedFlag: scratchSaved,
    onToggleOpen: () => setScratchOpen((v) => !v),
    onClose: () => setScratchOpen(false),
    onDraftChange: setScratchDraft,
    onAddBullet: async () => {
      const clean = scratchDraft.trim()
      if (!clean) return
      setScratchDraft('')
      await commitScratchNotes([...scratchNotes, clean])
    },
    onRemoveBullet: async (index: number) => {
      await commitScratchNotes(scratchNotes.filter((_, i) => i !== index))
    }
  }
  const coach = useMemo<LiveCoachApi | null>(
    () =>
      view && {
        state: view.state,
        done: () => act('done'),
        notUseful: () => act('not-useful'),
        togglePause: () => act('toggle-pause'),
        confirmAction: () => act('cue-action'),
        nudgeNow: () => act('nudge-now'),
        userPaused: view.userPaused,
        consentNeeded: view.consentNeeded,
        answerConsent: (accepted) => act(accepted ? 'consent-accept' : 'consent-refuse'),
        harness: view.harness,
        enabled: true,
        aiReady: view.aiReady,
        reflex: view.reflex ?? null,
        actionNotice: coachActionNotice(view.actionNotice)
      },
    [view]
  )
  const brief = useMemo<CoachBriefApi | null>(
    () =>
      view && {
        ...view.brief,
        open: () => act('brief-open'),
        close: () => act('brief-close'),
        refresh: () => act('brief-refresh')
      },
    [view]
  )
  if (!view || !coach || !brief) return null
  return (
    <CoachEdgeSurface
      view={view}
      coach={coach}
      brief={brief}
      context={view.context ?? null}
      phase={machine.phase}
      hasUnreadCue={machine.hasUnreadCue}
      locked={machine.locked}
      onToggleLock={() => dispatch({ type: 'toggle-lock' })}
      scratchpad={scratchpadProps}
      activeTool={activeTool}
      prepInitialCompany={externallyRequestedCompany}
      onToggleTool={(next) => {
        setExternallyRequestedCompany('')
        setActiveTool((cur) => {
          const target = cur === next ? null : next
          if (target !== 'prep') {
            isPrepLoadingRef.current = false
            prepResolversRef.current = []
          }
          if (target === null) act('prep-clear')
          return target
        })
      }}
      onLookupCompany={lookupCompanyViaCoachEdge}
      onEnableMajorMedia={async () => {
        act('prep-enable-media')
        await new Promise((r) => setTimeout(r, 250))
      }}
      onPinText={(text) => {
        setScratchOpen(true)
        void commitScratchNotes([...scratchNotes, text])
      }}
      onPinCue={(cue) => {
        const cite = cue.citation ? ` (${cue.citation})` : ''
        const line = `[${cue.chip}] "${cue.say}"${cite}`
        setScratchOpen(true)
        void commitScratchNotes([...scratchNotes, line])
      }}
      onAskDeeperCue={(cue) =>
        act({
          type: 'ask-deeper',
          say: cue.say,
          chip: cue.chip,
          ...(cue.citation ? { citation: cue.citation } : {}),
          ...(cue.why ? { why: cue.why } : {})
        })
      }
      rootRef={rootRef}
      surfaceRef={surfaceRef}
      onKeyDown={onCoachKey}
      foldCoach={foldCoach}
      tabRef={tabRef}
      panelRef={panelRef}
      onEnter={() => {
        void window.toto.coachEdge.hit?.(true)
        dispatch({ type: 'pointer-enter' })
      }}
      onLeave={() => {
        void window.toto.coachEdge.hit?.(false)
        dispatch({ type: 'pointer-leave' })
      }}
      onTabKey={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        keyboard.current = true
        void window.toto.coachEdge.hit?.(true)
        dispatch({ type: 'focus-in' })
      }}
      onFocus={() => dispatch({ type: 'focus-in' })}
      onBlur={() => {
        // A blur while the panel is up is the user leaving. Escape already shut, so that blur must still return focus.
        if (machineRef.current.phase !== 'shut') returnFocus.current = false
        dispatch({ type: 'focus-out' })
      }}
      onEscape={() => {
        returnFocus.current = true
        dismiss()
      }}
      onAnimationEnd={(name) => {
        if (name.includes('coach-edge-in')) dispatch({ type: 'enter-done' })
        else if (name.includes('coach-edge-out')) dispatch({ type: 'exit-done' })
      }}
    />
  )
}

const PANEL_FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

function focusFirstControl(root: HTMLElement | null): void {
  if (!root) return
  const nodes = root.querySelectorAll<HTMLElement>(PANEL_FOCUSABLE)
  for (const node of nodes) {
    const hidden = node.getAttribute('aria-hidden') === 'true' || node.getAttribute('aria-disabled') === 'true'
    // Fold and Lock are header controls. Keyboard open still lands on the first coach control.
    if (node.hasAttribute('data-coach-fold') || node.hasAttribute('data-coach-lock')) continue
    if (hidden || node.hasAttribute('disabled') || node.hasAttribute('hidden')) continue
    node.focus()
    return
  }
  root.focus()
}

function isCoachTab(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.getAttribute('data-coach-affordance') === 'right'
}

const COACH_SCRATCHPAD_STORAGE_KEY = 'metis.coach.scratchpad'

function loadCoachScratchpadNotes(): string[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return []
    const raw = window.localStorage.getItem(COACH_SCRATCHPAD_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

async function persistCoachScratchpadNotes(notes: string[], meetingFilePath?: string | null): Promise<void> {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage?.setItem(COACH_SCRATCHPAD_STORAGE_KEY, JSON.stringify(notes))
    }
  } catch {
    // Best-effort local persistence when storage is unavailable
  }
  if (notes.length === 0 || !meetingFilePath) return
  try {
    await window.toto?.meetingWorkflows?.saveScratchpadNotes({
      filePath: meetingFilePath,
      notes,
      timestamp: new Date().toISOString()
    })
  } catch {
    // Never crash the overlay if IPC is unavailable or the meeting file is not yet saved
  }
}

const toolSwitchClass = (active: boolean): string =>
  `no-drag cl-focus inline-flex w-full items-center justify-center gap-1.5 rounded-[10px] border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors ${
    active
      ? 'border-[var(--color-re-chip-border)] bg-[var(--color-re-active-fill)] text-[color:var(--color-ink)]'
      : 'border-[var(--color-hair)] bg-[var(--color-chip-wash)] text-[color:var(--color-ink-2)] hover:text-[color:var(--color-ink)]'
  }`

/** What the edge window draws: the resting pill while shut, the coach panel while it opens, shows, or closes. */
export function CoachEdgeSurface({
  view,
  coach,
  brief,
  context,
  phase,
  hasUnreadCue = false,
  locked = false,
  onToggleLock,
  scratchpad,
  activeTool = null,
  prepInitialCompany = '',
  onToggleTool,
  onLookupCompany,
  onEnableMajorMedia,
  onPinText,
  onPinCue,
  onAskDeeperCue,
  rootRef,
  surfaceRef,
  tabRef,
  panelRef,
  onEnter,
  onLeave,
  onKeyDown,
  foldCoach,
  onTabKey,
  onFocus,
  onBlur,
  onEscape,
  onAnimationEnd
}: {
  view: CoachEdgeView
  coach: LiveCoachApi
  brief: CoachBriefApi
  context?: CoachMeetingContext | null
  phase: CoachEdgePhase
  hasUnreadCue?: boolean
  locked?: boolean
  onToggleLock?: () => void
  scratchpad?: FloatingScratchpadViewProps
  activeTool?: 'prep' | null
  prepInitialCompany?: string
  onToggleTool?: (tool: 'prep') => void
  onLookupCompany?: (company: string) => Promise<IntelTestReply>
  onEnableMajorMedia?: () => Promise<void>
  onPinText?: (text: string) => void
  onPinCue?: (cue: CoachCue) => void
  onAskDeeperCue?: (cue: CoachCue) => void
  rootRef?: Ref<HTMLDivElement>
  surfaceRef?: Ref<HTMLDivElement>
  tabRef?: Ref<HTMLButtonElement>
  panelRef?: Ref<HTMLDivElement>
  onEnter(): void
  onLeave(): void
  onKeyDown?(event: ReactKeyboardEvent<HTMLElement>): void
  foldCoach?(dock: ParentNode): void
  onTabKey?(event: ReactKeyboardEvent<HTMLButtonElement>): void
  onFocus?(): void
  onBlur?(): void
  /** Escape while the panel is open and no consent question is showing. */
  onEscape?(): void
  onAnimationEnd?(name: string): void
}): JSX.Element {
  const open = phase !== 'shut'
  const shownTool = view.listening || view.consentNeeded ? null : activeTool
  const waiting = !view.consentNeeded && !view.brief.shown && (!view.listening || view.state.status === 'off')
  const showScratchpad =
    !view.consentNeeded &&
    scratchpad !== undefined &&
    ((view.listening && !waiting) || scratchpad.open || scratchpad.notes.length > 0)
  return (
    <div
      ref={rootRef}
      className="coach-edge"
      data-coach-dock="screen-right"
      data-coach-edge="right"
      data-coach-phase={phase}
      tabIndex={-1}
      data-coach-open={open ? 'true' : 'false'}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onFocus={(event) => {
        if (isCoachTab(event.target)) return
        onFocus?.()
      }}
      onBlur={(event) => {
        const next = event.relatedTarget
        if (next instanceof Node && event.currentTarget.contains(next)) return
        onBlur?.()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open || view.consentNeeded) return
        const target = event.target
        if (target instanceof HTMLElement && target.hasAttribute('data-coach-fold')) {
          onKeyDown?.(event)
          return
        }
        event.preventDefault()
        event.stopPropagation()
        onEscape?.()
      }}
    >
      {open ? (
        <div
          ref={panelRef}
          className={`coach-edge__panel coach-edge__panel--${phase}`}
          data-coach-panel=""
          tabIndex={-1}
          onAnimationEnd={(event) => {
            if (event.target !== event.currentTarget) return
            onAnimationEnd?.(event.animationName)
          }}
        >
          <div className="coach-edge__surface live-coach-surface" ref={surfaceRef}>
            <header className="coach-edge__header">
              <span
                className="coach-edge__visibility"
                data-coach-visibility={view.contentProtection ? 'private' : 'visible'}
              >
                {view.contentProtection ? (
                  <>
                    <EyeOff size={12} aria-hidden="true" />
                    <span>Private</span>
                  </>
                ) : (
                  <>
                    <Eye size={12} aria-hidden="true" />
                    <span>Visible</span>
                  </>
                )}
              </span>
              <div className="coach-edge__header-actions">
                <button
                  type="button"
                  data-coach-lock
                  data-locked={locked ? 'true' : 'false'}
                  aria-pressed={locked}
                  aria-label={locked ? 'Unlock panel' : 'Lock panel open'}
                  title={locked ? 'Unlock Coach panel' : 'Lock Coach panel open'}
                  className="coach-edge__lock no-drag focus-ring"
                  onClick={(event) => {
                    event.stopPropagation()
                    onToggleLock?.()
                  }}
                >
                  {locked ? <Lock size={12} aria-hidden="true" /> : <Unlock size={12} aria-hidden="true" />}
                  <span>{locked ? 'Locked' : 'Lock'}</span>
                </button>
                <button
                  type="button"
                  data-coach-fold
                  aria-label="Fold"
                  className="coach-edge__fold no-drag focus-ring"
                  onClick={(event) => {
                    event.stopPropagation()
                    const dock = event.currentTarget.closest('[data-coach-dock]')
                    foldCoach?.(dock instanceof HTMLElement ? dock : document)
                  }}
                >
                  <PanelRightClose size={12} aria-hidden="true" />
                  <span>Fold</span>
                </button>
              </div>
            </header>
            {!view.listening && !view.consentNeeded && onToggleTool && (
              <div role="group" aria-label="Coach tools">
                <button
                  type="button"
                  data-coach-edge-prep-toggle
                  aria-pressed={shownTool === 'prep'}
                  onClick={() => onToggleTool('prep')}
                  className={toolSwitchClass(shownTool === 'prep')}
                >
                  <Building2 size={12} aria-hidden="true" />
                  <span>Prep a meeting</span>
                </button>
              </div>
            )}
            {shownTool === 'prep' && (
              <div data-coach-edge-prep-panel>
                <CompanyPrepPanel
                  compact
                  initialCompany={prepInitialCompany}
                  lookupCompany={onLookupCompany}
                  onEnableMajorMedia={onEnableMajorMedia}
                  onPinToScratchpad={onPinText}
                />
              </div>
            )}
            {waiting && !shownTool && (
              <p data-coach-waiting className="coach-edge__waiting">
                {LIVE_COACH_COPY.edgeWaiting}
              </p>
            )}
            {!shownTool && (
              <LiveCoachMount
                coach={coach}
                brief={brief}
                listening={view.listening}
                stopping={view.stopping}
                minimized={false}
                context={context}
                {...(onPinCue ? { onPin: onPinCue } : {})}
                {...(onAskDeeperCue ? { onAskDeeper: onAskDeeperCue } : {})}
              />
            )}
            {showScratchpad && scratchpad && (
              <div>
                <FloatingScratchpadView {...scratchpad} />
              </div>
            )}
          </div>
        </div>
      ) : (
        <button
          ref={tabRef}
          type="button"
          className="coach-edge__tab"
          aria-label="Show the coach"
          data-coach-affordance="right"
          data-coach-toggle
          onClick={onEnter}
          onKeyDown={onTabKey}
        >
          <span
            className="coach-edge__pill"
            aria-hidden="true"
            data-listening={view.listening && !view.stopping ? 'true' : 'false'}
            data-has-cue={hasUnreadCue ? 'true' : 'false'}
          />
        </button>
      )}
    </div>
  )
}
