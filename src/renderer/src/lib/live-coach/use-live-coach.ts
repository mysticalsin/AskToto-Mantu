import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { type CoachAnalyzeResult, nextAnalysisDue, verifyAnalysis } from '@shared/live-coach/analysis'
import { coachText } from '@shared/live-coach/copy'
import { verifyInsight } from '@shared/live-coach/insight-verify'
import { arbiterStep, cueTypeBlocked } from '@shared/live-coach/arbiter'
import type { CoachBrief } from '@shared/live-coach/brief'
import {
  type CoachState,
  applyAnalysis,
  coachFeedback,
  coachHold,
  coachStep,
  initialCoachState,
  markModelUnavailable
} from '@shared/live-coach/engine'
import { type ConsentState, coachMayRun, meetingKeyOf } from '@shared/live-coach/consent'
import {
  CONTEXT_EVERY_MS,
  composeCoachBrief,
  contextKeysOf,
  contextOffer,
  markContextTaken
} from '@shared/live-coach/live-context'
import { meetingLang } from '@shared/live-coach/language'
import type { CoachMeetingContext } from '@shared/live-coach/meeting-context'
import { speechLines } from '@shared/live-coach/pace'
import { detectLiveReflex, type LiveReflex } from '@shared/live-coach/reflex'
import {
  BACKSTOP_MS,
  BACKSTOP_WORDS,
  REASON_GAP_MS,
  STALE_REPLY_MS,
  hasUrgentSignal,
  recentWindow,
  wordsSince
} from '@shared/live-coach/trigger'
import { CHECKLIST_ITEMS, INTENSITY } from '@shared/live-coach/types'
import type { TranscriptLine } from '@shared/transcript-line'
import type { CaptureDegraded } from '../listen-capture-state'
import { type CompanyIntelFeed, createCompanyIntelFeed } from './company-intel-feed'
import { type CoachSourceFeed, createCoachSourceFeed } from './coach-source-feed'
import {
  bindCallClock,
  requestCueAction,
  resetActionNotice,
  resyncedRecordingStart,
  shown,
  type NoticeClock
} from './live-coach-guards'
import { harnessInput, useCoachHarness } from './use-coach-harness'
import { recognizerFailed, transcriptHealth } from './transcript-health'

const TICK_MS = 1000
export const URGENT_GAP_FLOOR_MS = REASON_GAP_MS
/** The heard label stays until the reply lands; this is the longest a reply can take. */
const REFLEX_TTL_MS = 13_000
const NOTHING_NEW_MS = 6_000
const CONSENT_LOAD_FALLBACK_MS = 5_000
const UNAVAILABLE_PAUSE_MS = 60_000
const FAILED_BACKOFF_BASE_MS = 15_000
const FAILED_BACKOFF_MAX_MS = 60_000
const FAILURES_BEFORE_PAUSE = 2
/** A brief older than this belongs to some earlier meeting and is not used in a call. */
const BRIEF_MAX_AGE_MS = 60 * 60_000

export { hasUrgentSignal }

/** While no AI is ready, main is asked again every this many ticks: a tool connected mid-call starts the checks. */
const AI_RECHECK_TICKS = 15
/** While the held brief is not the meeting under way, main is asked again every this many ticks. */
const BRIEF_RECHECK_TICKS = 60

type CoachSettings = Pick<PublicSettings, 'liveCoach' | 'liveCoachIntensity'> &
  Partial<Pick<PublicSettings, 'audioSource' | 'mode'>>

/** The model check's own clock: when it last ran, what it has read, and how long to leave it alone. */
interface Checks {
  lastAtMs: number
  sentCount: number
  inFlight: boolean
  /** Coach now was pressed while a check ran: one more follows it. */
  pressed: boolean
  failures: number
  backoffLevel: number
  pausedUntilMs: number
}
const freshChecks = (): Checks => ({
  lastAtMs: 0,
  sentCount: 0,
  inFlight: false,
  pressed: false,
  failures: 0,
  backoffLevel: 0,
  pausedUntilMs: 0
})

const NOT_ASKED: CoachState = { ...initialCoachState(), status: 'off' }

export interface LiveCoachApi {
  state: CoachState
  done(): void
  notUseful(): void
  togglePause(): void
  userPaused: boolean
  /** The coach is on and this meeting has no recorded yes or no yet: the consent gate shows and nothing else does. */
  consentNeeded: boolean
  /** True while listening and this meeting explicitly declined live coach, so the panel can offer a turn-on action. */
  consentRefused?: boolean
  answerConsent(accepted: boolean): void
  /** A QA harness meeting is standing in for the recording: the mount shows the coach although nothing is listening. */
  harness?: boolean
  /** The person's switch and the organisation's switch both allow the coach: the pre-call brief may show. */
  enabled?: boolean
  /** Main's answer on whether any AI could run the model check. Null until it has answered. */
  aiReady?: boolean | null
  /**
   * The person's click on the visible cue's suggested action. It hands the proposal to the confirm-gated push,
   * which asks again in main before anything is written. Nothing else ever sends one.
   */
  confirmAction?(): void
  /** Set while that action is waiting on confirm, or after the confirm failed. */
  actionNotice?: 'asking' | 'failed' | null
  /** Hold the visible cue while the pointer is on it, and give the time back when it leaves. */
  setHold?(held: boolean): void
  /** Trigger an immediate contextual model check while live, bypassing the interval cooldown. */
  nudgeNow?(): void
  /** Set for a few seconds when Coach now found nothing worth saying. */
  nothingNew?: boolean
  /** The goal typed on the consent card. Kept in memory for this meeting only. */
  setGoal?(goal: string): void
  /** Sub-millisecond local reflex while the model prepares a cue for a live buyer turn. */
  reflex?: LiveReflex | null
}

export interface LiveCoachInput {
  lines: readonly TranscriptLine[]
  listening: boolean
  capturing: boolean
  paused: boolean
  error: string | null
  meetingStartMs: number
  plannedEndMs?: number | null
  settings: CoachSettings | null
  orgCoachingOff: boolean
  /** The speech recognizer is ready or loading. Absent means unknown, which is treated as live. */
  recognizerLive?: boolean
  /** The capture's degraded state. A `them` side means the far side is not heard. */
  captureDegraded?: Pick<CaptureDegraded, 'side'> | null
  /** Live account context (people, open deals, prior meetings, wins, news) fed into Coach AI checks. */
  meetingContext?: CoachMeetingContext | null
}

/** No settings, no coach. The person's switch and the organisation's switch must both allow it. */
export function coachEnabled(settings: Pick<PublicSettings, 'liveCoach'> | null, orgCoachingOff: boolean): boolean {
  return settings !== null && settings.liveCoach && !orgCoachingOff
}

/**
 * Runs the coach engine once a second while recording, but only after the person said yes for this meeting: until
 * then (and after a no) there is no tick, no cue and no model check. The cues are local rules. A model check on the
 * cheap tier runs every 5 to 15 s (by level) to tick the checklist and fill the capture list; when it cannot, the
 * local cues keep working.
 */
export function useLiveCoach(real: LiveCoachInput): LiveCoachApi {
  const harness = useCoachHarness()
  const harnessOn = harness !== null
  const i = harness ? harnessInput(real, harness) : real
  const [state, setState] = useState<CoachState>(initialCoachState)
  const [userPaused, setUserPaused] = useState(false)
  /** `loading` until main has answered for this meeting, so a decision already recorded never flashes the gate. */
  const [consent, setConsent] = useState<ConsentState | 'loading'>('loading')
  const input = useRef(i)
  input.current = i
  const consentRef = useRef<ConsentState | 'loading'>(consent)
  consentRef.current = consent
  const meetingStart = useRef(0)
  /** Bumped when listening starts or stops, so an answer from an earlier meeting is dropped. */
  const meeting = useRef(0)
  const enabled = coachEnabled(i.settings, i.orgCoachingOff)
  const accepted = consent === 'accepted'
  const current = useRef(state)
  const paused = useRef(false)
  const quiet = useRef(true)
  const calendarEndMs = useRef<number | null>(null)
  const asking = useRef(false)
  const noticeClock = useRef<NoticeClock>({ timer: null })
  const consentPending = useRef(false)
  const [actionNotice, setActionNotice] = useState<'asking' | 'failed' | null>(null)
  const offered = useRef(false)
  const startedAt = useRef(0)
  const checks = useRef(freshChecks())
  /** Bumped when listening stops, so a model result that arrives late is dropped. */
  const run = useRef(0)
  /** The brief read before the call: main builds none during one. It reaches the coach only after a recorded yes. */
  const [heldBrief, setHeldBrief] = useState<CoachBrief | null>(null)
  /** When the last context line was offered, so no two come within five minutes. */
  const contextAt = useRef(Number.NEGATIVE_INFINITY)
  /** The context lines offered this call, so one the arbiter lets go of is not offered again. */
  const contextOffered = useRef(new Set<string>())
  /** The held brief's meeting, once main said it is the one under way. A brief of any other meeting is never used. */
  const [briefMeeting, setBriefMeeting] = useState<string | null>(null)
  const heldKeyRef = useRef<string | null>(null)
  const briefMeetingRef = useRef<string | null>(null)
  /** Main's answer on whether any AI could run the model check. Null until it has answered for this meeting. */
  const [aiReady, setAiReady] = useState<boolean | null>(null)
  const aiReadyRef = useRef<boolean | null>(null)
  const [reflex, setReflex] = useState<LiveReflex | null>(null)
  const reflexTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reflexScannedCountRef = useRef(0)
  const goalRef = useRef('')
  /** The last lines shown this meeting, so the model does not say them again. */
  const shownRef = useRef<string[]>([])
  const [nothingNew, setNothingNew] = useState(false)
  const nothingNewTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sayNothingNew = useCallback((yes: boolean): void => {
    if (nothingNewTimer.current !== null) clearTimeout(nothingNewTimer.current)
    nothingNewTimer.current = yes ? setTimeout(() => setNothingNew(false), NOTHING_NEW_MS) : null
    setNothingNew(yes)
  }, [])

  const clearReflex = useCallback((): void => {
    if (reflexTimerRef.current !== null) {
      clearTimeout(reflexTimerRef.current)
      reflexTimerRef.current = null
    }
    setReflex(null)
  }, [])

  const showReflex = useCallback((next: LiveReflex): void => {
    if (reflexTimerRef.current !== null) clearTimeout(reflexTimerRef.current)
    setReflex(next)
    reflexTimerRef.current = setTimeout(() => {
      reflexTimerRef.current = null
      setReflex(null)
    }, REFLEX_TTL_MS)
  }, [])
  /** Cues from the connections the person allowed: made once, held, and fed to the engine as candidates. */
  const sourceFeed = useRef<CoachSourceFeed | null>(null)
  sourceFeed.current ??= createCoachSourceFeed({
    sourcesList: async () => (await window.toto?.liveCoach?.sourcesList?.()) ?? [],
    sourcesQuery: async (request) => (await window.toto?.liveCoach?.sourcesQuery?.(request)) ?? []
  })

  /** Cited company intel (news, filings, profile) from the sources switched on: at most one cue at a time. */
  const intelFeed = useRef<CompanyIntelFeed | null>(null)
  intelFeed.current ??= createCompanyIntelFeed({
    intelCues: async (request) => (await window.toto?.liveCoach?.intelCues?.(request)) ?? null
  })

  const publish = useCallback((next: CoachState): void => {
    const changed = shown(next) !== shown(current.current)
    current.current = next
    if (changed) setState(next)
  }, [])

  const check = useCallback(
    (now: number, force = false): void => {
      const cur = input.current
      const before = current.current
      if ((force && !cur.listening) || before.status === 'off' || !coachMayRun(consentRef.current as ConsentState)) {
        return
      }
      if (aiReadyRef.current !== true) {
        // No model call until main says an AI is ready. Once it said no, the model rows read as a dash.
        if (aiReadyRef.current === false && !before.modelAttempted) publish(markModelUnavailable(before))
        return
      }
      const c = checks.current
      const final = speechLines(cur.lines).length
      if (final < c.sentCount) c.sentCount = 0
      const intensity = cur.settings?.liveCoachIntensity ?? 'standard'
      if (c.inFlight && force) c.pressed = true
      if (c.inFlight || final === 0) return
      const asked = force || c.pressed
      // A question or a worry is a reason to ask at once; otherwise only a long stretch of new talk is.
      const due =
        asked ||
        (hasUrgentSignal(cur.lines, c.sentCount)
          ? now - c.lastAtMs >= REASON_GAP_MS && now >= c.pausedUntilMs
          : nextAnalysisDue({
              nowMs: now,
              lastAtMs: Math.max(c.lastAtMs, startedAt.current),
              minIntervalMs: BACKSTOP_MS,
              inFlight: c.inFlight,
              newFinalLines: wordsSince(cur.lines, c.sentCount) >= BACKSTOP_WORDS ? 1 : 0,
              failures: c.failures,
              pausedUntilMs: c.pausedUntilMs
            }))
      const sent = due ? recentWindow(cur.lines) : []
      if (sent.length === 0) return
      const mode = cur.settings?.mode
      const sales = mode === 'sales' || mode === 'cold-call'
      const open = sales ? CHECKLIST_ITEMS.filter((item) => before.checklist[item] !== 'done') : []
      const goal = goalRef.current
      const notes = composeCoachBrief(before.brief, cur.meetingContext ?? null)
      sayNothingNew(false)
      c.inFlight = true
      c.pressed = false
      c.lastAtMs = now
      c.sentCount = final
      const mine = run.current
      const finish = (result: CoachAnalyzeResult): void => {
        if (run.current !== mine) return
        c.inFlight = false
        clearReflex()
        const at = Date.now()
        if (result.kind === 'ok') {
          c.failures = 0
          c.backoffLevel = 0
          const late = at - now > STALE_REPLY_MS
          const lang = meetingLang(sent.filter((l) => l.speaker === 'them').map((l) => l.text))
          const insights =
            (late ? [] : result.output.insights)?.flatMap((insight) => {
              const cue = verifyInsight({
                insight,
                intensity,
                sent,
                sources: result.sources ?? [],
                nowMs: at,
                recentTokens: current.current.arbiter.recentTokens,
                known: `${goal}\n${notes ?? ''}`,
                lang
              })
              return cue ? [cue] : []
            }) ?? []
          publish(
            applyAnalysis(current.current, verifyAnalysis(result.output, sent), at, {
              intensity,
              quiet: quiet.current || current.current.status !== 'on',
              insights
            })
          )
          if (asked && !current.current.arbiter.visible) sayNothingNew(true)
          return
        }
        if (result.kind === 'unavailable') {
          c.failures = 0
          c.backoffLevel = 0
          c.pausedUntilMs = at + UNAVAILABLE_PAUSE_MS
        } else {
          c.failures += 1
          if (c.failures < FAILURES_BEFORE_PAUSE) return
          c.failures = 0
          const delayMs = Math.min(FAILED_BACKOFF_BASE_MS * 2 ** c.backoffLevel, FAILED_BACKOFF_MAX_MS)
          c.backoffLevel = Math.min(c.backoffLevel + 1, 2)
          c.pausedUntilMs = at + delayMs
        }
        publish(markModelUnavailable(current.current))
      }
      void window.toto.liveCoach
        .analyze({
          meetingStartedAt: meetingStart.current,
          lines: sent,
          open,
          intensity,
          ...(mode ? { mode } : {}),
          ...(goal ? { goal } : {}),
          ...(shownRef.current.length > 0 ? { shown: shownRef.current } : {}),
          ...(notes ? { brief: notes } : {})
        })
        .then(finish, () => finish({ kind: 'failed' }))
    },
    [publish, clearReflex, sayNothingNew]
  )

  const applyReady = useCallback(
    (yes: boolean): void => {
      const was = aiReadyRef.current
      aiReadyRef.current = yes
      setAiReady(yes)
      if (yes && was === false) {
        // An AI arrived mid-call: forget the failures and the pause its absence caused, so the checks start now.
        checks.current = freshChecks()
        if (current.current.modelAttempted) publish({ ...current.current, modelAttempted: false })
      }
    },
    [publish]
  )

  const askReady = useCallback((): void => {
    const api = window.toto?.liveCoach
    if (!api?.modelReady) return
    const mine = run.current
    void api.modelReady().then(
      (yes) => {
        if (run.current === mine) applyReady(yes === true)
      },
      () => {
        if (run.current === mine) applyReady(false)
      }
    )
  }, [applyReady])

  // The brief held for the call may belong to another meeting, and the calendar moves on (back to back meetings): ask
  // main again. A yes lets the brief in, and a no takes back one that was let in.
  const askBriefMeeting = useCallback((): void => {
    const key = heldKeyRef.current
    const api = window.toto?.liveCoach
    if (key === null || !api?.briefInProgress) return
    const mine = run.current
    void api.briefInProgress(key).then(
      (yes) => {
        if (run.current !== mine || heldKeyRef.current !== key) return
        if (yes) setBriefMeeting(key)
        else if (briefMeetingRef.current === key) setBriefMeeting(null)
      },
      () => {}
    )
  }, [])

  const step = useCallback((): void => {
    if (!coachMayRun(consentRef.current as ConsentState)) return
    const cur = input.current
    const now = Date.now()
    const intensity = cur.settings?.liveCoachIntensity ?? 'standard'
    let next = coachStep(current.current, {
      lines: cur.lines,
      nowMs: now,
      meetingStartMs: cur.meetingStartMs || startedAt.current,
      plannedEndMs: cur.plannedEndMs ?? calendarEndMs.current,
      intensity,
      mode: cur.settings?.mode,
      enabled: coachEnabled(cur.settings, cur.orgCoachingOff),
      sourceCues: [
        ...(sourceFeed.current?.cues(now) ?? []),
        ...(intelFeed.current?.cues(now, {
          modelAvailable: current.current.modelAvailable,
          silentForMs:
            now -
            (current.current.arbiter.lastShownAtMs === Number.NEGATIVE_INFINITY
              ? cur.meetingStartMs || startedAt.current
              : current.current.arbiter.lastShownAtMs)
        }) ?? [])
      ],
      quiet: quiet.current,
      userPaused: paused.current,
      // A microphone-only source has no far side to hear, whatever the capture reports.
      farSideHeard: cur.captureDegraded?.side !== 'them' && cur.settings?.audioSource !== 'mic',
      health: transcriptHealth({
        listening: cur.listening,
        capturing: cur.capturing,
        paused: cur.paused,
        error: cur.error,
        recognizerFailed: recognizerFailed({
          capturing: cur.capturing,
          live: cur.recognizerLive ?? true,
          listeningForMs: now - startedAt.current
        }),
        listeningForMs: now - startedAt.current
      })
    })
    // A context line the arbiter let go counts as offered: it is not made again, and its question moves on.
    next = markContextTaken(next, contextOffered.current)
    if (next.status === 'on') {
      if (cueTypeBlocked(next.arbiter, 'discovery', INTENSITY[intensity])) {
        // This level never shows the line, or two Skips muted it: no context line comes, so no question waits.
        next = markContextTaken(next, contextKeysOf(next.brief))
      } else {
        // The brief adds at most one line in five minutes, as a low-priority cue in the arbiter like any other.
        const context = contextOffer(next.brief, next, now, contextAt.current)
        if (context) {
          contextAt.current = now
          contextOffered.current.add(context.key)
          const offer = { type: 'offer', cues: [context], nowMs: now, quiet: quiet.current } as const
          next = { ...next, arbiter: arbiterStep(next.arbiter, offer, INTENSITY[intensity]) }
        } else if (now - Math.max(contextAt.current, startedAt.current) >= CONTEXT_EVERY_MS) {
          // Five minutes with no line left: a concern's question has nothing to wait for, so it goes.
          next = markContextTaken(next, contextKeysOf(next.brief))
        }
      }
    }
    if (next.status === 'on') {
      sourceFeed.current?.tick({
        meetingStartedAt: meetingStart.current,
        company: next.brief?.company ?? null,
        captures: next.captures,
        now
      })
      intelFeed.current?.tick({ meetingStartedAt: meetingStart.current, lines: cur.lines, now })
    }
    publish(next)
    check(now)
    // A cue the arbiter is holding because of Quiet mode is offered to Quiet mode once per quiet period.
    if (next.status !== 'paused-quiet') offered.current = false
    else if (next.arbiter.queue.length > 0 && !offered.current) {
      offered.current = true
      void window.toto.quietOutputOffer('coachCue').catch(() => {})
    }
  }, [publish, check])

  // A new meeting starts with no answer. The start time pinned here is the consent key and what each model check sends.
  useEffect(() => {
    meeting.current += 1
    setConsent('loading')
    if (!i.listening) return
    startedAt.current = Date.now()
    meetingStart.current = input.current.meetingStartMs || startedAt.current
  }, [i.listening])

  useEffect(() => {
    if (!i.listening || !enabled) return
    meetingStart.current = resyncedRecordingStart(meetingStart.current, i.meetingStartMs, consentRef.current)
    const mine = meeting.current
    let live = true
    const getConsent = window.toto?.liveCoach?.consentGet
    if (typeof getConsent !== 'function') {
      setConsent('unset')
      return
    }
    const fallbackTimer = setTimeout(() => {
      if (live && meeting.current === mine && consentRef.current === 'loading') setConsent('unset')
    }, CONSENT_LOAD_FALLBACK_MS)
    void getConsent(meetingKeyOf(meetingStart.current)).then(
      (answer) => {
        clearTimeout(fallbackTimer)
        if (live && meeting.current === mine) setConsent(answer)
      },
      () => {
        clearTimeout(fallbackTimer)
        if (live && meeting.current === mine) setConsent('unset')
      }
    )
    return () => {
      live = false
      clearTimeout(fallbackTimer)
    }
  }, [i.listening, enabled, i.meetingStartMs])

  useEffect(() => {
    // Also runs when stop starts, so the idle bar never shows the last meeting's coach state.
    const fresh = initialCoachState()
    current.current = fresh
    checks.current = freshChecks()
    setState(fresh)
    paused.current = false
    contextAt.current = Number.NEGATIVE_INFINITY
    contextOffered.current.clear()
    sourceFeed.current?.reset()
    intelFeed.current?.reset()
    aiReadyRef.current = null
    setAiReady(null)
    setUserPaused(false)
    calendarEndMs.current = null
    reflexScannedCountRef.current = 0
    shownRef.current = []
    clearReflex()
    sayNothingNew(false)
    if (!i.listening) goalRef.current = ''
    if (!i.listening || !accepted) return
    offered.current = false
    let live = true
    const readQuiet = bindCallClock({
      live: () => live,
      runId: run.current,
      currentRun: () => run.current,
      recordingStartMs: meetingStart.current,
      readPolicy: () => window.toto.getQuietPolicy(),
      readEnd: window.toto?.liveCoach?.briefInProgressDetail,
      setQuiet: (next) => {
        quiet.current = next
      },
      setEnd: (end) => {
        calendarEndMs.current = end
      }
    })
    let ticks = 0
    const timer = setInterval(() => {
      ticks += 1
      readQuiet()
      if (ticks % AI_RECHECK_TICKS === 0 && aiReadyRef.current !== true) askReady()
      if (ticks % BRIEF_RECHECK_TICKS === 0) askBriefMeeting()
      step()
    }, TICK_MS)
    return () => {
      live = false
      run.current += 1
      clearInterval(timer)
      clearReflex()
    }
  }, [i.listening, accepted, step, askReady, askBriefMeeting, clearReflex, sayNothingNew])

  // Whether any AI could run the model check is main's to say: once at the start, again when the settings change.
  useEffect(() => {
    if (i.listening && accepted) askReady()
  }, [i.listening, accepted, i.settings, askReady])

  // Read the brief while no call is live, when the next meeting is near (main says so) and at the start of a call.
  // Main builds none once a call is recorded, so a non-brief answer keeps the one already held. When a call ends,
  // the held brief goes with it: it was for that call's meeting.
  useEffect(() => {
    if (!enabled) {
      setHeldBrief(null)
      return
    }
    const api = window.toto?.liveCoach
    if (!api?.briefGet) return
    const inCall = i.listening
    if (!inCall) setHeldBrief(null)
    let live = true
    const load = (): void => {
      void api.briefGet().then(
        (answer) => {
          if (!live) return
          if (answer.kind === 'ready' && Date.now() - answer.brief.refreshedAtMs <= BRIEF_MAX_AGE_MS)
            setHeldBrief(answer.brief)
          else if (!inCall) setHeldBrief(null)
        },
        () => {
          if (live && !inCall) setHeldBrief(null)
        }
      )
    }
    load()
    const stop = api.onBriefDue?.(load)
    return () => {
      live = false
      stop?.()
    }
  }, [enabled, i.listening])

  // The held brief may be for another meeting: the one before it in back-to-back calls, or the next one when this call
  // is unplanned. Main answers from the calendar whether it is the meeting under way, and only a yes lets it in.
  const heldKey = heldBrief?.meetingKey ?? null
  heldKeyRef.current = heldKey
  briefMeetingRef.current = briefMeeting
  useEffect(() => {
    setBriefMeeting(null)
    const api = window.toto?.liveCoach
    if (!i.listening || !enabled || heldKey === null || !api?.briefInProgress) return
    let live = true
    void api.briefInProgress(heldKey).then(
      (yes) => {
        if (live && yes) setBriefMeeting(heldKey)
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [i.listening, enabled, heldKey])

  // The brief reaches the coach only inside a call with a recorded yes, for the meeting under way, and while recent.
  useEffect(() => {
    const usable =
      accepted &&
      i.listening &&
      heldBrief &&
      heldBrief.meetingKey === briefMeeting &&
      Date.now() - heldBrief.refreshedAtMs <= BRIEF_MAX_AGE_MS
        ? heldBrief
        : null
    if (current.current.brief !== usable) publish({ ...current.current, brief: usable })
  }, [accepted, i.listening, heldBrief, briefMeeting, publish])

  const feedback = useCallback(
    (verdict: 'done' | 'not-useful'): void => {
      const intensity = input.current.settings?.liveCoachIntensity ?? 'standard'
      publish(coachFeedback(current.current, verdict, Date.now(), intensity))
    },
    [publish]
  )
  const done = useCallback((): void => feedback('done'), [feedback])
  const confirmAction = useCallback((): void => {
    const cue = current.current.arbiter.visible
    const id = cue?.id
    requestCueAction({
      cue,
      asking: asking.current,
      clock: noticeClock.current,
      still: () => current.current.arbiter.visible?.id === id,
      setAsking: (yes) => {
        asking.current = yes
      },
      setNotice: setActionNotice,
      push: (payload) => window.toto.mcpPush(payload),
      onSent: () => feedback('done')
    })
  }, [feedback])
  const notUseful = useCallback((): void => feedback('not-useful'), [feedback])
  const togglePause = useCallback((): void => {
    paused.current = !paused.current
    setUserPaused(paused.current)
    step()
  }, [step])
  const setHold = useCallback(
    (held: boolean): void => {
      const intensity = input.current.settings?.liveCoachIntensity ?? 'standard'
      publish(coachHold(current.current, held, Date.now(), intensity))
    },
    [publish]
  )
  const setGoal = useCallback((goal: string): void => {
    goalRef.current = goal.replace(/\s+/g, ' ').trim().slice(0, 160)
  }, [])
  const nudgeNow = useCallback((): void => {
    check(Date.now(), true)
  }, [check])

  const answerConsent = useCallback((yes: boolean): void => {
    if (consentPending.current) return
    consentPending.current = true
    const mine = meeting.current
    void window.toto.liveCoach.consentSet(meetingKeyOf(meetingStart.current), yes ? 'accepted' : 'refused').then(
      (answer) => {
        consentPending.current = false
        if (meeting.current === mine) setConsent(answer)
      },
      () => {
        consentPending.current = false
      }
    )
  }, [])

  useEffect(() => {
    asking.current = false
    resetActionNotice(noticeClock.current, setActionNotice)
    const cue = state.arbiter.visible
    if (cue !== null) {
      clearReflex()
      sayNothingNew(false)
      shownRef.current = [...shownRef.current.filter((say) => say !== cue.say), cue.say.slice(0, 160)].slice(-3)
    }
    return () => resetActionNotice(noticeClock.current, setActionNotice)
  }, [state.arbiter.visible?.id, clearReflex, sayNothingNew])

  useEffect(() => {
    if (!i.listening || !accepted || !enabled || state.status !== 'on' || userPaused || aiReady !== true) {
      clearReflex()
      return
    }
    const finalCount = speechLines(i.lines).length
    if (finalCount < reflexScannedCountRef.current) reflexScannedCountRef.current = 0
    if (finalCount <= reflexScannedCountRef.current) return
    const now = Date.now()
    const detected = detectLiveReflex(i.lines, checks.current.sentCount, now)
    reflexScannedCountRef.current = finalCount
    if (detected) {
      const lang = meetingLang(speechLines(i.lines).map((l) => l.text))
      showReflex({ ...detected, label: coachText(lang).reflex[detected.kind] })
    }
    if (hasUrgentSignal(i.lines, checks.current.sentCount)) {
      check(now)
    }
  }, [i.lines, i.listening, accepted, enabled, state.status, userPaused, aiReady, check, showReflex, clearReflex])

  const consentNeeded = i.listening && enabled && consent === 'unset'
  const consentRefused = i.listening && enabled && consent === 'refused'
  // Without a recorded yes the coach is off to every reader, whatever the engine last held.
  const exposed = accepted ? state : NOT_ASKED
  const exposedReflex = accepted && state.status === 'on' && !userPaused && aiReady === true ? reflex : null
  return useMemo(
    () => ({
      state: exposed,
      done,
      notUseful,
      togglePause,
      userPaused,
      consentNeeded,
      consentRefused,
      answerConsent,
      harness: harnessOn,
      enabled,
      aiReady,
      confirmAction,
      actionNotice,
      setHold,
      nudgeNow,
      nothingNew,
      setGoal,
      reflex: exposedReflex
    }),
    [
      exposed,
      done,
      notUseful,
      togglePause,
      userPaused,
      consentNeeded,
      consentRefused,
      answerConsent,
      harnessOn,
      enabled,
      aiReady,
      confirmAction,
      actionNotice,
      setHold,
      nudgeNow,
      nothingNew,
      setGoal,
      exposedReflex
    ]
  )
}
