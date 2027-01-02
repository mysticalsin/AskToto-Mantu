/**
 * Pure multi-signal meeting detector fusing active app, window title, browser URL,
 * mic/camera hardware state, and calendar hints.
 *
 * Enterprise safety rule: NEVER auto-starts recording silently. Only emits a
 * non-intrusive consent prompt ("Call detected - Start Listen?") with per-call
 * dismissal and cooldown tracking so it never nags.
 */
import type { DetectedCallPlatform, DetectedMeetingPrompt, MeetingDetectionConfig } from '@shared/meeting-workflows'

export interface ActiveCalendarHint {
  id: string
  title: string
  startsAt?: number
  endsAt?: number
  hasCallLink?: boolean
}

export interface MeetingSignalSnapshot {
  appName?: string | null
  windowTitle?: string | null
  browserUrl?: string | null
  micActive: boolean
  cameraActive?: boolean
  alreadyListening: boolean
  /** The window-title rule shared with auto-stop already found this to be a call window. */
  callWindow?: boolean
  calendarHint?: ActiveCalendarHint | null
  now?: number
}

export interface PlatformDetectionMatch {
  platform: DetectedCallPlatform
  callKey: string
  title: string
  strongCallIndicator: boolean
  signals: string[]
}

export const CALL_DETECTED_PROMPT_TEXT = 'Call detected - Start Listen?'

const DEFAULT_PROMPT_COOLDOWN_MS = 30 * 60_000
const DEFAULT_GLOBAL_COOLDOWN_MS = 2 * 60_000

function normalizeText(value?: string | null): string {
  return (value ?? '').trim()
}

function slugPart(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

function detectPlatformFromUrl(url: string): {
  platform: DetectedCallPlatform
  meetingId: string
  strong: boolean
} | null {
  const lower = url.toLowerCase()
  const meetMatch = lower.match(/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/)
  if (meetMatch) {
    return { platform: 'google-meet', meetingId: meetMatch[1], strong: true }
  }
  const zoomMatch = lower.match(/zoom\.us\/(?:j|wc|s)\/([a-z0-9_-]+)/)
  if (zoomMatch) {
    return { platform: 'zoom', meetingId: zoomMatch[1], strong: true }
  }
  const teamsMatch = lower.match(/teams\.(?:microsoft\.com|live\.com)\/.*(?:meetup-join|l\/meetup|calling|meeting)/)
  if (teamsMatch) {
    return { platform: 'teams', meetingId: slugPart(url.slice(-48)) || 'teams-web', strong: true }
  }
  const webexMatch = lower.match(/webex\.com\/(?:meet|wbxmjs|join|m)\/([a-z0-9._-]+)/)
  if (webexMatch) {
    return { platform: 'webex', meetingId: webexMatch[1], strong: true }
  }
  const slackHuddle = lower.match(/app\.slack\.com\/huddle\/([a-z0-9_-]+)/)
  if (slackHuddle) {
    return { platform: 'slack-huddle', meetingId: slackHuddle[1], strong: true }
  }
  return null
}

function detectPlatformFromAppAndTitle(
  appName: string,
  windowTitle: string
): { platform: DetectedCallPlatform; strong: boolean; label: string } | null {
  const app = appName.toLowerCase()
  const title = windowTitle.toLowerCase()

  if (app.includes('zoom') || title.includes('zoom meeting') || title.includes('zoom workplace')) {
    const strong = title.includes('zoom meeting') || title.includes('zoom webinar') || title.includes('meeting id')
    return { platform: 'zoom', strong, label: windowTitle || 'Zoom Meeting' }
  }

  if (app.includes('teams') || title.includes('microsoft teams')) {
    const strong =
      title.includes('meeting') ||
      title.includes('call with') ||
      title.includes('call in progress') ||
      title.includes('calling')
    return { platform: 'teams', strong, label: windowTitle || 'Microsoft Teams Call' }
  }

  if (title.includes('meet - ') || title.includes('google meet')) {
    const hasCode = /[a-z]{3}-[a-z]{4}-[a-z]{3}/i.test(windowTitle)
    return { platform: 'google-meet', strong: hasCode, label: windowTitle || 'Google Meet' }
  }

  if (app.includes('webex') || title.includes('webex')) {
    const strong = title.includes('meeting') || title.includes('call')
    return { platform: 'webex', strong, label: windowTitle || 'Webex Meeting' }
  }

  if ((app.includes('slack') || title.includes('slack')) && title.includes('huddle')) {
    return { platform: 'slack-huddle', strong: true, label: windowTitle || 'Slack Huddle' }
  }

  return null
}

/**
 * Pure signal-fusion evaluator: determines whether current OS signals represent
 * an active call worth prompting the user about.
 */
export function evaluateMeetingSignals(snapshot: MeetingSignalSnapshot): PlatformDetectionMatch | null {
  const appName = normalizeText(snapshot.appName)
  const windowTitle = normalizeText(snapshot.windowTitle)
  const browserUrl = normalizeText(snapshot.browserUrl)

  const urlHit = browserUrl ? detectPlatformFromUrl(browserUrl) : null
  const appHit = detectPlatformFromAppAndTitle(appName, windowTitle)

  const platform = urlHit?.platform ?? appHit?.platform ?? null
  if (!platform) return null

  const signals: string[] = [`platform:${platform}`]
  if (urlHit) signals.push('url:call')
  if (appHit?.strong) signals.push('window:active-call')
  if (snapshot.micActive) signals.push('media:mic')
  if (snapshot.cameraActive) signals.push('media:camera')
  if (snapshot.calendarHint) signals.push('calendar:active')

  const strongCallIndicator = Boolean(urlHit?.strong || appHit?.strong || snapshot.callWindow)
  const mediaActive = Boolean(snapshot.micActive || snapshot.cameraActive)
  const calendarSupporting = Boolean(snapshot.calendarHint)

  // Avoid false positives (e.g., idle Teams chat or Zoom home screen with no active media or call window)
  if (!strongCallIndicator && !mediaActive) return null
  if (!strongCallIndicator && mediaActive && !calendarSupporting && platform === 'teams') {
    // Teams desktop with mic active could still be an unlabelled ad-hoc call, so allow with medium confidence
  }

  const title = snapshot.calendarHint?.title?.trim() || appHit?.label || `${platform} call`
  const keyBase = snapshot.calendarHint?.id || urlHit?.meetingId || slugPart(windowTitle) || slugPart(appName) || 'call'

  return {
    platform,
    callKey: `${platform}:${keyBase}`,
    title,
    strongCallIndicator,
    signals
  }
}

export interface MeetingDetectorOptions {
  promptCooldownMs?: number
  globalCooldownMs?: number
}

export type CallDetectionEntry =
  | { kind: 'prompted'; promptedAt: number; expiresAt: number }
  | { kind: 'dismissed'; dismissedAt: number; expiresAt: number }
  | { kind: 'accepted'; acceptedAt: number }

const MAX_TRACKED_CALLS = 500

export interface MeetingDetector {
  evaluate(snapshot: MeetingSignalSnapshot, config: MeetingDetectionConfig): DetectedMeetingPrompt | null
  dismiss(callKey: string, now?: number): void
  markAccepted(callKey: string, now?: number): void
  clearCall(callKey: string): void
  isDismissed(callKey: string, now?: number): boolean
}

/**
 * Stateful detector wrapper that tracks per-call prompt/dismissal/acceptance states
 * and cooldowns so a single call never triggers repeated prompts.
 */
export function createMeetingDetector(options: MeetingDetectorOptions = {}): MeetingDetector {
  const promptCooldownMs = options.promptCooldownMs ?? DEFAULT_PROMPT_COOLDOWN_MS
  const globalCooldownMs = options.globalCooldownMs ?? DEFAULT_GLOBAL_COOLDOWN_MS
  const entries = new Map<string, CallDetectionEntry>()
  let lastPromptAt = 0

  const pruneEntries = (now: number): void => {
    for (const [key, entry] of entries) {
      if (entry.kind !== 'accepted' && now >= entry.expiresAt) {
        entries.delete(key)
      }
    }
    while (entries.size > MAX_TRACKED_CALLS) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
  }

  const setEntry = (callKey: string, entry: CallDetectionEntry, now: number): void => {
    // Refresh insertion order so active keys are retained on LRU eviction
    entries.delete(callKey)
    entries.set(callKey, entry)
    if (entries.size > MAX_TRACKED_CALLS) pruneEntries(now)
  }

  const isSuppressed = (callKey: string, now: number): boolean => {
    const entry = entries.get(callKey)
    if (!entry) return false
    if (entry.kind === 'accepted') return true
    if (now >= entry.expiresAt) {
      entries.delete(callKey)
      return false
    }
    return true
  }

  return {
    evaluate(snapshot, config): DetectedMeetingPrompt | null {
      if (!config.autoDetectCalls || snapshot.alreadyListening) return null

      const now = snapshot.now ?? Date.now()
      if (lastPromptAt > 0 && now < lastPromptAt) {
        lastPromptAt = 0
      }
      pruneEntries(now)

      const match = evaluateMeetingSignals(snapshot)
      if (!match) return null

      if (isSuppressed(match.callKey, now)) return null
      if (lastPromptAt > 0 && now - lastPromptAt < globalCooldownMs) return null

      const mediaActive = Boolean(snapshot.micActive || snapshot.cameraActive)
      const confidence: 'high' | 'medium' =
        match.strongCallIndicator && (mediaActive || Boolean(snapshot.calendarHint)) ? 'high' : 'medium'

      // Immediately track this callKey as prompted for the cooldown window so polling cannot nag
      setEntry(match.callKey, { kind: 'prompted', promptedAt: now, expiresAt: now + promptCooldownMs }, now)
      lastPromptAt = now

      return {
        callKey: match.callKey,
        platform: match.platform,
        title: match.title,
        message: CALL_DETECTED_PROMPT_TEXT,
        detectedAt: now,
        confidence,
        signals: match.signals,
        calendarEventId: snapshot.calendarHint?.id
      }
    },

    dismiss(callKey, now = Date.now()): void {
      setEntry(callKey, { kind: 'dismissed', dismissedAt: now, expiresAt: now + promptCooldownMs }, now)
    },

    markAccepted(callKey, now = Date.now()): void {
      setEntry(callKey, { kind: 'accepted', acceptedAt: now }, now)
    },

    clearCall(callKey): void {
      entries.delete(callKey)
    },

    isDismissed(callKey, now = Date.now()): boolean {
      const entry = entries.get(callKey)
      if (!entry || entry.kind !== 'dismissed') return false
      if (now >= entry.expiresAt) {
        entries.delete(callKey)
        return false
      }
      return true
    }
  }
}
