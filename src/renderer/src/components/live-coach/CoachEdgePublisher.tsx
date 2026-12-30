import { useCallback, useEffect, useRef, useState } from 'react'
import type { CoachEdgePrepState } from '@shared/coach-edge'
import { visibleCue } from '@shared/live-coach/next-question'
import type { CoachCue } from '@shared/live-coach/types'
import { applyCoachEdgeAction, coachEdgeOff, coachEdgeView } from '../../lib/live-coach/coach-edge-bridge'
import { meetingNotes } from '../../lib/meeting-notes-live'
import { useCoachBrief } from '../../lib/live-coach/use-coach-brief'
import { useCoachContext } from '../../lib/live-coach/use-coach-context'
import type { LiveCoachApi } from '../../lib/live-coach/use-live-coach'

export interface CoachEdgeToolRequest {
  tool: 'prep' | 'demo'
  company?: string
  seq: number
}

interface PublisherProps {
  coach: LiveCoachApi
  listening: boolean
  stopping: boolean
  contentProtection: boolean
  /** Absent when the company has locked Hide from screen capture. */
  onHideIt?: () => void
  onAskDeeper?: (cue: CoachCue) => void
  onEnableMajorMedia?: () => Promise<void>
  requestedTool?: CoachEdgeToolRequest | null
  onClearRequestedTool?: () => void
}

/** Same ask the edge window used: on while the coach is enabled and not stopping, including when listen is idle. */
function contextActive(coach: LiveCoachApi, listening: boolean, stopping: boolean): boolean {
  if (stopping || coach.enabled !== true) return false
  if (listening || coach.harness === true) return !coach.consentNeeded && coach.state.status !== 'off'
  return true
}

/** Only mounted while the coach is on. It asks for the brief, publishes the view and applies the edge window's taps. */
export function CoachEdgeLivePublisher({
  coach,
  listening,
  stopping,
  contentProtection,
  onHideIt,
  onAskDeeper,
  onEnableMajorMedia,
  requestedTool,
  onClearRequestedTool
}: PublisherProps): null {
  const brief = useCoachBrief()
  const [scratchpad, setScratchpad] = useState(meetingNotes.get)
  useEffect(() => {
    setScratchpad(meetingNotes.get())
    return meetingNotes.subscribe(() => setScratchpad(meetingNotes.get()))
  }, [])
  const context = useCoachContext(contextActive(coach, listening, stopping))
  const [prep, setPrep] = useState<CoachEdgePrepState | null>(null)
  const prepGenRef = useRef(0)
  const inFlightPrepRef = useRef<{ key: string; gen: number; seq?: number } | null>(null)

  const runPrepCompany = useCallback((rawCompany: string, seq?: number): void => {
    const company = rawCompany.trim()
    if (company.length < 2) return
    const key = company.toLowerCase()
    if (inFlightPrepRef.current && inFlightPrepRef.current.key === key) {
      if (seq !== undefined) inFlightPrepRef.current.seq = seq
      return
    }
    const gen = ++prepGenRef.current
    inFlightPrepRef.current = { key, gen, ...(seq !== undefined ? { seq } : {}) }
    setPrep({ company, phase: 'loading', brief: null, ...(seq !== undefined ? { seq } : {}) })
    const askIntel = window.toto?.liveCoach?.intelTest
    if (typeof askIntel !== 'function') {
      inFlightPrepRef.current = null
      setPrep({ company, phase: 'error', brief: null, ...(seq !== undefined ? { seq } : {}) })
      return
    }
    void askIntel(company)
      .then((reply) => {
        if (prepGenRef.current !== gen) return
        const resolvedSeq = inFlightPrepRef.current?.gen === gen ? inFlightPrepRef.current.seq : seq
        if (inFlightPrepRef.current?.gen === gen) inFlightPrepRef.current = null
        const seqPart = resolvedSeq !== undefined ? { seq: resolvedSeq } : {}
        if (reply.kind === 'off') {
          setPrep({ company, phase: 'off', brief: null, ...seqPart })
          return
        }
        const hasPrepContent = Boolean(
          reply.brief &&
            (reply.brief.bullets.length > 0 ||
              (reply.brief.dossier &&
                (reply.brief.dossier.memoryContext.length > 0 ||
                  reply.brief.dossier.newsRecap.length > 0 ||
                  reply.brief.dossier.howToWorkWithThem.length > 0)))
        )
        if (reply.kind === 'ready' && reply.brief && hasPrepContent) {
          setPrep({ company: reply.brief.company || company, phase: 'ready', brief: reply.brief, ...seqPart })
          return
        }
        setPrep({ company, phase: 'empty', brief: null, failed: reply.failed, unasked: reply.unasked, ...seqPart })
      })
      .catch(() => {
        if (prepGenRef.current !== gen) return
        const resolvedSeq = inFlightPrepRef.current?.gen === gen ? inFlightPrepRef.current.seq : seq
        if (inFlightPrepRef.current?.gen === gen) inFlightPrepRef.current = null
        setPrep({
          company,
          phase: 'error',
          brief: null,
          ...(resolvedSeq !== undefined ? { seq: resolvedSeq } : {})
        })
      })
  }, [])

  const latest = useRef({
    coach,
    brief,
    onHideIt,
    onAskDeeper,
    onEnableMajorMedia,
    onClearRequestedTool,
    runPrepCompany
  })
  latest.current = {
    coach,
    brief,
    onHideIt,
    onAskDeeper,
    onEnableMajorMedia,
    onClearRequestedTool,
    runPrepCompany
  }
  const wasListening = useRef(false)
  const lastPublishedRef = useRef<string | null>(null)

  useEffect(() => {
    if (wasListening.current && !listening) {
      void Promise.resolve(window.toto?.liveCoach?.contextPin?.()).catch(() => {})
    }
    wasListening.current = listening
    if (!listening) meetingNotes.leave()
  }, [listening])

  useEffect(() => {
    const view = coachEdgeView({
      coach,
      brief,
      listening,
      stopping,
      contentProtection,
      shareLocked: !onHideIt,
      context,
      prep,
      scratchpad,
      openTool: requestedTool?.tool ?? null,
      openToolSeq: requestedTool?.seq,
      openToolCompany: requestedTool?.company ?? null
    })
    let serialized: string | null = null
    try {
      serialized = JSON.stringify(view)
    } catch {
      serialized = null
    }
    if (serialized !== null && serialized === lastPublishedRef.current) return
    lastPublishedRef.current = serialized
    // Main refuses coach-edge publishes with `owner-session-refused` when signed out or in unsigned preview;
    // swallow rejection and clear the dedupe cache so a later render retries instead of staying stuck on a stale view.
    void Promise.resolve(window.toto?.coachEdge?.publish(view)).catch(() => {
      if (lastPublishedRef.current === serialized) lastPublishedRef.current = null
    })
    // The hook hands back a new object each render; only what it holds decides whether the view changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    coach,
    coach.reflex,
    coach.nothingNew,
    brief.shown,
    brief.loading,
    brief.result,
    brief.intel,
    listening,
    stopping,
    contentProtection,
    !onHideIt,
    context,
    prep,
    scratchpad,
    requestedTool?.tool,
    requestedTool?.seq,
    requestedTool?.company
  ])

  useEffect(
    () =>
      window.toto?.coachEdge?.onAct((action) => {
        const {
          coach: c,
          brief: b,
          onHideIt: hide,
          onAskDeeper: deeper,
          onEnableMajorMedia: enableMedia,
          onClearRequestedTool: clearTool,
          runPrepCompany: runPrep
        } = latest.current
        if (action === 'nudge-now') {
          c.nudgeNow?.()
          return
        }
        applyCoachEdgeAction(action, {
          coach: c,
          brief: b,
          hideIt: () => hide?.(),
          askDeeper: (payload) => {
            if (payload) {
              const live = visibleCue(c.state)
              const cue: CoachCue =
                live && live.say === payload.say
                  ? live
                  : {
                      id: `edge-deeper:${Date.now()}`,
                      type: 'context',
                      key: 'edge-deeper',
                      chip: payload.chip ?? 'Coach',
                      say: payload.say,
                      why: payload.why ?? payload.chip ?? '',
                      ...(payload.citation ? { citation: payload.citation } : {}),
                      createdAtMs: Date.now(),
                      evidenceT: null,
                      priority: 0
                    }
              deeper?.(cue)
              return
            }
            const cue = visibleCue(c.state)
            if (cue) deeper?.(cue)
          },
          prepCompany: (company, seq) => runPrep(company, seq),
          noteAdd: meetingNotes.add,
          noteRemove: meetingNotes.remove,
          prepEnableMedia: () => {
            if (!enableMedia) return
            void enableMedia()
          },
          prepClear: () => {
            prepGenRef.current += 1
            inFlightPrepRef.current = null
            setPrep(null)
            clearTool?.()
          }
        })
      }),
    []
  )
  return null
}

/**
 * The overlay's side of the right-edge coach. It runs nothing and sends nothing while the coach is off: the one message
 * it ever sends then is the single "off" after the switch goes from on to off, which closes the edge window.
 */
export function CoachEdgePublisher(props: PublisherProps): JSX.Element | null {
  const on = props.coach.enabled === true
  const wasOn = useRef(false)
  const onClearRequestedTool = props.onClearRequestedTool
  useEffect(() => {
    if (!on) {
      if (wasOn.current) void Promise.resolve(window.toto?.coachEdge?.publish(coachEdgeOff())).catch(() => {})
      onClearRequestedTool?.()
    }
    wasOn.current = on
  }, [on, onClearRequestedTool])
  return on ? <CoachEdgeLivePublisher {...props} /> : null
}
