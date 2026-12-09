import { useCallback, useEffect, useRef, useState } from 'react'
import type { CoachEdgePrepState } from '@shared/coach-edge'
import { visibleCue } from '@shared/live-coach/next-question'
import type { CoachCue } from '@shared/live-coach/types'
import { applyCoachEdgeAction, coachEdgeOff, coachEdgeView } from '../../lib/live-coach/coach-edge-bridge'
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
  onHideIt(): void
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
  const context = useCoachContext(contextActive(coach, listening, stopping))
  const [prep, setPrep] = useState<CoachEdgePrepState | null>(null)
  const prepGenRef = useRef(0)
  const lastPrepCompanyRef = useRef('')

  const runPrepCompany = useCallback((rawCompany: string): void => {
    const company = rawCompany.trim()
    if (company.length < 2) return
    lastPrepCompanyRef.current = company
    const gen = ++prepGenRef.current
    setPrep({ company, phase: 'loading', brief: null })
    const askIntel = window.toto?.liveCoach?.intelTest
    if (typeof askIntel !== 'function') {
      setPrep({ company, phase: 'error', brief: null })
      return
    }
    void askIntel(company)
      .then((reply) => {
        if (prepGenRef.current !== gen) return
        if (reply.kind === 'off') {
          setPrep({ company, phase: 'off', brief: null })
          return
        }
        if (reply.kind === 'ready' && reply.brief && reply.brief.bullets.length > 0) {
          setPrep({ company: reply.brief.company || company, phase: 'ready', brief: reply.brief })
          return
        }
        setPrep({ company, phase: 'empty', brief: null })
      })
      .catch(() => {
        if (prepGenRef.current !== gen) return
        setPrep({ company, phase: 'error', brief: null })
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

  useEffect(() => {
    if (requestedTool?.tool === 'prep' && requestedTool.company && requestedTool.company.trim().length >= 2) {
      runPrepCompany(requestedTool.company)
    }
  }, [requestedTool?.seq, requestedTool?.tool, requestedTool?.company, runPrepCompany])

  useEffect(() => {
    if (wasListening.current && !listening) void window.toto?.liveCoach?.contextPin?.()
    wasListening.current = listening
  }, [listening])

  useEffect(() => {
    void window.toto?.coachEdge?.publish(
      coachEdgeView({
        coach,
        brief,
        listening,
        stopping,
        contentProtection,
        context,
        prep,
        openTool: requestedTool?.tool ?? null,
        openToolSeq: requestedTool?.seq
      })
    )
    // The hook hands back a new object each render; only what it holds decides whether the view changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    coach,
    coach.reflex,
    brief.shown,
    brief.loading,
    brief.result,
    brief.intel,
    listening,
    stopping,
    contentProtection,
    context,
    prep,
    requestedTool?.tool,
    requestedTool?.seq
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
          hideIt: hide,
          askDeeper: () => {
            const cue = visibleCue(c.state)
            if (cue) deeper?.(cue)
          },
          prepCompany: (company) => runPrep(company),
          prepEnableMedia: () => {
            const target = lastPrepCompanyRef.current
            if (!enableMedia) return
            void enableMedia().then(() => {
              if (target.length >= 2) runPrep(target)
            })
          },
          prepClear: () => {
            prepGenRef.current += 1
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
  useEffect(() => {
    if (!on && wasOn.current) void window.toto?.coachEdge?.publish(coachEdgeOff())
    wasOn.current = on
  }, [on])
  return on ? <CoachEdgeLivePublisher {...props} /> : null
}
