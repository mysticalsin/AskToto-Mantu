import type { ListenAudioChannel, ListenMicCapture, ListenSpeaker } from './listen-audio-channels'
import type { ScreenDiagnosis } from '@shared/screen-permission'
import { sysRetryDelayMs } from './loopback-retry'
import { captureHealthForTrack, micSelectionOutcome } from './listen-capture-state'
import { isWindows } from './keys'
import { acquireMeetingMic } from './input-mic-admission'

/** What the 'them' (system-loopback) side must do when the OS reports an audio-device change. */
export type ThemDeviceAction = 'ignore' | 'watch' | 'recover' | 'recycle'

export function failBrokerCaptureRecovery(
  transport: string | undefined,
  captureId: string | null,
  side: 'microphone' | 'system',
  failCapture: (message: string, options?: { cloudCaptureId?: string }) => void
): boolean {
  if (transport !== 'broker-v1') return false
  const source = side === 'microphone' ? 'microphone' : 'system-audio'
  failCapture(`Cloud speech stopped because its ${source} source could not be recovered.`, {
    cloudCaptureId: captureId ?? undefined
  })
  return true
}

/**
 * Exported for unit testing — the pure decision behind the 'them'-side silent-death recovery (see
 * armThemProbation and the devicechange effect in useListen). Called twice per device change: with
 * `sawWindow: null` when the change is debounced, then with the observed boolean when the probation
 * window expires. A device change that kills the loopback leaves the track in readyState 'live' and fires
 * no 'ended' event, so a still-registered channel is only trustworthy once it has emitted a window SINCE
 * the change — the previous session-long "we heard them once" latch could never notice the death.
 *
 * `hasDeathEvidence` (read only on the expiry call, when sawWindow is a boolean) is the MQA-109 guard: an
 * absent window during probation is NOT proof of death for a channel that was ALREADY confirmed healthy.
 * An unrelated device blip during a normal quiet stretch (you talking, the remote briefly silent) emits no
 * window while the loopback stays perfectly alive; recycling it there tears down a working capture —
 * exactly what armThemProbation's own contract says must never happen. So an already-healthy channel is
 * recycled ONLY with positive evidence its tracks actually died; a channel that never proved itself keeps
 * the original prove-or-die probation. Defaults to true so the debounce call (which returns 'watch' before
 * ever reading it) and any legacy three-arg caller keep the historical behaviour.
 */
export function themDeviceChangeAction(
  wantsSystem: boolean,
  hasThemChannel: boolean,
  sawWindow: boolean | null,
  hasDeathEvidence = true
): ThemDeviceAction {
  if (!wantsSystem) return 'ignore' // mic-only session — there is no loopback to keep alive
  if (!hasThemChannel) return 'recover' // nothing to wait on (start-time failure, or a channel already closed)
  if (sawWindow === null) return 'watch' // registered channel — let it prove itself before tearing it down
  if (sawWindow) return 'ignore' // proved itself again — no gratuitous teardown on a device blip
  return hasDeathEvidence ? 'recycle' : 'ignore' // MQA-109: quiet ≠ dead for an already-healthy channel
}

/**
 * Exported for unit testing — positive death evidence for an already-healthy 'them' channel (MQA-109).
 * The device-change probation recycles a confirmed-healthy loopback only when its audio actually died, not
 * merely because it went quiet: every remaining audio track has ended, or its source went muted (an empty
 * list means the channel is already gone, which also counts as dead so recovery still fires). Only AUDIO
 * tracks are passed in — the macOS/Windows loopback stream carries a 1fps video track that stays live and
 * would otherwise mask a dead audio track.
 */
export function themTracksLookDead(tracks: { readyState: string; muted: boolean }[]): boolean {
  if (tracks.length === 0) return true
  return tracks.every((t) => t.readyState === 'ended' || t.muted)
}

/**
 * Resume reopens the microphone when its channel is gone, or no audio track is still live and unmuted.
 * A live unmuted track stays warm across a plug that did not end it. A mute with no ended event still
 * needs a new capture: the pause path does not re-acquire, so Resume is the only recovery.
 */
export function pausedMicNeedsRecovery(tracks: readonly { readyState: string; muted?: boolean }[] | null): boolean {
  if (!tracks) return true
  return !tracks.some((track) => track.readyState === 'live' && track.muted !== true)
}

/**
 * Acquire the microphone, honouring a chosen deviceId when one is set. If that specific device has gone
 * away (e.g. AirPods disconnected), fall back to the system default so a meeting never loses its mic over
 * a device that vanished. Empty deviceId means "follow the system default" from the start.
 */
type MicCapture = ListenMicCapture

/**
 * Exact channelCount, echoCancellation and noiseSuppression are mandatory constraints. Windows
 * stereo headsets and hands-free radios reject that request with OverconstrainedError, so the
 * meeting never opens a microphone. Windows asks for mono and processing as a preference.
 * macOS keeps the exact request: Core Audio honours it, and the contract test pins it.
 */
export function meetingMicTrackConstraints(windows: boolean): MediaTrackConstraints {
  if (!windows) return { channelCount: 1, echoCancellation: true, noiseSuppression: true }
  return {
    channelCount: { ideal: 1 },
    echoCancellation: { ideal: true },
    noiseSuppression: { ideal: true }
  }
}

const TRANSIENT_MEETING_STARTUP_MSG = 'Meeting microphone admission ended during capture startup.'
const STARTUP_DEVICE_SETTLE_MS = 120

function isTransientMeetingStartupError(error: unknown): boolean {
  return error instanceof Error && error.message === TRANSIENT_MEETING_STARTUP_MSG
}

function isMicPermissionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = 'name' in error && typeof error.name === 'string' ? error.name : ''
  return name === 'NotAllowedError' || name === 'PermissionDeniedError'
}

async function waitSettle(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function acquireMeetingMicWithStartupRetry(
  constraints: MediaStreamConstraints,
  meetingStartedAt: number,
  signal?: AbortSignal
): Promise<Awaited<ReturnType<typeof acquireMeetingMic>>> {
  try {
    return await acquireMeetingMic(constraints, meetingStartedAt, signal)
  } catch (err) {
    // Accepting the OS microphone prompt or switching AirPods/Bluetooth from A2DP to HFP fires
    // `devicechange` mid-getUserMedia, causing acquireMeetingMic to release the startup grant.
    // Wait briefly for the device graph to settle and retry once before declaring mic unavailable.
    if (signal?.aborted || !isTransientMeetingStartupError(err)) throw err
    await waitSettle(STARTUP_DEVICE_SETTLE_MS, signal)
    if (signal?.aborted) throw err
    return await acquireMeetingMic(constraints, meetingStartedAt, signal)
  }
}

export async function acquireMic(
  deviceId: string,
  meetingStartedAt?: number,
  signal?: AbortSignal
): Promise<MicCapture> {
  if (!meetingStartedAt) throw new Error('Meeting microphone admission requires an accepted meeting identity.')
  const base = meetingMicTrackConstraints(isWindows)
  let admitted: Awaited<ReturnType<typeof acquireMeetingMic>>
  let usedFallback = false
  let lastErr: unknown = null
  if (deviceId) {
    try {
      admitted = await acquireMeetingMicWithStartupRetry(
        { audio: { ...base, deviceId: { exact: deviceId } } },
        meetingStartedAt,
        signal
      )
    } catch (err) {
      if (signal?.aborted) throw err
      lastErr = err
      try {
        admitted = await acquireMeetingMicWithStartupRetry({ audio: base }, meetingStartedAt, signal)
        usedFallback = true
      } catch (fallbackErr) {
        if (signal?.aborted) throw fallbackErr
        lastErr = fallbackErr
        // Final contingency: relaxed `{ audio: true }` for USB/Bluetooth/aggregate mics that reject
        // channelCount/AEC/NS constraints, plus a single macOS OS-permission ask if NotAllowedError.
        if (
          isMicPermissionError(lastErr) &&
          typeof window !== 'undefined' &&
          typeof window.toto?.requestPermissionsUpfront === 'function'
        ) {
          await window.toto.requestPermissionsUpfront('microphone').catch(() => null)
          if (signal?.aborted) throw lastErr
        }
        admitted = await acquireMeetingMicWithStartupRetry({ audio: true }, meetingStartedAt, signal)
        usedFallback = true
      }
    }
  } else {
    try {
      admitted = await acquireMeetingMicWithStartupRetry({ audio: base }, meetingStartedAt, signal)
    } catch (err) {
      if (signal?.aborted) throw err
      lastErr = err
      if (
        isMicPermissionError(lastErr) &&
        typeof window !== 'undefined' &&
        typeof window.toto?.requestPermissionsUpfront === 'function'
      ) {
        await window.toto.requestPermissionsUpfront('microphone').catch(() => null)
        if (signal?.aborted) throw lastErr
      }
      admitted = await acquireMeetingMicWithStartupRetry({ audio: true }, meetingStartedAt, signal)
    }
  }
  const { stream } = admitted
  let releasePromise: Promise<void> | null = null
  const release = (): Promise<void> => {
    releasePromise ??= admitted.release()
    return releasePromise
  }
  const track = stream.getAudioTracks()[0]
  if (!track) {
    await release()
    throw new Error('no microphone audio track')
  }
  return {
    stream,
    track,
    release,
    health: captureHealthForTrack(track, Boolean(deviceId), micSelectionOutcome(Boolean(deviceId), usedFallback))
  }
}

/**
 * MQA-267 — voice processing must be OFF on the loopback ('them') track, and it defaulted ON.
 *
 * Probed on real Windows hardware (the index.ts CAVEAT said this path was never validated): the granted
 * loopback track came back with echoCancellation:true, noiseSuppression:true, autoGainControl:true.
 * Echo cancellation's entire purpose is to subtract the far-end audio playing through the speakers —
 * which on a loopback capture IS the signal. With the mic channel open beside it, the AEC reference
 * lines up and the 'them' audio is partially or wholly cancelled before it ever reaches ASR. That is the
 * reported symptom exactly: the main speaker transcribes, the other person intermittently vanishes, and
 * the transcript breaks mid-conversation. Noise suppression and AGC compound it — both are tuned for a
 * mouth near a microphone, not for rendered playout, so they pump and gate clean far-end speech.
 *
 * The MIC keeps its processing (acquireMic above): AEC on the mic is what stops the speakers bleeding
 * the other person's words into the 'you' channel as duplicates. The asymmetry is the design.
 */
const LOOPBACK_AUDIO: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false
}

/** getDisplayMedia audio constraints are not reliably honored across Chromium versions, so the
 *  constraint is also applied to the LIVE track after the grant. applyConstraints on these three
 *  booleans works even where the initial request was ignored; a track that refuses is left as-is
 *  rather than failing the capture — degraded audio still beats no 'them' channel at all. */
async function stripLoopbackProcessing(sys: MediaStream): Promise<void> {
  for (const t of sys.getAudioTracks()) {
    try {
      await t.applyConstraints(LOOPBACK_AUDIO)
    } catch {
      /* keep the track — a processed 'them' is still better than none */
    }
  }
}

function loopbackRequest(withVideo: boolean): Promise<MediaStream> {
  return navigator.mediaDevices.getDisplayMedia(
    withVideo ? { video: { frameRate: 1 }, audio: LOOPBACK_AUDIO } : { audio: LOOPBACK_AUDIO }
  )
}

/** A resolved stream can still carry no usable audio (an ended track, or only video). */
function loopbackHasLiveAudio(stream: MediaStream): boolean {
  return stream.getAudioTracks().some((track) => track.readyState !== 'ended')
}

function stopMediaStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    try {
      track.stop()
    } catch {
      /* an ended track may throw; the video attempt still has to run */
    }
  }
}

/** How long one epoch may wait on getDisplayMedia before recovery is allowed to try again. */
export const LOOPBACK_ACQUIRE_TIMEOUT_MS = 15_000

/** The one way a loopback stream is acquired. Windows tries audio-only first so no genuine screen
 *  source is grabbed (and no OS/EDR screen-recording indicator fires) for what the user intended as
 *  system audio. A resolved audio-only stream with no live audio track is not success: its tracks
 *  are stopped and the 1fps video-bound request runs once. A throw from the audio-only request takes
 *  that same video path, and a second miss does not ask for the screen again. macOS must bind to a
 *  1fps ScreenCaptureKit video stream or the audio never starts.
 *  One acquire is in flight per listen epoch. A second caller joins that grant instead of starting
 *  another getDisplayMedia, which would cancel the first session. A call with no epoch stays on its
 *  own request so a self-test cannot take or stop the meeting stream. A grant that never settles is
 *  abandoned after LOOPBACK_ACQUIRE_TIMEOUT_MS so device-change recovery cannot wait for the rest
 *  of the meeting. The stream returned to Listen is not stopped; only an abandoned late stream is. */
type LoopbackFlight = { promise: Promise<MediaStream>; callers: number; pending: boolean }

const loopbackFlights = new Map<number, LoopbackFlight>()
const loopbackCallers = new WeakMap<Promise<MediaStream>, number>()

function loopbackStreamUsable(stream: MediaStream | null): boolean {
  return stream !== null && stream.getAudioTracks().some((track) => track.readyState !== 'ended')
}

async function requestLoopbackStream(): Promise<MediaStream> {
  let sys: MediaStream
  if (!isWindows) {
    sys = await loopbackRequest(true)
  } else {
    let usedVideo = false
    try {
      sys = await loopbackRequest(false)
    } catch {
      sys = await loopbackRequest(true)
      usedVideo = true
    }
    if (!loopbackHasLiveAudio(sys) && !usedVideo) {
      stopMediaStream(sys)
      sys = await loopbackRequest(true)
    }
  }
  await stripLoopbackProcessing(sys)
  return sys
}

function abandonLoopbackStream(stream: MediaStream): void {
  try {
    stopMediaStream(stream)
  } catch {
    /* callers already moved on; a late stream must not surface */
  }
}

/** Return the flight promise itself so recovery can see how many callers joined it. */
export function acquireLoopback(epoch?: number): Promise<MediaStream> {
  if (epoch === undefined) return requestLoopbackStream()
  const existing = loopbackFlights.get(epoch)
  if (existing?.pending) {
    existing.callers += 1
    return existing.promise
  }
  let release!: (stream: MediaStream) => void
  let fail!: (error: unknown) => void
  const promise = new Promise<MediaStream>((resolve, reject) => {
    release = resolve
    fail = reject
  })
  const flight: LoopbackFlight = { promise, callers: 1, pending: true }
  let settled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const finish = (settle: () => void): void => {
    if (settled) return
    settled = true
    if (timer) clearTimeout(timer)
    loopbackCallers.set(promise, flight.callers)
    flight.pending = false
    if (loopbackFlights.get(epoch) === flight) loopbackFlights.delete(epoch)
    settle()
  }
  timer = setTimeout(() => {
    finish(() => fail(new Error('system audio capture timed out')))
  }, LOOPBACK_ACQUIRE_TIMEOUT_MS)
  loopbackFlights.set(epoch, flight)
  void requestLoopbackStream().then(
    (stream) => {
      if (settled) {
        abandonLoopbackStream(stream)
        return
      }
      finish(() => release(stream))
    },
    (error: unknown) => {
      if (!settled) finish(() => fail(error))
    }
  )
  return promise
}

export interface ListenAudioRecoveryHost {
  currentEpoch(): number
  admissionOpen(epoch: number): boolean
  wantsSystemAudio(): boolean
  /**
   * Whether a device change may reconnect system audio. A mic-only far side stays quiet.
   * Defaults to wantsSystemAudio.
   */
  wantsSystemReconnect?(): boolean
  /** True while the session is live and unpaused and its source includes the microphone (D2-3). */
  wantsMic(): boolean
  micDeviceId(): string
  meetingStartedAt(): number | undefined
  acquireMic(deviceId: string, meetingStartedAt: number, signal?: AbortSignal): Promise<ListenMicCapture>
  captureSignal?(): AbortSignal | undefined
  acquireLoopback(epoch?: number): Promise<MediaStream>
  armAudio(armed: boolean): Promise<boolean>
  openChannel(speaker: ListenSpeaker, stream: MediaStream, epoch: number, mic?: ListenMicCapture): Promise<boolean>
  hasChannel(speaker: ListenSpeaker): boolean
  stopStream(stream: MediaStream): void
  publishMicRecoveryFailure(epoch: number): void
  micRecoverySucceeded(): void
  micRecoveryFailed(): void
  /** The retry budget is spent; the banner must stop promising automatic reconnection. */
  micRecoveryExhausted(): void
  systemRecoverySucceeded(): void
  systemRecoveryFailed(): void
  isLive(): boolean
  isStopping(): boolean
  isPaused(): boolean
  isListening(): boolean
  scheduleThemProbation(callback: () => void, delayMs: number): void
  themChannel(): ListenAudioChannel | undefined
  themHeard(): boolean
  themWindowSeen(): boolean
  setThemWindowSeen(seen: boolean): void
  onThemProbationRecycle(): void
  themProbationDuration(): number
  themDeviceChangeAction(
    wantsSystem: boolean,
    hasSystemChannel: boolean,
    sawWindow?: boolean | null,
    hasDeathEvidence?: boolean
  ): 'ignore' | 'watch' | 'recover' | 'recycle'
  retireMicForRecovery(epoch: number): Promise<boolean>
  recoverMicNow(): void
  recoverSystemNow(): void
  setSystemPermissionNote(diagnosis?: ScreenDiagnosis | null): void
  getPermissions(): Promise<{
    screenRecording?: string
    screenDiagnosis?: ScreenDiagnosis | null
  }>
  deviceChangeTarget(): Pick<MediaDevices, 'addEventListener' | 'removeEventListener'>
  isWindows(): boolean
}

export interface ListenAudioRecovery {
  recoverMic(): Promise<void>
  recoverSystemAudio(): Promise<void>
  resetSystemRetry(): void
  armThemProbation(): void
  watchDeviceChanges(): () => void
  watchSystemPermission(): () => void
}

/** Total microphone acquisition attempts per loss (the first plus the backed-off retries). */
export const MIC_RECOVERY_MAX_ATTEMPTS = 4

/** A burst of device-change events collapses into one recovery this long after the last event. */
export const DEVICE_CHANGE_DEBOUNCE_MS = 250

const RETIRE_FLUSH_TIMEOUT_MS = 150
let retireRequest = 0

/**
 * Has the worklet hand over the audio it still buffers before its channel closes. Null when the port cannot
 * be observed, so the caller closes at once as before.
 */
export function flushCaptureChannel(channel: { worklet: { port: MessagePort } }): Promise<void> | null {
  const port = channel.worklet.port
  if (typeof port.addEventListener !== 'function') return null
  const requestId = `retire:${++retireRequest}`
  return new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      port.removeEventListener('message', onMessage)
      resolve()
    }
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as { type?: string; requestId?: string }
      if (data?.type === 'flush-ack' && data.requestId === requestId) done()
    }
    const timer = setTimeout(done, RETIRE_FLUSH_TIMEOUT_MS)
    port.addEventListener('message', onMessage)
    try {
      port.postMessage({ type: 'seal-and-flush', requestId })
    } catch {
      done()
    }
  })
}

/** Coordinates device recovery without owning capture policy or UI state. */
export function createListenAudioRecovery(host: () => ListenAudioRecoveryHost): ListenAudioRecovery {
  let micRecovering = false
  let micRecoveryQueued = false
  let systemRecovering = false
  let deviceChangeTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempts = 0
  let retryNextAt = 0
  let micAttempts = 0
  let micRetryTimer: ReturnType<typeof setTimeout> | null = null

  const clearMicRetry = (): void => {
    if (micRetryTimer) clearTimeout(micRetryTimer)
    micRetryTimer = null
  }

  const attemptMic = async (): Promise<void> => {
    const current = host()
    const epoch = current.currentEpoch()
    if (!current.admissionOpen(epoch) || current.isPaused() || micRecovering) return
    micRecovering = true
    try {
      const meetingStartedAt = host().meetingStartedAt()
      if (!meetingStartedAt) return
      // A dead channel still counts as present. Release it before acquire so a failed reopen can retry.
      if (host().hasChannel('you')) {
        const retired = await host().retireMicForRecovery(epoch)
        const after = host()
        if (!after.admissionOpen(epoch) || after.isPaused()) return
        if (!retired && after.hasChannel('you')) return
      }
      const mic = await host().acquireMic(host().micDeviceId(), meetingStartedAt, host().captureSignal?.())
      if (!host().admissionOpen(epoch) || host().isPaused()) {
        // The meeting already refused this capture. A release error must not look like a lost microphone.
        try {
          if (mic.release) await mic.release()
          else host().stopStream(mic.stream)
        } catch {
          /* the follow-up below reopens only if Resume still needs a mic */
        }
        return
      }
      const opened = await host().openChannel('you', mic.stream, epoch, mic)
      if (!opened || !host().admissionOpen(epoch)) {
        await mic.release?.()
        return
      }
      micAttempts = 0
      host().micRecoverySucceeded()
    } catch {
      if (!host().admissionOpen(epoch) || host().isPaused()) return
      host().publishMicRecoveryFailure(epoch)
      host().micRecoveryFailed()
      micAttempts += 1
      if (micAttempts >= MIC_RECOVERY_MAX_ATTEMPTS) {
        micAttempts = 0
        host().micRecoveryExhausted()
        return
      }
      // Bounded, epoch-fenced backoff (same curve as the system side). A stale timer, a new meeting, a
      // pause or a mic that is no longer wanted all end the retry chain instead of re-opening capture.
      clearMicRetry()
      micRetryTimer = setTimeout(
        () => {
          micRetryTimer = null
          const latest = host()
          if (!latest.admissionOpen(epoch) || latest.isPaused() || !latest.wantsMic() || latest.hasChannel('you'))
            return
          void attemptMic()
        },
        sysRetryDelayMs(micAttempts - 1)
      )
    } finally {
      micRecovering = false
      // Resume can call recoverMic while this attempt is still releasing a mic it refused because of Pause.
      // A return here would swallow the attempt's result, so the follow-up is only scheduled.
      const runQueued = micRecoveryQueued
      micRecoveryQueued = false
      const latest = host()
      if (
        runQueued &&
        latest.currentEpoch() === epoch &&
        latest.admissionOpen(epoch) &&
        !latest.isPaused() &&
        latest.wantsMic() &&
        !latest.hasChannel('you')
      ) {
        micAttempts = 0
        clearMicRetry()
        void attemptMic()
      }
    }
  }

  // Every externally triggered recovery (track end, device change) starts a fresh retry budget.
  const recoverMic = async (): Promise<void> => {
    if (micRecovering) {
      micRecoveryQueued = true
      return
    }
    micRecoveryQueued = false
    micAttempts = 0
    clearMicRetry()
    await attemptMic()
  }

  const recoverSystemAudio = async (): Promise<void> => {
    const current = host()
    const epoch = current.currentEpoch()
    const admitted = (): boolean => host().admissionOpen(epoch) && host().wantsSystemAudio()
    if (!admitted() || systemRecovering || host().hasChannel('them')) return
    systemRecovering = true
    try {
      const inFlight = loopbackFlights.get(epoch)
      if (inFlight?.pending) {
        const first = await inFlight.promise.then(
          (stream) => stream,
          () => null
        )
        if (!admitted() || host().hasChannel('them')) return
        // The owner of this grant opens a live stream. Another getDisplayMedia would cancel it.
        if (loopbackStreamUsable(first)) return
      }
      await host().armAudio(true)
      let acquired: Promise<MediaStream> | null = null
      let stream: MediaStream | null = null
      try {
        if (!admitted()) return
        acquired = host().acquireLoopback(epoch)
        stream = await acquired
      } finally {
        await host().armAudio(false)
      }
      if (!acquired || !stream) return
      // A joined caller owns this stream. Do not open or stop it here.
      if ((loopbackCallers.get(acquired) ?? 0) > 1) return
      const liveAudio = stream.getAudioTracks().filter((track) => track.readyState !== 'ended')
      if (!admitted() || !liveAudio.length) {
        host().stopStream(stream)
        return
      }
      if (!(await host().openChannel('them', stream, epoch)) || !admitted()) {
        host().stopStream(stream)
        return
      }
      retryAttempts = 0
      retryNextAt = 0
      host().systemRecoverySucceeded()
    } catch {
      if (admitted()) host().systemRecoveryFailed()
    } finally {
      systemRecovering = false
    }
  }

  const armThemProbation = (): void => {
    const deps = host()
    deps.setThemWindowSeen(false)
    const originEpoch = deps.currentEpoch()
    deps.scheduleThemProbation(() => {
      const latest = host()
      if (!latest.admissionOpen(originEpoch) || latest.isPaused() || !latest.isListening()) return
      const channel = latest.themChannel()
      const hasDeathEvidence = !latest.themHeard() || themTracksLookDead(channel?.stream.getAudioTracks() ?? [])
      const verdict = latest.themDeviceChangeAction(
        (latest.wantsSystemReconnect ?? latest.wantsSystemAudio)(),
        !!channel,
        latest.themWindowSeen(),
        hasDeathEvidence
      )
      if (verdict === 'recycle') latest.onThemProbationRecycle()
    }, deps.themProbationDuration())
  }

  const watchDeviceChanges = (): (() => void) => {
    const current = host()
    const target = current.deviceChangeTarget()
    const onDeviceChange = (): void => {
      const deps = host()
      if (!deps.isLive() || deps.isStopping()) return
      const originEpoch = deps.currentEpoch()
      if (deviceChangeTimer) clearTimeout(deviceChangeTimer)
      deviceChangeTimer = setTimeout(() => {
        deviceChangeTimer = null
        const latest = host()
        if (!latest.admissionOpen(originEpoch) || latest.isStopping()) return
        // A plug while paused must not drop the warm mic or open a replacement that lights the indicator.
        if (latest.hasChannel('you') && !latest.isPaused()) {
          void latest
            .retireMicForRecovery(originEpoch)
            .then((retired) => {
              const current = host()
              if (retired && current.admissionOpen(originEpoch) && !current.isPaused()) current.recoverMicNow()
            })
            .catch(() => {})
        } else if (!latest.isPaused() && latest.wantsMic() && !micRecovering) {
          // The mic channel was lost (a failed or exhausted recovery) and a device just changed: a headset
          // came back or an input was plugged in. Give recovery a fresh budget (D2-3).
          latest.recoverMicNow()
        }
        const action = latest.themDeviceChangeAction(
          (latest.wantsSystemReconnect ?? latest.wantsSystemAudio)(),
          latest.hasChannel('them'),
          null
        )
        if (action === 'watch') armThemProbation()
        else if (action === 'recover') {
          retryAttempts = 0
          retryNextAt = 0
          latest.recoverSystemNow()
        }
      }, DEVICE_CHANGE_DEBOUNCE_MS)
    }
    target.addEventListener('devicechange', onDeviceChange)
    return () => {
      target.removeEventListener('devicechange', onDeviceChange)
      if (deviceChangeTimer) clearTimeout(deviceChangeTimer)
      deviceChangeTimer = null
      clearMicRetry()
    }
  }

  const watchSystemPermission = (): (() => void) => {
    const current = host()
    if (!current.isListening() || !current.wantsSystemAudio()) return () => {}
    const interval = setInterval(() => {
      const deps = host()
      const originEpoch = deps.currentEpoch()
      if (!deps.admissionOpen(originEpoch) || !deps.wantsSystemAudio()) return
      if (deps.hasChannel('them') || systemRecovering) return
      if (deps.isWindows()) {
        const now = Date.now()
        if (now < retryNextAt) return
        retryNextAt = now + sysRetryDelayMs(retryAttempts++)
        deps.recoverSystemNow()
        return
      }
      void deps
        .getPermissions()
        .then((permissions) => {
          const latest = host()
          if (
            latest.admissionOpen(originEpoch) &&
            latest.wantsSystemAudio() &&
            permissions?.screenRecording === 'granted' &&
            !latest.hasChannel('them')
          ) {
            latest.recoverSystemNow()
          } else if (latest.admissionOpen(originEpoch) && !latest.hasChannel('them')) {
            latest.setSystemPermissionNote(permissions?.screenDiagnosis)
          }
        })
        .catch(() => {})
    }, 3000)
    return () => clearInterval(interval)
  }

  return {
    recoverMic,
    recoverSystemAudio,
    resetSystemRetry: () => {
      retryAttempts = 0
      retryNextAt = 0
    },
    armThemProbation,
    watchDeviceChanges,
    watchSystemPermission
  }
}
