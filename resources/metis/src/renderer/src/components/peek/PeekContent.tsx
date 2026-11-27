import { useEffect, useState } from 'react'
import type { CalendarTodayResult } from '../../../../shared/ipc'
import type { QuietPolicy } from '../../../../shared/quiet-mode-settings'
import type { VoiceStateSnapshot } from '../../../../shared/voice/voice-turn'
import type {
  ConversationStatusInput,
  DictationStatusInput,
  SpokenReplyStatusInput
} from '../voice/activity-pill-model'
import { pickBridge, totoMembers, watchStateBridge, type StateBridge, type Unsub } from '../voice/use-bridge-state'
import { peekClockReading, peekClockRuns, pendingBadge, peekView, type PeekView } from './peek-model'

/**
 * The Island peek's glyph row (G52) and the read-only sources behind it. Every source is an existing `window.toto`
 * read: the G30 activity bridges, voice-action state, the quiet policy and today's calendar. Nothing here acts; the
 * peek's one button still only reveals the overlay.
 */

export const PEEK_QUIET_REFRESH_MS = 15_000
export const PEEK_CALENDAR_REFRESH_MS = 5 * 60_000
const PEEK_NOW_TICK_MS = 30_000

export interface PeekBridges {
  dictation?: StateBridge<DictationStatusInput>
  conversation?: StateBridge<ConversationStatusInput>
  spokenReply?: StateBridge<SpokenReplyStatusInput>
  voice?: StateBridge<VoiceStateSnapshot>
  quiet?: {
    getQuietPolicy(): Promise<QuietPolicy>
    onSettingsChanged(cb: () => void): Unsub
    onQuietOutputReleased(cb: (batch: unknown) => void): Unsub
    /** Meeting phase. The call flag is the second writer of the policy; settings and the 15s read cover the rest. */
    onMeetingPhaseChanged?(cb: () => void): Unsub
  }
  calendarToday?: (tz: string) => Promise<CalendarTodayResult>
}

export interface PeekSources {
  dictation?: DictationStatusInput | null
  conversation?: ConversationStatusInput | null
  spokenReply?: SpokenReplyStatusInput | null
  voice?: VoiceStateSnapshot | null
  quietPolicy?: QuietPolicy | null
  calendar?: CalendarTodayResult | null
}

export function livePeekBridges(): PeekBridges {
  const toto = totoMembers()
  const fn = (name: string): boolean => typeof toto[name] === 'function'
  return {
    dictation: pickBridge(toto.dictationStatus),
    conversation: pickBridge(toto.conversation),
    spokenReply: pickBridge(toto.spokenReplies),
    voice: pickBridge(toto.voiceActions),
    quiet:
      fn('getQuietPolicy') && fn('onSettingsChanged') && fn('onQuietOutputReleased')
        ? (toto as unknown as PeekBridges['quiet'])
        : undefined,
    calendarToday: fn('calendarToday') ? (toto.calendarToday as PeekBridges['calendarToday']) : undefined
  }
}

/** Subscribes to every peek source and reports each change as a patch. The returned stop clears all of it. */
export function watchPeekSources(bridges: PeekBridges, emit: (patch: PeekSources) => void): Unsub {
  let live = true
  const stops: Unsub[] = []
  const states = ['dictation', 'conversation', 'spokenReply', 'voice'] as const
  for (const name of states) {
    const bridge = bridges[name] as StateBridge<unknown> | undefined
    if (bridge) stops.push(watchStateBridge(bridge, (state) => emit({ [name]: state } as PeekSources)))
  }
  const quiet = bridges.quiet
  if (quiet) {
    const refresh = (): void => {
      void quiet
        .getQuietPolicy()
        .then((quietPolicy) => live && emit({ quietPolicy }))
        .catch(() => live && emit({ quietPolicy: null }))
    }
    refresh()
    const timer = setInterval(refresh, PEEK_QUIET_REFRESH_MS)
    stops.push(() => clearInterval(timer))
    stops.push(quiet.onSettingsChanged(refresh))
    stops.push(quiet.onQuietOutputReleased(refresh))
    if (quiet.onMeetingPhaseChanged) stops.push(quiet.onMeetingPhaseChanged(refresh))
  }
  const calendarToday = bridges.calendarToday
  if (calendarToday) {
    const load = (): void => {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      void calendarToday(tz)
        .then((calendar) => live && emit({ calendar }))
        .catch(() => live && emit({ calendar: null }))
    }
    load()
    const timer = setInterval(load, PEEK_CALENDAR_REFRESH_MS)
    stops.push(() => clearInterval(timer))
  }
  return () => {
    live = false
    for (const stop of stops) stop()
  }
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

/** The peek's view while the Island rest is mounted. Listening and degraded come from App's own listen state. */
export function usePeekView(
  listening: boolean,
  degraded: boolean,
  provided?: PeekBridges
): { view: PeekView; reducedMotion: boolean } {
  const [bridges] = useState<PeekBridges>(() => provided ?? livePeekBridges())
  const [sources, setSources] = useState<PeekSources>({})
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    return watchPeekSources(bridges, (patch) => {
      const wall = Date.now()
      setNow((reading) => peekClockReading(patch, reading, wall))
      setSources((prev) => ({ ...prev, ...patch }))
    })
  }, [bridges])
  // The label only needs a clock while a meeting is upcoming or running; otherwise there is no ticker at all. The
  // reading is fresh whenever this gate can open, because every calendar patch refreshes it above.
  const ticking = peekClockRuns(sources.calendar ?? null, now)
  useEffect(() => {
    if (!ticking) return
    const t = window.setInterval(() => setNow(Date.now()), PEEK_NOW_TICK_MS)
    return () => window.clearInterval(t)
  }, [ticking])
  const view = peekView({
    activity: {
      dictation: sources.dictation ?? null,
      conversation: sources.conversation ?? null,
      spokenReply: sources.spokenReply ?? null,
      now
    },
    listening,
    degraded,
    voice: sources.voice ?? null,
    quietPolicy: sources.quietPolicy ?? null,
    calendar: sources.calendar ?? null,
    now
  })
  return { view, reducedMotion: prefersReducedMotion() }
}

function PrimaryGlyph({ view, reducedMotion }: { view: PeekView; reducedMotion: boolean }): JSX.Element | null {
  const p = view.primary
  const pulse = reducedMotion ? '' : ' overlay-peek__glyph--pulse'
  if (p.kind === 'activity') {
    const live = p.glyph === 'listening' || p.glyph === 'speaking'
    return <span className={`overlay-peek__glyph overlay-peek__glyph--${p.glyph}${live ? pulse : ''}`} />
  }
  if (p.kind === 'listening') {
    return (
      <span
        className={`overlay-peek__glyph overlay-peek__glyph--listening${p.degraded ? ' overlay-peek__glyph--degraded' : pulse}`}
      />
    )
  }
  if (p.kind === 'confirm') return <span className="overlay-peek__glyph overlay-peek__glyph--confirm" />
  if (p.kind === 'next') return <span className="overlay-peek__glyph overlay-peek__glyph--next" />
  return null
}

/** At most three glyphs and one short label; everything here is aria-hidden (the button carries the sentence). */
export function PeekContent({ view, reducedMotion }: { view: PeekView; reducedMotion: boolean }): JSX.Element {
  return (
    <span
      className="overlay-peek__row"
      data-peek-primary={view.primary.kind}
      data-peek-key={view.key}
      aria-hidden="true"
      key={reducedMotion ? undefined : view.key}
    >
      <PrimaryGlyph view={view} reducedMotion={reducedMotion} />
      {view.quiet ? <span className="overlay-peek__glyph overlay-peek__glyph--quiet" /> : null}
      {view.pendingConfirms > 0 && view.primary.kind !== 'confirm' ? (
        <span className="overlay-peek__badge">{pendingBadge(view.pendingConfirms)}</span>
      ) : null}
      {view.label ? <span className="overlay-peek__label">{view.label}</span> : null}
    </span>
  )
}
