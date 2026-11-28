import { SCREEN_READER_ABSENT } from '@shared/ocr-availability'

export type AskReadiness = 'ready' | 'dust' | 'connect' | 'unknown'

/** Whether this computer can read the screen on device. Unknown keeps the ordinary invitation. */
export type ScreenReader = 'on' | 'off' | 'unknown'

/**
 * `ocrAvailable` from main wins. Before that snapshot arrives, Linux has no reader; macOS and Windows
 * might, so they stay unknown rather than claiming the reader is missing.
 */
export function screenReaderFromAvailability(
  ocrAvailable: boolean | null | undefined,
  platform: 'mac' | 'windows' | 'linux'
): ScreenReader {
  if (ocrAvailable === true) return 'on'
  if (ocrAvailable === false) return 'off'
  return platform === 'linux' ? 'off' : 'unknown'
}

/** What the Ask box should say before an answer can be sent. Unknown keeps the ordinary invitation. */
export function askReadinessFromSettings(
  settings: { provider?: string; providerReady?: boolean; localFallbackReady?: boolean } | null | undefined
): AskReadiness {
  if (!settings) return 'unknown'
  if (settings.providerReady || settings.localFallbackReady) return 'ready'
  if (settings.provider === 'dust') return 'dust'
  return 'connect'
}

/** Hide-from-capture does not turn the reader on. A missing reader is named on the screen-ask row, not here. */
export function hideFromCaptureHint(screenReader: ScreenReader = 'unknown'): string {
  const hidden = 'Hides the Métis window from screen capture and sharing so people you share with never see it.'
  if (screenReader === 'off') return hidden
  return `${hidden} Screen questions still work.`
}

/** The screen-ask switch. A missing reader is named. The switch does not claim a capture can read the screen. */
export function screenAskHint(screenReader: ScreenReader = 'unknown'): string {
  if (screenReader === 'off') return SCREEN_READER_ABSENT
  return 'Capture and its shortcut can look at your screen. Typed questions never capture your screen.'
}

/** Private View. With no screen reader, the switch does not change what a question can see. */
export function privateViewDesc(screenReader: ScreenReader = 'unknown'): string {
  if (screenReader === 'off') {
    return 'The screen reader is not on this computer, so this does not change what a question can see.'
  }
  return "Métis won't look at your screen while this is on. Screen questions answer from context only."
}

/** The capture control keeps its name. A missing reader is the hover hint, not the button name. */
export function captureControlHint(input: {
  accelLabel: string
  readiness?: AskReadiness
  privateView?: boolean
  screenReader?: ScreenReader
}): string {
  const keys = input.accelLabel ? ` (${input.accelLabel})` : ''
  if (input.privateView) return `Private View is on, so the screen stays hidden${keys}`
  return input.accelLabel ? `Capture screen (${input.accelLabel})` : 'Capture screen'
}

/** Hover text when this computer cannot read the screen. Absent when capture can be named on its own. */
export function captureReaderHint(screenReader: ScreenReader = 'unknown'): string | undefined {
  return screenReader === 'off' ? SCREEN_READER_ABSENT : undefined
}

/** A short dock status for the same cases. Absent when capture can run. */
export function captureWaitingStatus(
  _readiness: AskReadiness = 'ready',
  privateView = false,
  screenReader: ScreenReader = 'unknown'
): string | undefined {
  if (privateView) return 'Private View is on'
  if (screenReader === 'off') return SCREEN_READER_ABSENT
  return undefined
}

/** The deep-thinking control. The preference can still be set; the words say when it cannot change an answer yet. */
export function thinkingControlHint(on: boolean, readiness: AskReadiness = 'ready'): string {
  if (readiness === 'dust') return 'Deep thinking waits until you sign in to Dust'
  if (readiness === 'connect') return 'Deep thinking waits until an AI is connected'
  return on ? 'Deep thinking on: slower, more careful answers' : 'Deep thinking off: quicker answers'
}

/**
 * An empty Ask click that cannot look at the screen. One reason, and never a sign-in.
 * A missing reader is the same sentence Capture uses. A turned-off screen look says to type.
 */
export function blankAskNotice(input: {
  ocrAvailable?: boolean | null
  screenAsk?: boolean
  visionAvailable?: boolean
}): string {
  if (input.ocrAvailable === false) return SCREEN_READER_ABSENT
  if (input.screenAsk === false) return 'Type a question. Looking at the screen is turned off.'
  return 'Type a question.'
}

/** The invitation in the visible bar when nothing is being heard and no answer is open. */
export const ASK_BAR_INVITATION = 'Ask me anything!'

export function askPlaceholder(input: {
  listening: boolean
  hasAnswer: boolean
  readiness?: AskReadiness
  screenReader?: ScreenReader
}): string {
  const readiness = input.readiness ?? 'ready'
  // The visible bar invites a question. A missing reader is said on Capture and in Privacy, not in this field.
  if (!input.listening && !input.hasAnswer) return ASK_BAR_INVITATION
  if (readiness === 'dust') {
    if (input.hasAnswer) return 'Sign in to Dust to ask a follow-up'
    if (input.listening) return 'Sign in to Dust to ask about this meeting'
    return ASK_BAR_INVITATION
  }
  if (readiness === 'connect') return 'Connect your AI in Settings to ask'
  if (input.listening) {
    return input.hasAnswer ? 'Ask a follow-up about the meeting…' : 'Ask anything about the meeting'
  }
  return input.hasAnswer ? 'Ask a follow-up…' : ASK_BAR_INVITATION
}
