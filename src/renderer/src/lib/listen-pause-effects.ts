import type { MeetingPhase } from '@shared/meeting-phase'
import type { CloudSpeechController } from './cloud-speech-controller'
import {
  tellWorklet,
  type ListenAudioChannel,
  type ListenMicCapture,
  type ListenSpeaker
} from './listen-audio-channels'

const PAUSE_ACCEPT_MS = 8000
const PAUSE_DRAIN_CEILING_MS = 4000

function noteAudioContextError(action: 'suspend' | 'resume', state: string, error: unknown): void {
  if (action === 'suspend' && (state === 'suspended' || state === 'closed')) return
  if (action === 'resume' && (state === 'running' || state === 'closed')) return
  const name = error instanceof Error && error.name ? error.name : 'Error'
  console.warn(`[listen] pause ${action} failed:`, name)
}

function suspendChannels(channels: Partial<Record<ListenSpeaker, ListenAudioChannel>>): void {
  for (const channel of Object.values(channels)) {
    const ctx = channel?.ctx
    if (!ctx) continue
    void ctx.suspend().catch((error: unknown) => {
      noteAudioContextError('suspend', ctx.state, error)
    })
  }
}

/** Resume contexts that were suspended for a refused pause. A closed context is already finished. */
export function resumeListenChannels(channels: Partial<Record<ListenSpeaker, ListenAudioChannel>>): void {
  for (const channel of Object.values(channels)) {
    tellWorklet(channel, 'resume')
    const ctx = channel?.ctx
    if (!ctx) continue
    void ctx.resume().catch((error: unknown) => {
      noteAudioContextError('resume', ctx.state, error)
    })
  }
}

export interface ListenPauseEffectHost {
  epoch: number
  broker: boolean
  channels(): Partial<Record<ListenSpeaker, ListenAudioChannel>>
  queueEmpty(): boolean
  busy(): boolean
  paused(): boolean
  stillThisEpoch(epoch: number): boolean
  admissionOpen(epoch: number): boolean
  controller(): CloudSpeechController | null
  markFinalizing(active: boolean): void
  markBrokerComplete(done: boolean): void
  retain(speaker: ListenSpeaker, stream: MediaStream, micCapture: ListenMicCapture | undefined): void
  closeChannel(
    speaker: ListenSpeaker,
    channel: ListenAudioChannel,
    options: { retainStream: true; retainCaptureState: true }
  ): void
  releaseController(controller: CloudSpeechController | null): void
  fail(message: string): void
  setReady(ready: boolean): void
  dropTracks(epoch: number): void
  setLoadingFalse(): void
  armBrokerPause(operation: Promise<void>): void
  finishBrokerPause(operation: Promise<void>): void
  clearWarning(): void
  clearWatchdog(): void
}

/** Suspend local capture, or finish broker speech, only after pause is committed. */
export function beginListenPauseEffects(host: ListenPauseEffectHost): void {
  host.clearWarning()
  host.clearWatchdog()
  if (host.broker) {
    const epoch = host.epoch
    host.markFinalizing(true)
    host.markBrokerComplete(false)
    const controller = host.controller()
    const pauseOperation = (async (): Promise<void> => {
      let result: Awaited<ReturnType<CloudSpeechController['stop']>> | null = null
      try {
        if (controller) result = await controller.stop()
      } catch {
        result = null
      }
      if (!host.stillThisEpoch(epoch) || !host.admissionOpen(epoch)) return
      if (!result?.ok || !result.complete) {
        host.markFinalizing(false)
        host.fail('Cloud speech could not finish safely before Pause.')
        return
      }
      for (const speaker of ['you', 'them'] as const) {
        const channel = host.channels()[speaker]
        if (!channel) continue
        if (channel.stream.getAudioTracks().some((track) => track.readyState === 'ended')) {
          host.markFinalizing(false)
          host.fail('An audio source ended while cloud speech was paused.')
          return
        }
        host.retain(speaker, channel.stream, channel.micCapture)
        host.closeChannel(speaker, channel, { retainStream: true, retainCaptureState: true })
      }
      host.releaseController(controller)
      host.markBrokerComplete(true)
      host.setReady(false)
      host.dropTracks(epoch)
      host.markFinalizing(false)
      host.setLoadingFalse()
    })()
    host.armBrokerPause(pauseOperation)
    void pauseOperation.finally(() => host.finishBrokerPause(pauseOperation))
    return
  }
  for (const channel of Object.values(host.channels())) tellWorklet(channel, 'pause')
  const startedAt = Date.now()
  const waitThenSuspend = (): void => {
    if (!host.paused()) return
    const drained = host.queueEmpty() && !host.busy()
    if (drained || Date.now() - startedAt > PAUSE_DRAIN_CEILING_MS) {
      suspendChannels(host.channels())
      return
    }
    setTimeout(waitThenSuspend, 60)
  }
  setTimeout(waitThenSuspend, 80)
}

export interface ListenPauseRuntime {
  phase(): MeetingPhase
  admitted(): boolean
  live(): boolean
  paused(): boolean
  stopping(): boolean
  epoch(): number
  askPause(): Promise<boolean>
  commitPause(epoch: number): MeetingPhase
  resumeOpenChannels(): void
  beginEffects(epoch: number): void
}

export interface ListenPauseController {
  hold(): boolean
  clearHold(): void
  pause(): void
  afterCommit(previous: MeetingPhase, next: MeetingPhase, mainCapturing: boolean): void
}

function withTimeout(pending: Promise<boolean>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms)
    pending.then(
      (accepted) => {
        clearTimeout(timer)
        resolve(accepted)
      },
      () => {
        clearTimeout(timer)
        resolve(false)
      }
    )
  })
}

/** Commit pause only from capturing, and only after main accepts within PAUSE_ACCEPT_MS. */
export function createListenPauseController(runtime: () => ListenPauseRuntime): ListenPauseController {
  let hold = false
  let flight = false
  let attempt = 0
  let retryFromMain = false

  async function commit(fromMain: boolean): Promise<void> {
    if (flight) {
      if (fromMain) retryFromMain = true
      return
    }
    if (!hold || runtime().phase() !== 'capturing') return
    const epoch = runtime().epoch()
    const ticket = attempt
    flight = true
    let accepted = false
    try {
      accepted = await withTimeout(runtime().askPause(), PAUSE_ACCEPT_MS)
    } finally {
      flight = false
    }
    const queuedMain = retryFromMain
    retryFromMain = false
    const after = runtime()
    if (ticket !== attempt || after.epoch() !== epoch || !hold) return
    // Main can publish paused before this call resolves. Effects still have to run, once.
    if (after.phase() === 'paused') {
      after.beginEffects(epoch)
      hold = false
      return
    }
    if (after.phase() !== 'capturing') {
      if (after.phase() !== 'admitting') hold = false
      return
    }
    if (!accepted) {
      if (fromMain) {
        hold = false
        after.resumeOpenChannels()
      } else if (queuedMain) void commit(true)
      return
    }
    hold = false
    if (after.commitPause(epoch) === 'paused') runtime().beginEffects(epoch)
  }

  return {
    hold: () => hold,
    clearHold: () => {
      hold = false
      retryFromMain = false
    },
    pause: () => {
      const now = runtime()
      if (!now.admitted() || !now.live() || now.paused() || now.stopping()) return
      const phase = now.phase()
      if (phase !== 'admitting' && phase !== 'capturing') return
      if (flight) return
      hold = true
      attempt += 1
      if (phase === 'capturing') void commit(false)
    },
    afterCommit: (previous, next, mainCapturing) => {
      if (hold && next === 'paused' && !flight) {
        // Main accepted after the time limit and only published it: the pause is in force, so nothing may be taken in.
        hold = false
        runtime().beginEffects(runtime().epoch())
      }
      if (!hold || next !== 'capturing') return
      if (!mainCapturing && previous === 'capturing') return
      void commit(mainCapturing)
    }
  }
}
