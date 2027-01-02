import type { CaptureHealth } from './listen-capture-state'
import { watchTrackMute } from './track-mute-watch'
import { meetingAudioClient } from './meeting-audio-client'
import { readBridgedDeviceTier } from '@shared/perf-onboarding-compositor'

export type ListenSpeaker = 'them' | 'you'

export interface ListenMicCapture {
  stream: MediaStream
  track: MediaStreamTrack
  health: CaptureHealth
  release?: () => void | Promise<void>
}

export interface ListenAudioChannel {
  admissionEpoch: number
  ctx: AudioContext
  src: MediaStreamAudioSourceNode
  worklet: AudioWorkletNode
  stream: MediaStream
  gain?: GainNode
  limiter?: DynamicsCompressorNode
  brokerSpeech?: boolean
  micCapture?: ListenMicCapture
}

/** 'pause': the worklet hands over the words said so far and takes in nothing more until 'resume'. */
export function tellWorklet(channel: ListenAudioChannel | undefined, order: 'pause' | 'resume'): void {
  try {
    channel?.worklet.port.postMessage(order)
  } catch {
    /* a closed worklet port has nothing left to hand over */
  }
}

export interface ListenAudioChannelsHost {
  isAdmissionOpen(epoch: number): boolean
  isLive(): boolean
  isStopping(): boolean
  isPaused(): boolean
  isBrokerCapture(): boolean
  currentEpoch(): number
  startedAt(): number | undefined
  updateCaptureTrack(epoch: number, speaker: ListenSpeaker, captured: boolean): boolean
  publishMicCapture(epoch: number, mic: ListenMicCapture): void
  armNoSpeechWarning(epoch: number): void
  clearNoSpeechWarning(): void
  clearThemProbation(): void
  onThemChannelOpened(): void
  themHeard(): boolean
  themWatchdogDelay(): number
  onThemWatchdogExpired(): void
  onFlushAck(speaker: ListenSpeaker, requestId: string): void
  onAudio(speaker: ListenSpeaker, audio: Float32Array, partial: boolean, startedAt: number | undefined): void
  onThemWindow(): void
  onUnexpectedTrackEnd(speaker: ListenSpeaker, track: MediaStreamTrack, channel: ListenAudioChannel): void
  onContextState(speaker: ListenSpeaker, channel: ListenAudioChannel): void
  whisperWorkletUrl(): string
  cloudWorkletUrl(): string
  /** Direct cloud key path streams 100 ms frames. Broker capture stays on its own flag. */
  usesCloudFrames?(): boolean
}

export interface ListenAudioChannels {
  current: Partial<Record<ListenSpeaker, ListenAudioChannel>>
  open(speaker: ListenSpeaker, stream: MediaStream, epoch: number, micCapture?: ListenMicCapture): Promise<boolean>
  close(
    speaker: ListenSpeaker,
    expected?: ListenAudioChannel,
    options?: { retainStream?: boolean; retainCaptureState?: boolean }
  ): void
  armThemWatchdog(): void
  clearThemWatchdog(): void
}

interface PendingAudioOpen {
  admissionEpoch: number
  stream: MediaStream
  micCapture?: ListenMicCapture
  ctx?: AudioContext
  src?: MediaStreamAudioSourceNode
  worklet?: AudioWorkletNode
  gain?: GainNode | null
  limiter?: DynamicsCompressorNode | null
  cancelled: boolean
  released: boolean
  cancelledWait: Promise<void>
  cancelWait(): void
}

type AudioContextFactory = new (options?: AudioContextOptions) => AudioContext

/**
 * Request 16 kHz, then the device rate. Windows throws NotSupportedError for the request on some
 * hands-free and communications endpoints. The worklet resamples whatever rate comes back.
 */
const FRAME_SPOOL_SAMPLES = 32_000

interface FrameSpool {
  buf: Int16Array
  at: number
}

function createFrameSpool(): FrameSpool {
  return { buf: new Int16Array(FRAME_SPOOL_SAMPLES), at: 0 }
}

/** Same int16 packing as the on-device worklet spool, so a full chunk is 2 s at 16 kHz. */
function appendFrameSpool(spool: FrameSpool, audio: Float32Array, emit: (pcm: Int16Array) => void): void {
  for (let i = 0; i < audio.length; i++) {
    const sample = audio[i]
    const clamped = sample > 1 ? 1 : sample < -1 ? -1 : sample
    spool.buf[spool.at++] = Math.max(-32768, Math.min(32767, Math.round(clamped * 32767)))
    if (spool.at < FRAME_SPOOL_SAMPLES) continue
    emit(spool.buf)
    spool.buf = new Int16Array(FRAME_SPOOL_SAMPLES)
    spool.at = 0
  }
}

function flushFrameSpool(spool: FrameSpool, emit: (pcm: Int16Array) => void): void {
  if (spool.at === 0) return
  emit(spool.buf.subarray(0, spool.at).slice())
  spool.at = 0
}

/** Matches the worklet EMIT_RMS floor: a silent cloud frame must not count as heard speech. */
export function frameIsAudible(audio: Float32Array): boolean {
  if (audio.length === 0) return false
  let sum = 0
  for (let i = 0; i < audio.length; i++) sum += audio[i] * audio[i]
  return Math.sqrt(sum / audio.length) >= 0.005
}

export function openCaptureAudioContext(Factory: AudioContextFactory = AudioContext): AudioContext {
  try {
    return new Factory({ sampleRate: 16_000 })
  } catch {
    return new Factory()
  }
}

/** Owns one Web Audio channel per speaker and serializes replacement opens for that speaker. */
export function createListenAudioChannels(
  host: () => ListenAudioChannelsHost,
  current: ListenAudioChannels['current'] = {}
): ListenAudioChannels {
  const openSequence: Partial<Record<ListenSpeaker, Promise<unknown>>> = {}
  const pendingOpen: Partial<Record<ListenSpeaker, Set<PendingAudioOpen>>> = {}
  let themWatchdog: ReturnType<typeof setTimeout> | null = null

  const rememberPending = (speaker: ListenSpeaker, pending: PendingAudioOpen): void => {
    const entries = pendingOpen[speaker] ?? new Set<PendingAudioOpen>()
    entries.add(pending)
    pendingOpen[speaker] = entries
  }

  const forgetPending = (speaker: ListenSpeaker, pending: PendingAudioOpen): void => {
    const entries = pendingOpen[speaker]
    entries?.delete(pending)
    if (entries?.size === 0) delete pendingOpen[speaker]
  }

  const releasePending = (speaker: ListenSpeaker, pending: PendingAudioOpen, notifyCancellation = true): void => {
    pending.cancelled = true
    if (notifyCancellation) pending.cancelWait()
    forgetPending(speaker, pending)
    if (pending.released) return
    pending.released = true
    const tracks = pending.stream.getTracks()
    tracks.forEach((track) => (track.onended = track.onmute = track.onunmute = null))
    if (pending.micCapture?.release) void pending.micCapture.release()
    else tracks.forEach((track) => track.stop())
    try {
      pending.worklet?.port.close()
      pending.worklet?.disconnect()
    } catch {
      /* continue releasing the remaining nodes */
    }
    try {
      pending.limiter?.disconnect()
      pending.gain?.disconnect()
      pending.src?.disconnect()
    } catch {
      /* continue closing the context */
    }
    if (pending.ctx) {
      pending.ctx.onstatechange = null
      void pending.ctx.close().catch(() => {})
    }
  }

  const clearThemWatchdog = (): void => {
    if (themWatchdog) clearTimeout(themWatchdog)
    themWatchdog = null
  }

  const armThemWatchdog = (): void => {
    clearThemWatchdog()
    const deps = host()
    if (deps.themHeard()) return
    const epoch = deps.currentEpoch()
    themWatchdog = setTimeout(() => {
      themWatchdog = null
      const latest = host()
      if (latest.isAdmissionOpen(epoch) && !latest.isPaused() && current.them) latest.onThemWatchdogExpired()
    }, deps.themWatchdogDelay())
  }

  const close = (
    speaker: ListenSpeaker,
    expected?: ListenAudioChannel,
    options: { retainStream?: boolean; retainCaptureState?: boolean } = {},
    cancelPending = true
  ): void => {
    const channel = current[speaker]
    if (expected && channel !== expected) return
    if (cancelPending) {
      for (const pending of pendingOpen[speaker] ?? []) releasePending(speaker, pending)
      openSequence[speaker] = Promise.resolve()
    }
    if (!channel) return
    delete current[speaker]
    if (speaker === 'them') {
      clearThemWatchdog()
      try {
        host().clearThemProbation()
      } catch {
        /* continue releasing channel resources */
      }
    }
    if (speaker === 'you') {
      try {
        host().clearNoSpeechWarning()
      } catch {
        /* continue releasing channel resources */
      }
    }
    if (!options.retainStream) {
      channel.stream.getTracks().forEach((track) => {
        track.onended = track.onmute = track.onunmute = null
      })
    }
    try {
      channel.worklet.port.onmessage = null
      channel.worklet.port.close()
      channel.worklet.disconnect()
    } catch {
      /* continue disconnecting the remaining nodes */
    }
    try {
      channel.gain?.disconnect()
      channel.limiter?.disconnect()
      channel.src.disconnect()
    } catch {
      /* continue releasing stream and context */
    }
    if (!options.retainStream) {
      if (channel.micCapture?.release) void channel.micCapture.release()
      else channel.stream.getTracks().forEach((track) => track.stop())
    }
    void channel.ctx.close().catch(() => {})
    if (!options.retainCaptureState) {
      try {
        host().updateCaptureTrack(channel.admissionEpoch, speaker, false)
      } catch {
        /* resource ownership has still been released */
      }
    }
  }

  const openNow = async (
    speaker: ListenSpeaker,
    pending: PendingAudioOpen,
    micCapture?: ListenMicCapture
  ): Promise<boolean> => {
    const { stream, admissionEpoch } = pending
    let deps = host()
    if (pending.cancelled || !deps.isAdmissionOpen(admissionEpoch)) {
      releasePending(speaker, pending)
      return false
    }
    const channelStartedAt = deps.startedAt()
    const brokerCapture = deps.isBrokerCapture()
    const frameCapture = brokerCapture || deps.usesCloudFrames?.() === true
    close(speaker, undefined, {}, false)
    let ctx: AudioContext | undefined
    let src: MediaStreamAudioSourceNode | undefined
    let gain: GainNode | null = null
    let limiter: DynamicsCompressorNode | null = null
    let channel: ListenAudioChannel | undefined
    try {
      // Temporary meeting audio (Settings > Privacy): the on-device worklet only, and only when main agrees.
      const spoolReady =
        !brokerCapture && channelStartedAt !== undefined ? meetingAudioClient.begin(channelStartedAt) : false
      ctx = openCaptureAudioContext()
      const context = ctx
      pending.ctx = context
      src = context.createMediaStreamSource(stream)
      pending.src = src
      const source = src
      if (brokerCapture) await ctx.suspend()
      await context.audioWorklet.addModule(frameCapture ? deps.cloudWorkletUrl() : deps.whisperWorkletUrl())
      const spool = spoolReady === false ? false : await spoolReady // no extra tick on the cloud path
      deps = host()
      if (pending.cancelled || !pendingOpen[speaker]?.has(pending) || !deps.isAdmissionOpen(admissionEpoch)) {
        releasePending(speaker, pending)
        return false
      }
      const processor = new AudioWorkletNode(context, frameCapture ? 'cloud-capture-worklet' : 'whisper-worklet', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers',
        processorOptions: {
          sourceSampleRate: context.sampleRate,
          // Never the microphone: after the user's own voice, the far end's echo must stay too quiet to transcribe.
          ...(speaker === 'them' ? { followQuieter: true } : {}),
          ...(spool ? { spool: true } : {}),
          ...(readBridgedDeviceTier() === 'ultra-low-end' ? { skipPartials: true } : {})
        }
      })
      pending.worklet = processor
      gain = speaker === 'them' ? context.createGain() : null
      pending.gain = gain
      if (gain) gain.gain.value = 1.0 // level is the worklet's automatic gain now (it lifts quiet speech, never noise)
      limiter = gain ? context.createDynamicsCompressor() : null
      pending.limiter = limiter
      if (limiter) {
        limiter.threshold.value = -6
        limiter.knee.value = 6
        limiter.ratio.value = 20
        limiter.attack.value = 0.001
        limiter.release.value = 0.1
      }

      const frameSpool = spool === true && frameCapture && !brokerCapture ? createFrameSpool() : null
      const emitSpool = (pcm: Int16Array): void => {
        if (channelStartedAt !== undefined) meetingAudioClient.push(channelStartedAt, speaker, pcm)
      }

      if (!brokerCapture) {
        processor.port.onmessage = (event: MessageEvent): void => {
          if (admissionEpoch !== host().currentEpoch()) return
          const data = event.data as {
            type?: string
            requestId?: string
            audio?: Float32Array
            sampleRate?: number
            partial?: boolean
            pcm?: Int16Array
          }
          if (data.type === 'spool' && data.pcm instanceof Int16Array && channelStartedAt !== undefined) {
            meetingAudioClient.push(channelStartedAt, speaker, data.pcm)
            return
          }
          if (data.type === 'flush-ack' && typeof data.requestId === 'string') {
            if (frameSpool) flushFrameSpool(frameSpool, emitSpool)
            host().onFlushAck(speaker, data.requestId)
            return
          }
          if (!data.audio || data.sampleRate !== 16000) return
          if (frameSpool && data.type === 'pcm-frame') appendFrameSpool(frameSpool, data.audio, emitSpool)
          const legacyWindow = data.type !== 'pcm-frame'
          if (speaker === 'them' && (legacyWindow || frameIsAudible(data.audio))) {
            clearThemWatchdog()
            host().onThemWindow()
          }
          host().onAudio(speaker, data.audio, !!data.partial, channelStartedAt)
        }
      }

      channel = {
        admissionEpoch,
        ctx: context,
        src: source,
        worklet: processor,
        stream,
        gain: gain ?? undefined,
        limiter: limiter ?? undefined,
        brokerSpeech: brokerCapture,
        micCapture
      }
      forgetPending(speaker, pending)
      current[speaker] = channel
      if (!host().updateCaptureTrack(admissionEpoch, speaker, true)) {
        close(speaker, channel)
        return false
      }
      if (speaker === 'you' && micCapture) {
        host().publishMicCapture(admissionEpoch, micCapture)
        if (!brokerCapture) host().armNoSpeechWarning(admissionEpoch)
      }
      if (gain && limiter) {
        source.connect(gain)
        gain.connect(limiter)
        limiter.connect(processor)
      } else {
        source.connect(processor)
      }
      processor.connect(context.destination)
      if (host().isPaused()) {
        if (!brokerCapture) tellWorklet(channel, 'pause')
        void context.suspend().catch(() => {})
      } else if (!brokerCapture && context.state === 'suspended') void context.resume().catch(() => {})

      stream.getAudioTracks().forEach((track) => {
        track.onended = (): void => {
          const latest = host()
          if (!latest.isLive() || latest.isStopping() || current[speaker] !== channel) return
          // A paused mic stays registered until Resume. An ended track or a mute past the grace both wait there.
          if (speaker === 'you' && latest.isPaused() && (track.readyState === 'ended' || track.muted)) return
          latest.onUnexpectedTrackEnd(speaker, track, channel!)
        }
        // A mic that stays muted past the grace period is treated like a lost track: re-acquire it.
        if (speaker === 'you' && !brokerCapture) watchTrackMute(track, () => track.onended?.(new Event('ended')))
      })
      context.onstatechange = (): void => {
        const latest = host()
        if (
          latest.isLive() &&
          !latest.isStopping() &&
          !latest.isPaused() &&
          !channel!.brokerSpeech &&
          current[speaker] === channel &&
          context.state === 'suspended'
        )
          latest.onContextState(speaker, channel!)
      }
      if (speaker === 'them' && !brokerCapture) {
        host().onThemChannelOpened()
        armThemWatchdog()
      }
      return true
    } catch (error) {
      const cancelled = pending.cancelled
      if (channel && current[speaker] === channel) {
        close(speaker, channel)
      } else {
        // Error cleanup must preserve run's rejection rather than win the outer cancellation race.
        releasePending(speaker, pending, false)
      }
      if (cancelled) return false
      throw error
    }
  }

  const open = (
    speaker: ListenSpeaker,
    stream: MediaStream,
    epoch: number,
    micCapture?: ListenMicCapture
  ): Promise<boolean> => {
    const previous = openSequence[speaker] ?? Promise.resolve()
    let cancelWait!: () => void
    const cancelledWait = new Promise<void>((resolve) => (cancelWait = resolve))
    const pending: PendingAudioOpen = {
      admissionEpoch: epoch,
      stream,
      micCapture,
      cancelled: false,
      released: false,
      cancelledWait,
      cancelWait
    }
    rememberPending(speaker, pending)
    const run = previous.catch(() => {}).then(() => (pending.cancelled ? false : openNow(speaker, pending, micCapture)))
    openSequence[speaker] = run.catch(() => {})
    return Promise.race([run, cancelledWait.then(() => false)])
  }

  return { current, open, close, armThemWatchdog, clearThemWatchdog }
}

/** Soft audible chime generated in-browser (no asset file). */
export function playListenChime(): void {
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(523.25, ctx.currentTime) // C5
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.08)
    gain.gain.setValueAtTime(0.0001, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(ctx.currentTime)
    osc.stop(ctx.currentTime + 0.28)
    setTimeout(() => void ctx.close(), 350)
  } catch {
    /* ignore */
  }
}

export type BrokerRetainedCapture = { stream: MediaStream; micCapture?: ListenMicCapture }

export function releaseBrokerRetainedCapture(capture: BrokerRetainedCapture | undefined): void {
  if (!capture) return
  if (capture.micCapture?.release) void capture.micCapture.release()
  else capture.stream.getTracks().forEach((track) => track.stop())
}
