/**
 * Desk Tap Control runtime — mic acquisition, worklet lifecycle, and the full candidate pipeline:
 *
 *   tap-worklet trigger → train gate (typing) → keydown veto → stateless gates → features → classifier
 *   → HotkeyAction dispatch through the exact router the keyboard shortcuts use.
 *
 * The capture is INDEPENDENT of the meeting mic on purpose: listen.ts opens its stream with echo
 * cancellation + noise suppression ON (right for speech, ruinous for percussive transients — the NS
 * treats a tap as noise and eats it). This stream asks for all processing OFF. macOS surfaces one
 * mic-in-use indicator either way; Settings copy owns the "mic stays on while armed" disclosure.
 */
import { extractFeatures } from './features'
import { makeTrainGate, runGates, type RejectReason } from './gates'
import { classify, type TapProfile } from './classify'
import { TAP_WORKLET_SRC } from './tap-worklet-src'
import { acquireInteractiveMic } from '../input-mic-admission'

/** A keydown this close to an acoustic onset means "the user is typing", not "the user tapped". */
const KEYDOWN_VETO_MS = 80

export type TapEvent =
  | { kind: 'tap'; zone: number; distance: number }
  | { kind: 'reject'; reason: RejectReason | 'train' | 'keyboard' | 'ood' | 'ambiguous' | 'negative' | 'no-profile' }
  | { kind: 'error'; message: string }

export interface TapCandidatePayload {
  pcm: Float32Array
  floorRms: number
  sampleRate: number
}

let cachedUrl: string | null = null
function tapWorkletUrl(): string {
  if (!cachedUrl) cachedUrl = URL.createObjectURL(new Blob([TAP_WORKLET_SRC], { type: 'text/javascript' }))
  return cachedUrl
}

export interface TapCaptureSession {
  stop: () => void
  onRevoke: (cleanup: () => void) => () => void
  setSensitivity: (s: number) => void
  /** The context's real sample rate — calibration stamps it into the profile. */
  sampleRate: number
}

/**
 * Low-level capture shared by the runtime and the calibration flow: open the raw mic, run the tap
 * worklet, hand every RAW candidate (post-trigger, pre-gates) to the callback.
 */
export async function startTapCapture(opts: {
  micDeviceId?: string
  signal?: AbortSignal
  sensitivity: number
  onCandidate: (c: TapCandidatePayload) => void
  onError?: (message: string) => void
}): Promise<TapCaptureSession> {
  // EC/NS/AGC off — and honor the user's chosen mic with the same vanished-device fallback shape as
  // listen.ts acquireMic: try exact, fall back to default rather than failing the whole feature.
  const base = {
    channelCount: 1,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false
  } as MediaTrackConstraints
  let capture
  try {
    capture = await acquireInteractiveMic(
      {
        audio: opts.micDeviceId ? { ...base, deviceId: { exact: opts.micDeviceId } } : base
      },
      'conversation',
      'deliberate-talk',
      opts.signal
    )
  } catch (error) {
    if (!opts.micDeviceId || opts.signal?.aborted) throw error
    capture = await acquireInteractiveMic({ audio: base }, 'conversation', 'deliberate-talk', opts.signal)
  }
  const { stream, admission, stopMedia } = capture
  let ctx: AudioContext | null = null
  let src: MediaStreamAudioSourceNode | null = null
  let node: AudioWorkletNode | null = null
  let mute: GainNode | null = null
  let stopped = false
  const teardown = (): void => {
    if (stopped) return
    stopped = true
    if (node) node.port.onmessage = null
    try {
      node?.disconnect()
    } catch {
      /* already disconnected */
    }
    try {
      src?.disconnect()
    } catch {
      /* already disconnected */
    }
    try {
      mute?.disconnect()
    } catch {
      /* already disconnected */
    }
    // The admission owns the stream's one idempotent stop; stopping tracks here too double-stops them.
    stopMedia()
    if (ctx && ctx.state !== 'closed') void ctx.close()
  }
  admission.onRevoke(teardown)
  try {
    if (admission.revoked || opts.signal?.aborted) throw new Error('Tap microphone admission ended during startup.')
    ctx = new AudioContext()
    await ctx.audioWorklet.addModule(tapWorkletUrl())
    if (admission.revoked || opts.signal?.aborted) throw new Error('Tap microphone admission ended during startup.')
    src = ctx.createMediaStreamSource(stream)
    node = new AudioWorkletNode(ctx, 'tap-worklet', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers'
    })
    node.port.onmessage = (e) => {
      const d = e.data as TapCandidatePayload
      if (d && d.pcm instanceof Float32Array) opts.onCandidate(d)
    }
    node.port.postMessage({ sensitivity: opts.sensitivity })
    src.connect(node)
    // Keep the node pulled without hearing it — the MicLevelMeter zero-gain trick.
    mute = ctx.createGain()
    mute.gain.value = 0
    node.connect(mute)
    mute.connect(ctx.destination)
    const sampleRate = ctx.sampleRate
    return {
      sampleRate,
      onRevoke: admission.onRevoke,
      setSensitivity(s) {
        if (!stopped) node?.port.postMessage({ sensitivity: s })
      },
      stop() {
        teardown()
        void admission.release()
      }
    }
  } catch (error) {
    teardown()
    await admission.release()
    throw error
  }
}

export interface TapControlSession {
  stop: () => void
  setSensitivity: (s: number) => void
}

/** Full recognition pipeline on top of startTapCapture. */
export async function startTapControl(opts: {
  profile: TapProfile
  micDeviceId?: string
  sensitivity: number
  signal?: AbortSignal
  onEvent: (e: TapEvent) => void
}): Promise<TapControlSession> {
  const train = makeTrainGate()
  let lastKeydown = -Infinity
  const onKey = (): void => {
    lastKeydown = performance.now()
  }
  window.addEventListener('keydown', onKey, true)

  let cap: TapCaptureSession
  try {
    cap = await startTapCapture({
      micDeviceId: opts.micDeviceId,
      signal: opts.signal,
      sensitivity: opts.sensitivity,
      onCandidate(c) {
        const now = performance.now()
        if (!train.step(now)) {
          opts.onEvent({ kind: 'reject', reason: 'train' })
          return
        }
        if (now - lastKeydown < KEYDOWN_VETO_MS) {
          opts.onEvent({ kind: 'reject', reason: 'keyboard' })
          return
        }
        const verdict = runGates(
          { pcm: c.pcm, sampleRate: c.sampleRate, floorRms: c.floorRms },
          opts.profile.levelRange
        )
        if (!verdict.ok || !verdict.window) {
          opts.onEvent({ kind: 'reject', reason: verdict.reason ?? 'pre-quiet' })
          return
        }
        const f = extractFeatures(verdict.window, c.sampleRate)
        const r = classify(f, opts.profile)
        if (!r.ok) {
          opts.onEvent({ kind: 'reject', reason: r.reason })
          return
        }
        opts.onEvent({ kind: 'tap', zone: r.zone, distance: r.distance })
      },
      onError(message) {
        opts.onEvent({ kind: 'error', message })
      }
    })
    if (opts.signal?.aborted) {
      cap.stop()
      throw new Error('Tap startup was cancelled.')
    }
  } catch (e) {
    // stop() below is the listener's ONLY other release path, and a rejected capture never hands the
    // caller a session to call it on. Without this, every failed arm (mic denied, device busy) orphans
    // one more capturing keydown listener on window.
    window.removeEventListener('keydown', onKey, true)
    throw e
  }

  let stopped = false
  const stop = (): void => {
    if (stopped) return
    stopped = true
    window.removeEventListener('keydown', onKey, true)
    cap.stop()
  }
  cap.onRevoke(stop)
  return {
    setSensitivity: cap.setSensitivity,
    stop
  }
}
