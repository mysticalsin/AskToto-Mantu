/**
 * The standalone dictation capture host: listens for one dictation turn in a context of its own, so a held dictation
 * key works anywhere, with the Métis window hidden and no meeting or Listen running.
 *
 * It owns, for one turn at a time: the microphone (opened in the small HUD window, never in the main window), the
 * turn's audio (in memory only, zeroed when the turn ends), recognition (once, after the key is released), the Escape
 * key (taken only while a dictation is starting, listening or being recognized) and a watch on the focused app (a
 * change abandons the turn). It reports back through the session's sink and never touches a meeting, the coach, the
 * brain, the transcripts or the disk: a dictation's audio does not exist outside this object.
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
  type DictationHudCommand,
  type DictationHudEvent,
  type HudFailureReason
} from '@shared/dictation-hud'
import type {
  DictationCaptureFailure,
  DictationCaptureHost,
  DictationCaptureSink
} from '../dictation'
import type { DictationBrokerHandle, DictationCloudBroker } from './dictation-broker'
import { holdToTalkText } from './hold-to-talk-text'
import { PcmTurnBuffer } from './pcm-turn'

/** The HUD window as the host sees it. */
export interface HudPort {
  /** Create the (hidden) window ahead of the first dictation, when dictation is on. */
  prepare?(): void
  /** Dictation went off: whatever was kept ready for it can go. */
  idle?(): void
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
   * Dictation turns (`cloud: true`) stream the HUD frames here instead of waiting for one batch transcription.
   * Absent, a cloud turn is not configured. Voice turns never use it.
   */
  broker?: DictationCloudBroker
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
  readonly cloud: boolean
  brokerHandle: DictationBrokerHandle | null
  brokerQueue: Float32Array[]
  brokerSettled: boolean
  resolveBroker: (handle: DictationBrokerHandle | null) => void
  readonly brokerGate: Promise<DictationBrokerHandle | null>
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

export function createDictationCaptureHost(deps: DictationCaptureHostDeps): DictationCaptureHost {
  const sealTimeoutMs = deps.sealTimeoutMs ?? SEAL_TIMEOUT_MS
  const openDeadlineMs = deps.openDeadlineMs ?? HUD_OPEN_DEADLINE_MS
  let sink: DictationCaptureSink | null = null
  let turn: Turn | null = null
  let warmMs = 0
  let cues: boolean | null = null
  let escapeHeld = false
  let disposed = false
  let armTimer: ReturnType<typeof setTimeout> | null = null
  const dropArm = (): boolean => {
    if (armTimer === null) return false
    clearTimeout(armTimer)
    armTimer = null
    return true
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

  const settleBroker = (t: Turn, handle: DictationBrokerHandle | null): void => {
    if (t.brokerSettled) return
    t.brokerSettled = true
    t.resolveBroker(handle)
  }

  const dropBrokerAudio = (t: Turn): void => {
    for (const samples of t.brokerQueue) samples.fill(0)
    t.brokerQueue = []
  }

  /** Free everything the turn owns. The caller decides what the HUD is told. */
  const finish = (t: Turn): void => {
    if (turn !== t) return
    t.stopArmRenew?.()
    t.stopArmRenew = null
    clearTimers(t)
    t.stopFocus?.()
    t.stopFocus = null
    t.brokerHandle?.cancel()
    t.brokerHandle = null
    dropBrokerAudio(t)
    settleBroker(t, null)
    t.buffer.dispose()
    turn = null
  }

  let lastPartial = ''
  const sendPartial = (text: string): void => {
    const trimmed = text.replace(/\s+/g, ' ').trim().slice(0, 240)
    if (!trimmed || trimmed === lastPartial) return
    lastPartial = trimmed
    deps.hud.send({ type: 'partial', text: trimmed })
  }

  const startBroker = (t: Turn): void => {
    const broker = deps.broker
    if (!broker) {
      settleBroker(t, null)
      fail(t, 'broker_unconfigured')
      return
    }
    void broker.open().then(
      (opened) => {
        if (turn !== t) {
          if (opened.ok) opened.handle.cancel()
          settleBroker(t, null)
          return
        }
        if (!opened.ok) {
          settleBroker(t, null)
          fail(t, opened.reason === 'not_configured' ? 'broker_unconfigured' : 'recognition_unavailable')
          return
        }
        const handle = opened.handle
        t.brokerHandle = handle
        handle.onLine((line) => {
          if (turn === t) sendPartial(line)
        })
        const queued = t.brokerQueue
        t.brokerQueue = []
        for (const samples of queued) handle.push(samples)
        settleBroker(t, handle)
        const line = handle.line()
        if (line) sendPartial(line)
      },
      () => {
        if (turn !== t) {
          settleBroker(t, null)
          return
        }
        fail(t, 'recognition_unavailable')
      }
    )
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
      if (t.cloud) {
        const handle = t.brokerHandle ?? (await t.brokerGate)
        if (turn !== t) return
        if (!handle) return
        const done = await Promise.race([
          handle.finish(),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), RECOGNIZE_TIMEOUT_MS)
          })
        ])
        if (turn !== t) return
        if (done === null) {
          const line = handle.line()
          text = line || null
          if (!line) handle.cancel()
        } else if (done.ok) text = holdToTalkText(done.text)
        else text = done.reason === 'no_speech' ? '' : null
      } else {
        const heard = await Promise.race([
          deps.transcribe(sealed.pcm),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), RECOGNIZE_TIMEOUT_MS)
          })
        ])
        text = heard === null ? null : holdToTalkText(heard)
      }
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
      case 'frame':
        if (t.phase !== 'opening' && t.phase !== 'recording' && t.phase !== 'sealing') return
        if (event.samples.length > HUD_FRAME_MAX_SAMPLES) return
        if (t.buffer.push(event.sequence, event.samples) !== 'invalid') t.frames = event.sequence + 1
        if (t.cloud) {
          const copy = event.samples.slice()
          if (t.brokerHandle) t.brokerHandle.push(copy)
          else t.brokerQueue.push(copy)
        }
        return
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
      if (disposed || turn || armTimer !== null || !deps.hud.ready() || deps.micGranted?.() !== true) return
      armTimer = setTimeout(() => {
        armTimer = null
        deps.hud.send({ type: 'disarm' })
      }, HUD_ARM_MS)
      deps.hud.send({ type: 'arm' })
      warmRecognizer()
    },

    disarm() {
      if (dropArm()) deps.hud.send({ type: 'disarm' })
    },

    keepArm() {
      if (disposed || armTimer === null) return
      clearTimeout(armTimer)
      armTimer = setTimeout(() => {
        armTimer = null
        deps.hud.send({ type: 'disarm' })
      }, HUD_ARM_MS)
      deps.hud.send({ type: 'arm' })
    },

    armed: () => armTimer !== null,

    begin({ turnId, maxMs, warm, cloud }) {
      if (disposed || turn) return
      if (cloud === true && deps.broker?.configured() !== true) {
        sink?.failed(turnId, 'broker_unconfigured')
        return
      }
      // The turn's own `open` takes the early arm over. If one was running, keep telling the HUD until `open`.
      const renewArm = dropArm()
      if (cloud !== true) warmRecognizer()
      const cap = Math.min(HUD_MAX_TURN_MS, Math.max(1, Math.floor(maxMs)))
      let resolveBroker: (handle: DictationBrokerHandle | null) => void = () => undefined
      const brokerGate = new Promise<DictationBrokerHandle | null>((resolve) => {
        resolveBroker = resolve
      })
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
        cloud: cloud === true,
        brokerHandle: null,
        brokerQueue: [],
        brokerSettled: false,
        resolveBroker,
        brokerGate
      }
      turn = t
      if (!t.cloud) settleBroker(t, null)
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
        lastPartial = ''
        if (t.cloud) startBroker(t)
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
        case 'idle':
          deps.hud.hide()
          return
        default:
          deps.hud.show()
          deps.hud.send({ type: 'view', view: { state: status.state, message: status.message } })
      }
    },

    configure(options) {
      if (options.enabled) deps.hud.prepare?.()
      else deps.hud.idle?.()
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

    dispose() {
      if (disposed) return
      disposed = true
      dropArm()
      if (turn) finish(turn)
      releaseEscape()
      stopListening()
      deps.hud.send({ type: 'release' })
      deps.hud.dispose()
    }
  }
}
