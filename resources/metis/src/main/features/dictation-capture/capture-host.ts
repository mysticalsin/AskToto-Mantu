/**
 * The standalone dictation capture host: listens for one dictation turn in a context of its own, so a held dictation
 * key works anywhere, with the Métis window hidden and no meeting or Listen running.
 *
 * It owns, for one turn at a time: the microphone (opened in the small HUD window, never in the main window), the
 * turn's audio (in memory only, zeroed when the turn ends), recognition (after release, or earlier only when
 * pre-decode is on), the Escape key (taken only while a dictation is starting, listening or being recognized)
 * and a watch on the focused app (a change abandons the turn). It reports back through the session's sink and
 * never touches a meeting, the coach, the brain, the transcripts or the disk: a dictation's audio does not
 * exist outside this object.
 *
 * Everything outside this file is injected (the HUD, the recognizer, the permission probe, the Escape key, the focus
 * watch, the clock), so the state machine below runs the same in a test as in the app.
 *
 * Turn phases: opening -> recording -> sealing -> recognizing -> done. A cancel or a failure ends it from any phase.
 * Nothing recognized after a cancel is ever delivered: every asynchronous step re-checks that its turn is still current.
 */
import type { DictationStatus } from '@shared/dictation-status'
import {
  HUD_ARM_AUDIO_MS,
  HUD_ARM_MS,
  HUD_FRAME_MAX_SAMPLES,
  HUD_MAX_TURN_MS,
  HUD_OPEN_DEADLINE_MS,
  HUD_SAMPLE_RATE,
  type AudioHealthWarning,
  type DictationHudCommand,
  type DictationHudEvent,
  type DictationHudPresentation,
  type HudActionKind,
  type HudFailureReason,
  type MeetingEdgeDockState,
  type MeetingNotchEarsState,
  type MemoryWhisperPayload,
  type PasteHintPayload
} from '@shared/dictation-hud'
import type {
  DictationCaptureFailure,
  DictationCaptureHost,
  DictationCaptureSink,
  DictationCaretRect
} from '../dictation'
import { PcmTurnBuffer } from './pcm-turn'
import {
  DICTATION_PRE_DECODE_ENABLED,
  createPreDecodeCursor,
  joinDictationSegments
} from './pre-decode'

/** The HUD window as the host sees it. */
export interface HudPort {
  /** Create the (hidden) window ahead of the first dictation, when dictation is on. */
  prepare?(): void
  /** Dictation went off: whatever was kept ready for it can go. */
  idle?(): void
  /** Update live presentation, display pin, and menu bar glyph settings without waking an idle window. */
  configurePresentation?(config: {
    readonly presentation?: DictationHudPresentation
    readonly displayId?: string | null
    readonly menuBarActivityGlyph?: boolean
  }): void
  /** Update the caret anchor rect for Caret Dot placement. */
  setCaretAnchor?(caretRect: DictationCaretRect | null): void
  /** The page has loaded and can take commands. */
  ready(): boolean
  send(command: DictationHudCommand): void
  /** Show the indicator without taking focus. */
  show(): void
  hide(): void
  /** One listener for the HUD's events; returns what removes it. */
  onEvent(listener: (event: DictationHudEvent) => void): () => void
  dispose(): void
}

export interface EscapeKeyPort {
  /** Take the Escape key globally. False when the system refused (another app holds it). */
  register(callback: () => void): boolean
  unregister(): void
}

export interface FocusPort {
  /** An id of the focused app or window now (the foreground watcher's window id), or null when unknown. */
  current(): string | null
  onChange(callback: () => void): () => void
}

export interface DictationCaptureHostDeps {
  hud: HudPort
  /** 16 kHz mono floats in, text out. Empty text means nothing was said. */
  transcribe(samples: Float32Array): Promise<string>
  /** Whether the system lets Métis use the microphone. May ask the person once. Never throws into the host. */
  micAccess(): Promise<'granted' | 'denied'>
  /** Whether the microphone is already allowed, answered without asking. An early arm needs it; absent means never arm. */
  micGranted?(): boolean
  escape: EscapeKeyPort
  focus: FocusPort
  now(): number
  /**
   * Get the recognizer ready: the key just went down, so a model that loads lazily loads while the person speaks, not
   * after they let go. Fire and forget; must be cheap when already loaded. Absent, nothing is warmed.
   */
  warm?(): void
  /** How long to wait for the HUD to confirm a seal before sealing with what arrived. */
  sealTimeoutMs?: number
  openDeadlineMs?: number
  /**
   * Decode a paused segment while the key is held. Absent uses `DICTATION_PRE_DECODE_ENABLED`, which stays
   * off until fixture text matches a whole-utterance decode.
   */
  preDecode?: boolean
  /** Optional handler for interactive HUD clicks (dock-pause, dock-bookmark, dock-stop, undo-whisper). */
  onHudAction?(action: HudActionKind, id?: string): void
}

type Phase = 'opening' | 'recording' | 'sealing' | 'recognizing'

interface Turn {
  readonly id: string
  phase: Phase
  readonly buffer: PcmTurnBuffer
  readonly baselineFocus: string | null
  openTimer: ReturnType<typeof setTimeout> | null
  sealTimer: ReturnType<typeof setTimeout> | null
  stopFocus: (() => void) | null
  frames: number
  /** The `open` command went to the HUD. A seal must never overtake it. */
  openSent: boolean
  /** The key came up before the permission answer: seal as soon as the microphone has been asked to open. */
  sealRequested: boolean
  /** Stops the permission-wait arm renewal. Called before any cancel, so a late tick cannot reopen the microphone. */
  stopArmRenew: (() => void) | null
  readonly cursor: ReturnType<typeof createPreDecodeCursor> | null
  readonly segments: Promise<string>[]
  decodedUntil: number
}

const SEAL_TIMEOUT_MS = 1_500
/** A recognizer that never answers must not leave the HUD on "Writing it down". */
export const RECOGNIZE_TIMEOUT_MS = 60_000
/** While permission is still being checked, renew the HUD arm before its own two-second timer closes the microphone. */
const ARM_RENEW_MS = 1_000

const FAILURES: Readonly<Record<HudFailureReason, DictationCaptureFailure>> = {
  denied: 'microphone_denied',
  missing: 'device_missing',
  busy: 'device_busy',
  lost: 'device_lost',
  unavailable: 'microphone_unavailable'
}

/** The statuses in which Escape means "cancel this dictation". Once words are going into the field it cannot recall them. */
const ESCAPE_STATES: ReadonlySet<DictationStatus['state']> = new Set(['starting', 'listening', 'thinking'])

export interface ExtendedDictationCaptureHost extends DictationCaptureHost {
  /** Show or hide the optional Top Notch Meeting Ears strip flanking the camera notch. */
  sendNotchEars(notchEars: MeetingNotchEarsState | null): void
  /** Stream live partial words into the Bottom Pill / hover drop menu. */
  sendPreview(text: string): void
  /** Dismiss the active HUD presence with a particle poof or fade animation. */
  sendDismiss(style?: 'poof' | 'fade'): void
}

export function createDictationCaptureHost(deps: DictationCaptureHostDeps): ExtendedDictationCaptureHost {
  const sealTimeoutMs = deps.sealTimeoutMs ?? SEAL_TIMEOUT_MS
  const openDeadlineMs = deps.openDeadlineMs ?? HUD_OPEN_DEADLINE_MS
  const preDecode = deps.preDecode ?? DICTATION_PRE_DECODE_ENABLED
  let sink: DictationCaptureSink | null = null
  let turn: Turn | null = null
  let warmMs = 0
  let cues: boolean | null = null
  let escapeHeld = false
  let disposed = false
  let armTimer: ReturnType<typeof setTimeout> | null = null
  let previewTimer: ReturnType<typeof setTimeout> | null = null
  const clearPreview = (): void => {
    if (previewTimer === null) return
    clearTimeout(previewTimer)
    previewTimer = null
  }
  const dropArm = (): boolean => {
    if (armTimer === null) return false
    clearTimeout(armTimer)
    armTimer = null
    return true
  }
  /** A key-down that never became a turn. The hidden HUD exists only for that arm. */
  const endIdleArm = (): void => {
    deps.hud.send({ type: 'disarm' })
    if (turn === null) deps.hud.hide()
  }

  const warmRecognizer = (): void => {
    try {
      deps.warm?.()
    } catch {
      /* a warm-up only hides a wait; it can never stop a dictation */
    }
  }

  const clearTimers = (t: Turn): void => {
    if (t.openTimer) clearTimeout(t.openTimer)
    if (t.sealTimer) clearTimeout(t.sealTimer)
    t.openTimer = null
    t.sealTimer = null
  }

  /** Free everything the turn owns. The caller decides what the HUD is told. */
  const finish = (t: Turn): void => {
    if (turn !== t) return
    t.stopArmRenew?.()
    t.stopArmRenew = null
    clearTimers(t)
    t.stopFocus?.()
    t.stopFocus = null
    t.segments.length = 0
    t.buffer.dispose()
    turn = null
  }

  /** An arm that is still only a key-down (no `open` yet). `cancel` does not close that microphone; `disarm` does. */
  const earlyArm = (t: Turn): boolean => !t.openSent && t.stopArmRenew !== null

  const fail = (t: Turn, reason: DictationCaptureFailure): void => {
    if (turn !== t) return
    const disarm = earlyArm(t)
    finish(t)
    if (disarm) deps.hud.send({ type: 'disarm' })
    deps.hud.send({ type: 'cancel', turnId: t.id })
    sink?.failed(t.id, reason)
  }

  /** A pause cut, decoded now so key-up only has the tail left. A replaced turn drops the promise in `finish`. */
  const scheduleSegment = (t: Turn, start: number, end: number): void => {
    if (end <= t.decodedUntil) return
    const pcm = t.buffer.copy(start, end)
    if (pcm.length === 0) return
    t.decodedUntil = end
    let job: Promise<string>
    try {
      job = Promise.resolve(deps.transcribe(pcm))
    } catch (error) {
      job = Promise.reject(error)
    }
    job = job.then((text) => text ?? '')
    t.segments.push(job)
    void job.catch(() => undefined)
  }

  const transcribeTurn = async (t: Turn, pcm: Float32Array): Promise<string | null> => {
    if (t.segments.length === 0) return deps.transcribe(pcm)
    const parts = await Promise.all(t.segments)
    if (turn !== t) return null
    const tailAt = Math.min(t.decodedUntil, pcm.length)
    const tail = tailAt < pcm.length ? pcm.subarray(tailAt) : new Float32Array(0)
    const tailText = tail.length > 0 ? await deps.transcribe(tail) : ''
    if (turn !== t) return null
    return joinDictationSegments([...parts, tailText ?? ''])
  }

  const recognize = async (t: Turn): Promise<void> => {
    if (turn !== t) return
    clearTimers(t)
    const sealed = t.buffer.seal(t.frames)
    if (!sealed.ok) {
      finish(t)
      sink?.nothing(t.id, 'no_speech')
      return
    }
    t.phase = 'recognizing'
    let text: string | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      text = await Promise.race([
        transcribeTurn(t, sealed.pcm),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), RECOGNIZE_TIMEOUT_MS)
        })
      ])
    } catch {
      text = null
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    // Cancelled, replaced or disposed while the recognizer worked: the late answer is dropped.
    if (turn !== t) return
    finish(t)
    if (text === null) sink?.nothing(t.id, 'recognition_unavailable')
    else if (text.trim().length === 0) sink?.nothing(t.id, 'no_speech')
    else sink?.transcript(t.id, text)
  }

  const onHudEvent = (event: DictationHudEvent): void => {
    const t = turn
    if (event.type === 'ready') {
      // A page that has just (re)loaded knows nothing of the choice made before it existed.
      if (cues !== null) deps.hud.send({ type: 'cues', enabled: cues })
      return
    }
    if (event.type === 'action') {
      if (event.action === 'undo-whisper') deps.hud.send({ type: 'whisper', whisper: null })
      deps.onHudAction?.(event.action, event.id)
      sink?.onHudAction?.(event.action, event.id)
      return
    }
    if (!t) return
    if (event.turnId !== t.id) return
    switch (event.type) {
      case 'opened':
        if (t.phase !== 'opening') return
        t.phase = 'recording'
        if (t.openTimer) clearTimeout(t.openTimer)
        t.openTimer = null
        sink?.capturing(t.id)
        return
      case 'frame': {
        if (t.phase !== 'opening' && t.phase !== 'recording' && t.phase !== 'sealing') return
        if (event.samples.length > HUD_FRAME_MAX_SAMPLES) return
        const before = t.buffer.samples
        if (t.buffer.push(event.sequence, event.samples) === 'invalid') return
        t.frames = event.sequence + 1
        if (t.phase === 'opening' || t.phase === 'recording') {
          sink?.onAudioFrame?.(event.samples)
        }
        if (!t.cursor || (t.phase !== 'opening' && t.phase !== 'recording')) return
        const stored = t.buffer.samples - before
        if (stored <= 0) return
        const noted = stored === event.samples.length ? event.samples : event.samples.subarray(0, Math.max(0, stored))
        const cut = t.cursor.note(noted)
        if (cut && cut.end > t.decodedUntil) scheduleSegment(t, cut.start, cut.end)
        return
      }
      case 'sealed':
        if (t.phase !== 'sealing') return
        // Recognize the frames that arrived. Using the HUD's count here used to fail the seal as incomplete, and
        // drop the whole utterance, when one counted frame never showed up.
        void recognize(t)
        return
      case 'failed':
        fail(t, FAILURES[event.reason])
        return
    }
  }
  const stopListening = deps.hud.onEvent(onHudEvent)

  const releaseEscape = (): void => {
    if (!escapeHeld) return
    escapeHeld = false
    deps.escape.unregister()
  }
  const takeEscape = (): void => {
    if (escapeHeld) return
    escapeHeld = true
    if (!deps.escape.register(() => sink?.abandon('escape'))) escapeHeld = false
  }

  return {
    attach(next) {
      sink = next
    },

    arm() {
      // The page may still be loading. The arm command creates the hidden HUD and waits there,
      // so the first key is not dropped and the microphone can open as soon as the page is ready.
      if (disposed || turn || armTimer !== null || deps.micGranted?.() !== true) return
      clearPreview()
      armTimer = setTimeout(() => {
        armTimer = null
        endIdleArm()
      }, HUD_ARM_MS)
      deps.hud.send({ type: 'arm' })
      warmRecognizer()
    },

    disarm() {
      if (!dropArm() || turn !== null) return
      endIdleArm()
    },

    keepArm() {
      if (disposed || armTimer === null) return
      clearTimeout(armTimer)
      armTimer = setTimeout(() => {
        armTimer = null
        endIdleArm()
      }, HUD_ARM_MS)
      deps.hud.send({ type: 'arm' })
    },

    armed: () => armTimer !== null,

    begin({ turnId, maxMs, warm }) {
      if (disposed || turn) return
      clearPreview()
      // The turn's own `open` takes the early arm over. If one was running, keep telling the HUD until `open`.
      const renewArm = dropArm()
      warmRecognizer()
      const cap = Math.min(HUD_MAX_TURN_MS, Math.max(1, Math.floor(maxMs)))
      const t: Turn = {
        id: turnId,
        phase: 'opening',
        buffer: new PcmTurnBuffer(((cap + HUD_ARM_AUDIO_MS) / 1000) * HUD_SAMPLE_RATE + HUD_FRAME_MAX_SAMPLES),
        baselineFocus: deps.focus.current(),
        openTimer: null,
        sealTimer: null,
        stopFocus: null,
        frames: 0,
        openSent: false,
        sealRequested: false,
        stopArmRenew: null,
        cursor: preDecode ? createPreDecodeCursor() : null,
        segments: [],
        decodedUntil: 0
      }
      turn = t
      if (renewArm) {
        const refresh = (): void => {
          if (turn !== t || t.openSent) {
            t.stopArmRenew?.()
            t.stopArmRenew = null
            return
          }
          deps.hud.send({ type: 'arm' })
        }
        // The HUD's own arm expires two seconds after the last message. Refresh now, or that expiry can close
        // the microphone in the same moment this turn takes the arm over. Later refreshes are single waits, so
        // the open deadline is covered and a finished turn can drop the ones that have not fired.
        refresh()
        const timers: ReturnType<typeof setTimeout>[] = []
        const steps = Math.max(0, Math.ceil(openDeadlineMs / ARM_RENEW_MS) - 1)
        for (let step = 1; step <= steps; step++) timers.push(setTimeout(refresh, ARM_RENEW_MS * step))
        t.stopArmRenew = () => {
          for (const timer of timers) clearTimeout(timer)
        }
      }
      t.stopFocus = deps.focus.onChange(() => {
        if (turn !== t) return
        const now = deps.focus.current()
        if (now !== null && t.baselineFocus !== null && now !== t.baselineFocus) sink?.abandon('focus')
      })
      t.openTimer = setTimeout(() => fail(t, 'microphone_unavailable'), openDeadlineMs)
      void (async () => {
        let access: 'granted' | 'denied'
        try {
          access = await deps.micAccess()
        } catch {
          access = 'denied'
        }
        if (turn !== t) return
        if (access === 'denied') {
          // Nothing was opened. A key-down arm is still holding the microphone: tell the HUD to let it go.
          finish(t)
          if (renewArm) deps.hud.send({ type: 'disarm' })
          sink?.failed(turnId, 'microphone_denied')
          return
        }
        t.openSent = true
        t.stopArmRenew?.()
        t.stopArmRenew = null
        deps.hud.send({ type: 'open', turnId, maxMs: cap, warmMs: warm === false ? 0 : warmMs })
        if (t.sealRequested) deps.hud.send({ type: 'seal', turnId })
      })()
    },

    end({ turnId, cancelled }) {
      const t = turn
      if (!t || t.id !== turnId) return
      if (cancelled) {
        const disarm = earlyArm(t)
        finish(t)
        if (disarm) deps.hud.send({ type: 'disarm' })
        deps.hud.send({ type: 'cancel', turnId })
        return
      }
      if (t.phase === 'sealing' || t.phase === 'recognizing') return
      t.phase = 'sealing'
      if (t.openSent) deps.hud.send({ type: 'seal', turnId })
      else t.sealRequested = true
      t.sealTimer = setTimeout(() => void recognize(t), sealTimeoutMs)
    },

    busy: () => turn !== null,

    escape(on) {
      if (disposed) return
      if (on) takeEscape()
      else releaseEscape()
    },

    canShow: () => !disposed && deps.hud.ready(),

    show(status) {
      if (disposed) return
      if (ESCAPE_STATES.has(status.state)) takeEscape()
      else releaseEscape()
      switch (status.state) {
        case 'off':
          clearPreview()
          deps.hud.hide()
          return
        case 'idle':
          // The key-down idle must not destroy the HUD this arm (or live indicator preview) just created.
          // disarm() hides that window. Once the timer is gone, idle hides too.
          if (armTimer !== null || previewTimer !== null) return
          deps.hud.hide()
          return
        default:
          clearPreview()
          deps.hud.show()
          deps.hud.send({ type: 'view', view: { state: status.state, message: status.message } })
      }
    },

    configure(options) {
      if (options.enabled) deps.hud.prepare?.()
      else deps.hud.idle?.()
      if (
        options.presentation !== undefined ||
        options.displayId !== undefined ||
        options.menuBarActivityGlyph !== undefined
      ) {
        deps.hud.configurePresentation?.({
          ...(options.presentation ? { presentation: options.presentation } : {}),
          ...(options.displayId !== undefined ? { displayId: options.displayId } : {}),
          ...(options.menuBarActivityGlyph !== undefined
            ? { menuBarActivityGlyph: options.menuBarActivityGlyph }
            : {})
        })
      }
      const wantCues = options.cues === true
      if (options.enabled && wantCues !== (cues ?? false)) deps.hud.send({ type: 'cues', enabled: wantCues })
      if (options.enabled) cues = wantCues
      const next = Math.max(0, Math.floor(options.warmMs))
      const wasWarm = warmMs > 0
      warmMs = next
      // Turning the warm hold (or dictation itself) off closes a microphone that is open only for it. A window that was
      // never created has nothing to close, and asking it would create one.
      if (!turn && deps.hud.ready() && ((wasWarm && next === 0) || !options.enabled)) deps.hud.send({ type: 'release' })
    },

    setCaretAnchor(caretRect) {
      if (disposed) return
      deps.hud.setCaretAnchor?.(caretRect)
    },

    sendAudioWarning(warning: AudioHealthWarning | null) {
      if (disposed) return
      if (warning === null && !deps.hud.ready()) return
      deps.hud.send({ type: 'audioWarning', warning })
    },

    sendPasteHint(hint: PasteHintPayload | null) {
      if (disposed) return
      if (hint === null && !deps.hud.ready()) return
      if (hint !== null) deps.hud.show()
      deps.hud.send({ type: 'pasteHint', hint })
    },

    sendWhisper(whisper: MemoryWhisperPayload | null) {
      if (disposed) return
      if (whisper === null && !deps.hud.ready()) return
      if (whisper !== null) deps.hud.show()
      deps.hud.send({ type: 'whisper', whisper })
    },

    sendMeetingDock(dock: MeetingEdgeDockState | null) {
      if (disposed) return
      if (dock?.active) {
        deps.hud.show()
        deps.hud.send({ type: 'meetingDock', dock })
        return
      }
      if (deps.hud.ready()) deps.hud.send({ type: 'meetingDock', dock: null })
      if (!turn && armTimer === null) deps.hud.hide()
    },

    sendNotchEars(notchEars: MeetingNotchEarsState | null) {
      if (disposed) return
      if (notchEars?.active) {
        deps.hud.send({ type: 'notchEars', notchEars })
        deps.hud.show()
        return
      }
      if (deps.hud.ready()) deps.hud.send({ type: 'notchEars', notchEars: null })
      if (!turn && armTimer === null) deps.hud.hide()
    },

    sendPreview(text: string) {
      if (disposed || !deps.hud.ready()) return
      deps.hud.send({ type: 'preview', text })
    },

    sendDismiss(style: 'poof' | 'fade' = 'poof') {
      if (disposed || !deps.hud.ready()) return
      deps.hud.send({ type: 'dismiss', style })
    },

    previewIndicator(durationMs = 2_200) {
      if (disposed || turn || armTimer !== null) return
      clearPreview()
      const ms = Math.min(4_000, Math.max(400, Math.floor(durationMs)))
      deps.hud.show()
      deps.hud.send({ type: 'previewPulse', durationMs: ms })
      previewTimer = setTimeout(() => {
        previewTimer = null
        if (!disposed && !turn && armTimer === null) deps.hud.hide()
      }, ms + 160)
      previewTimer.unref?.()
    },

    dispose() {
      if (disposed) return
      disposed = true
      clearPreview()
      dropArm()
      if (turn) finish(turn)
      releaseEscape()
      stopListening()
      deps.hud.send({ type: 'release' })
      deps.hud.dispose()
    }
  }
}
