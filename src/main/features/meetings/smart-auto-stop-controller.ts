/**
 * Stateful runtime controller for Smart Auto-Stop during active meeting recordings.
 *
 * Bridges real OS/app signals (speech activity from cloud + local ASR, open call
 * window enumeration across macOS & Windows, and linked calendar event end times)
 * into the pure 5-reason FSM in `meeting-auto-stop.ts`, and triggers a clean
 * one-shot stop + quiet notification when any enabled stop condition fires.
 */
import type { CalendarEvent } from '@shared/ipc'
import type { AutoStopReason, MeetingDetectionConfig } from '@shared/meeting-workflows'
import { createMeetingAutoStopEvaluator, type AutoStopEvaluation } from './meeting-auto-stop'

const speechActivityListeners = new Set<(atMs: number) => void>()

/** Subscribe to live committed speech activity (cloud STT + local ASR finals). */
export function subscribeMeetingSpeechActivity(listener: (atMs: number) => void): () => void {
  speechActivityListeners.add(listener)
  return () => {
    speechActivityListeners.delete(listener)
  }
}

/** Notify Smart Auto-Stop monitors that real speech text was just committed. */
export function recordMeetingSpeechActivity(atMs: number = Date.now()): void {
  if (!Number.isFinite(atMs)) return
  for (const listener of speechActivityListeners) {
    try {
      listener(atMs)
    } catch {
      // Speech telemetry must never break the transcript ledger.
    }
  }
}

const TEAMS_IDLE_TABS = new Set([
  'microsoft teams',
  'chat',
  'calendar',
  'activity',
  'teams',
  'calls',
  'files',
  'apps',
  'planner',
  'meet',
  'approvals',
  'shifts',
  'people',
  'workflows',
  'copilot',
  'notifications',
  'settings',
  'conversation',
  'calendrier',
  'activité',
  'activite',
  'équipes',
  'equipes',
  'appels',
  'fichiers',
  'réunions',
  'reunions',
  'paramètres',
  'parametres'
])

const MEET_CODE_RE = /[a-z]{3}-[a-z]{4}-[a-z]{3}/i

function normalizeTitle(raw: string): string {
  return raw.trim().toLowerCase()
}

function isTeamsWindowTitle(lower: string): boolean {
  return lower.includes('microsoft teams') || lower.endsWith('| teams')
}

function isStrongTeamsCallTitle(lower: string, linkedTitleLower: string): boolean {
  if (!isTeamsWindowTitle(lower)) return false
  if (
    lower.includes('call with') ||
    lower.includes('call in progress') ||
    lower.includes('calling') ||
    lower.includes('meeting compact view') ||
    lower.includes('in a call') ||
    lower.includes('en appel') ||
    lower.startsWith('meeting |') ||
    lower.startsWith('réunion |') ||
    lower.startsWith('reunion |') ||
    lower.startsWith('appel |')
  ) {
    return true
  }
  if (linkedTitleLower.length >= 4 && lower.includes(linkedTitleLower)) return true
  return false
}

/**
 * Determine whether an open OS window title list contains an active call window
 * (Teams meeting/call window, Zoom Meeting/Webinar, Google Meet, Webex, Slack Huddle).
 * Deliberately excludes idle Teams/Zoom home & chat windows to avoid false triggers.
 */
export function hasActiveCallWindow(titles: readonly string[], linkedCalendarTitle?: string | null): boolean {
  return activeCallWindow(titles, linkedCalendarTitle) !== null
}

/** The title that makes this a call, or null. */
export function activeCallWindow(titles: readonly string[], linkedCalendarTitle?: string | null): string | null {
  const linkedLower = normalizeTitle(linkedCalendarTitle ?? '')
  let teamsWindowCount = 0
  let nonIdleTeamsWindow: string | null = null

  for (const raw of titles) {
    const lower = normalizeTitle(raw)
    if (!lower) continue

    if (lower.includes('zoom meeting') || lower.includes('zoom webinar') || lower.includes('meeting id')) {
      return raw
    }
    if (lower.includes('meet - ') || (lower.includes('google meet') && MEET_CODE_RE.test(lower))) {
      return raw
    }
    if (
      lower.includes('webex') &&
      (lower.includes('meeting') || lower.includes('call') || lower.includes('réunion') || lower.includes('appel'))
    ) {
      return raw
    }
    if (lower.includes('slack') && lower.includes('huddle')) {
      return raw
    }
    if (isStrongTeamsCallTitle(lower, linkedLower)) {
      return raw
    }
    if (isTeamsWindowTitle(lower)) {
      teamsWindowCount += 1
      const firstSegment = lower.split('|')[0]?.trim() ?? ''
      if (firstSegment && !TEAMS_IDLE_TABS.has(firstSegment)) {
        nonIdleTeamsWindow ??= raw
      }
    }
  }

  // New Teams opens a dedicated top-level meeting window alongside the main app window.
  return teamsWindowCount >= 2 ? nonIdleTeamsWindow : null
}

export interface LinkedCalendarWindow {
  title: string
  endsAt: number
}

const CALENDAR_START_LEAD_MS = 15 * 60_000

/**
 * Find the scheduled meeting on, or about to start, at `sessionStartedAt`. A meeting already over or a block with
 * nobody else and no call link says nothing about this recording: its end must not stop an unplanned call.
 */
export function resolveLinkedCalendarWindow(
  events: readonly CalendarEvent[],
  sessionStartedAt: number,
  parseTimeMs: (raw: string) => number
): LinkedCalendarWindow | null {
  let best: { title: string; endsAt: number; distance: number } | null = null
  for (const ev of events) {
    if (ev.allDay || !ev.start || !ev.end) continue
    if (ev.attendees === 0 && !ev.online) continue
    const startMs = parseTimeMs(ev.start)
    const endMs = parseTimeMs(ev.end)
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue
    if (sessionStartedAt < startMs - CALENDAR_START_LEAD_MS || sessionStartedAt >= endMs) {
      continue
    }
    const distance = Math.abs(sessionStartedAt - startMs)
    if (!best || distance < best.distance) {
      best = { title: ev.subject || '', endsAt: endMs, distance }
    }
  }
  return best ? { title: best.title, endsAt: best.endsAt } : null
}

/** Human-readable stop notification text for each Smart Auto-Stop reason. */
export function formatAutoStopNotification(
  reason: AutoStopReason,
  config: Pick<MeetingDetectionConfig, 'silenceStopMinutes'>
): { title: string; body: string } {
  const title = 'Métis stopped recording'
  switch (reason) {
    case 'continuous_silence_failsafe':
      return { title, body: `No speech detected for ${config.silenceStopMinutes} min.` }
    case 'call_window_closed':
      return { title, body: 'Call window closed.' }
    case 'calendar_ended_quiet':
      return { title, body: 'Scheduled meeting ended and went quiet.' }
    case 'tracked_audio_ended':
      return { title, body: 'Call audio ended.' }
    case 'weak_inactivity':
      return { title, body: 'Call stayed inactive.' }
  }
}

export interface SmartAutoStopControllerDeps {
  getConfig: () => MeetingDetectionConfig
  isListening: () => boolean
  /** A paused meeting keeps its reservation; nothing said then is not silence. */
  isPaused?: () => boolean
  /**
   * Enumerate currently open top-level window titles, or return `null` when window
   * enumeration is unavailable (e.g. macOS without Screen Recording permission).
   */
  probeOpenWindowTitles: () => Promise<readonly string[] | null> | readonly string[] | null
  /** Optional frontmost foreground window title as an extra positive call signal. */
  getForegroundTitle?: () => string | null
  /** Optional linked calendar meeting lookup for the current recording session. */
  getLinkedCalendar?: (sessionStartedAt: number) => LinkedCalendarWindow | null
  /** Stop the active recording cleanly (one-shot per recording session). */
  stopListening: (reason: AutoStopReason) => void | Promise<void>
  /** Optional quiet notification displayed right after Smart Auto-Stop fires. */
  notify?: (title: string, body: string) => void
  logWarn?: (msg: string, detail?: unknown) => void
  now?: () => number
}

export interface SmartAutoStopController {
  /** Reset and arm/disarm session tracking whenever listening starts or stops. */
  noteListeningChange(listening: boolean, atMs?: number): void
  /** Update last speech timestamp on committed transcript activity. */
  noteSpeechActivity(atMs?: number): void
  /** Run one evaluation step (called by the 10s scheduler while listening). */
  poll(): Promise<AutoStopEvaluation | null>
  /** Expose current session diagnostics for tests/telemetry. */
  getSessionState(): {
    listening: boolean
    sessionStartedAt: number | null
    lastSpeechAt: number | null
    hadCallWindow: boolean
    callWindowOpen: boolean
    stopTriggered: boolean
  }
}

export function createSmartAutoStopController(deps: SmartAutoStopControllerDeps): SmartAutoStopController {
  const nowFn = deps.now ?? Date.now
  const evaluator = createMeetingAutoStopEvaluator()

  let listening = false
  let sessionStartedAt: number | null = null
  let lastSpeechAt: number | null = null
  let hadCallWindow = false
  let callWindowOpen = false
  let stopTriggered = false
  let linkedCalendar: LinkedCalendarWindow | null = null

  const startSession = (atMs: number): void => {
    listening = true
    sessionStartedAt = atMs
    lastSpeechAt = atMs
    hadCallWindow = false
    callWindowOpen = false
    stopTriggered = false
    linkedCalendar = deps.getLinkedCalendar?.(atMs) ?? null
    evaluator.reset()
  }

  const endSession = (): void => {
    listening = false
    sessionStartedAt = null
    lastSpeechAt = null
    hadCallWindow = false
    callWindowOpen = false
    stopTriggered = false
    linkedCalendar = null
    evaluator.reset()
  }

  return {
    noteListeningChange(isNowListening: boolean, atMs: number = nowFn()): void {
      if (isNowListening) {
        if (!listening) startSession(atMs)
      } else {
        endSession()
      }
    },

    noteSpeechActivity(atMs: number = nowFn()): void {
      if (!Number.isFinite(atMs)) return
      if (!listening && deps.isListening()) {
        startSession(atMs)
      }
      if (!listening) return
      lastSpeechAt = lastSpeechAt === null ? atMs : Math.max(lastSpeechAt, atMs)
    },

    async poll(): Promise<AutoStopEvaluation | null> {
      const currentlyListening = deps.isListening()
      if (!currentlyListening) {
        if (listening) endSession()
        return null
      }
      const now = nowFn()
      if (!listening || sessionStartedAt === null) {
        startSession(now)
      }
      if (deps.isPaused?.()) lastSpeechAt = now
      const config = deps.getConfig()
      if (!config.smartAutoStop || stopTriggered) {
        return null
      }

      if (!linkedCalendar && sessionStartedAt !== null) {
        linkedCalendar = deps.getLinkedCalendar?.(sessionStartedAt) ?? null
      }

      const fgTitle = deps.getForegroundTitle?.() ?? null
      const fgHasCall = fgTitle ? hasActiveCallWindow([fgTitle], linkedCalendar?.title) : false

      let probedTitles: readonly string[] | null = null
      try {
        probedTitles = await deps.probeOpenWindowTitles()
      } catch (err) {
        deps.logWarn?.('[smart-auto-stop] window probe failed', err instanceof Error ? err.message : String(err))
        probedTitles = null
      }

      if (fgHasCall) {
        hadCallWindow = true
        callWindowOpen = true
      } else if (probedTitles !== null) {
        const openNow = hasActiveCallWindow(probedTitles, linkedCalendar?.title)
        if (openNow) hadCallWindow = true
        callWindowOpen = openNow
      }
      // If probedTitles is null (unavailable/denied) and foreground didn't match, keep
      // `callWindowOpen` unchanged so a transient probe gap never causes a false stop.

      const evaluation = evaluator.step(
        {
          now,
          hadCallWindow,
          callWindowOpen,
          hadTrackedAudio: false,
          trackedAudioActive: false,
          lastSpeechAt: lastSpeechAt ?? sessionStartedAt ?? now,
          calendarEndsAt: linkedCalendar?.endsAt ?? null
        },
        config
      )

      if (evaluation.shouldStop && evaluation.reason && !stopTriggered && deps.isListening()) {
        stopTriggered = true
        try {
          await deps.stopListening(evaluation.reason)
          const msg = formatAutoStopNotification(evaluation.reason, config)
          deps.notify?.(msg.title, msg.body)
        } catch (err) {
          deps.logWarn?.('[smart-auto-stop] stop failed', err instanceof Error ? err.message : String(err))
        }
      }

      return evaluation
    },

    getSessionState() {
      return {
        listening,
        sessionStartedAt,
        lastSpeechAt,
        hadCallWindow,
        callWindowOpen,
        stopTriggered
      }
    }
  }
}
