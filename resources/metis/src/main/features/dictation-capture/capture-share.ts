/**
 * One capture host, two sessions: dictation and hold-to-talk voice both listen in the standalone HUD window, so the
 * window, its microphone, the model warm-up and the pre-roll are shared and neither session opens a second one.
 *
 * The host itself serves one turn at a time and has a single sink. This module hands each session its own face of it:
 * - a session's `begin` records that the turn is its own, and every sink event is routed by turn id to the session that
 *   began it. An event for a turn nobody began, or one that already ended, is dropped. A session can neither end nor hear
 *   the other's turn;
 * - an abandon (Escape, a focus change) has no turn id, so it goes to the session that owns the live turn;
 * - configuration is merged (on when either is on, the longer warm hold, sounds when either wants them);
 * - a session cannot draw over the indicator while the other one has a live turn;
 * - only the dictation face disposes the host: it is the one built first and torn down last.
 *
 * Nothing here sees audio or text beyond passing a transcript through to the session that owns its turn.
 */
import type { DictationStatus } from '@shared/dictation-status'
import type { DictationCaptureHost, DictationCaptureSink } from '../dictation'

export interface SharedCapture {
  readonly dictation: DictationCaptureHost
  readonly voice: DictationCaptureHost
}

type Client = 'dictation' | 'voice'
type Options = Parameters<DictationCaptureHost['configure']>[0]

export function shareCaptureHost(host: DictationCaptureHost): SharedCapture {
  const sinks: Record<Client, DictationCaptureSink | null> = { dictation: null, voice: null }
  const owners = new Map<string, Client>()
  const configured: Record<Client, Options> = {
    dictation: { enabled: false, warmMs: 0, cues: false },
    voice: { enabled: false, warmMs: 0, cues: false }
  }
  let current: { turnId: string; client: Client } | null = null
  let armedBy: Client | null = null

  const live = (): { turnId: string; client: Client } | null => {
    if (current && !host.busy()) current = null
    return current
  }
  const release = (turnId: string): void => {
    owners.delete(turnId)
    if (current?.turnId === turnId) current = null
  }

  host.attach({
    capturing: (turnId) => {
      const client = owners.get(turnId)
      if (client) sinks[client]?.capturing(turnId)
    },
    failed: (turnId, reason) => {
      const client = owners.get(turnId)
      if (!client) return
      release(turnId)
      sinks[client]?.failed(turnId, reason)
    },
    transcript: (turnId, text) => {
      const client = owners.get(turnId)
      if (!client) return
      release(turnId)
      sinks[client]?.transcript(turnId, text)
    },
    nothing: (turnId, reason) => {
      const client = owners.get(turnId)
      if (!client) return
      release(turnId)
      sinks[client]?.nothing(turnId, reason)
    },
    abandon: (why) => {
      const owner = live()
      if (owner) sinks[owner.client]?.abandon(why)
    },
    onAudioFrame: (samples) => {
      const owner = live()
      if (owner) sinks[owner.client]?.onAudioFrame?.(samples)
    },
    onHudAction: (action, id) => {
      const owner = live()
      if (owner) sinks[owner.client]?.onHudAction?.(action, id)
      else sinks.dictation?.onHudAction?.(action, id)
    }
  })

  const mergeOptions = (): Options => {
    const on = [configured.dictation, configured.voice].filter((o) => o.enabled)
    const presentation = configured.dictation.presentation ?? configured.voice.presentation
    const displayId =
      configured.dictation.displayId !== undefined ? configured.dictation.displayId : configured.voice.displayId
    const menuBarActivityGlyph =
      configured.dictation.menuBarActivityGlyph !== undefined
        ? configured.dictation.menuBarActivityGlyph
        : configured.voice.menuBarActivityGlyph
    const meetingEdgeDock =
      configured.dictation.meetingEdgeDock !== undefined
        ? configured.dictation.meetingEdgeDock
        : configured.voice.meetingEdgeDock
    return {
      enabled: on.length > 0,
      warmMs: on.reduce((max, o) => Math.max(max, o.warmMs), 0),
      cues: on.some((o) => o.cues === true),
      ...(presentation !== undefined ? { presentation } : {}),
      ...(displayId !== undefined ? { displayId } : {}),
      ...(menuBarActivityGlyph !== undefined ? { menuBarActivityGlyph } : {}),
      ...(meetingEdgeDock !== undefined ? { meetingEdgeDock } : {})
    }
  }

  const face = (client: Client): DictationCaptureHost => ({
    attach(sink) {
      sinks[client] = sink
    },
    begin(turn) {
      // A begin the host will refuse (it is busy) must not claim the turn's events from the session that owns it.
      if (host.busy()) return
      owners.set(turn.turnId, client)
      current = { turnId: turn.turnId, client }
      armedBy = null // the turn takes an early arm over
      host.begin(turn)
    },
    end(turn) {
      if (owners.get(turn.turnId) !== client) return
      if (turn.cancelled) release(turn.turnId)
      host.end(turn)
    },
    arm() {
      const already = host.armed?.() === true
      host.arm?.()
      if (!already) armedBy = client
    },
    // Only the session that armed the microphone may take it back.
    disarm() {
      if (armedBy !== client) return
      armedBy = null
      host.disarm?.()
    },
    keepArm() {
      if (armedBy === client) host.keepArm?.()
    },
    escape(on) {
      const owner = live()
      if (owner && owner.client !== client) return
      host.escape?.(on)
    },
    armed: () => host.armed?.() ?? false,
    busy: () => host.busy(),
    canShow: () => host.canShow(),
    show(status: DictationStatus) {
      const owner = live()
      if (owner && owner.client !== client) return
      host.show(status)
    },
    configure(options) {
      configured[client] = {
        ...configured[client],
        ...options,
        cues: options.cues === true
      }
      host.configure(mergeOptions())
    },
    setCaretAnchor(caretRect) {
      host.setCaretAnchor?.(caretRect)
    },
    sendAudioWarning(warning) {
      host.sendAudioWarning?.(warning)
    },
    sendPasteHint(hint) {
      host.sendPasteHint?.(hint)
    },
    sendWhisper(whisper) {
      host.sendWhisper?.(whisper)
    },
    sendMeetingDock(dock) {
      host.sendMeetingDock?.(dock)
    },
    sendNotchEars(notchEars) {
      host.sendNotchEars?.(notchEars)
    },
    sendPreview(text) {
      host.sendPreview?.(text)
    },
    sendDismiss(style) {
      host.sendDismiss?.(style)
    },
    previewIndicator(durationMs) {
      host.previewIndicator?.(durationMs)
    },
    dispose() {
      if (client === 'dictation') host.dispose()
    }
  })

  return { dictation: face('dictation'), voice: face('voice') }
}
