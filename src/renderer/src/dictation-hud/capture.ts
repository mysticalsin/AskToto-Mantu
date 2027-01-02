/**
 * The HUD's microphone: opens it for a dictation turn, streams 16 kHz frames to main, keeps a short pre-roll while it
 * is warm, and lets it go when the turn (or the warm hold) is over.
 *
 * Opening the microphone is the slow part of a dictation (the driver can take a few hundred milliseconds), so the
 * person's first syllable can fall before it is live. Two things keep it: the audio graph runs the whole time the
 * microphone is open and a bounded pre-roll of the newest frames is handed to a turn that starts on a warm microphone;
 * and a cold start begins streaming from the first frame the graph produces. The microphone is open only while a turn
 * is live, plus the warm hold when the person opted into one.
 */
import {
  HUD_ARM_AUDIO_MS,
  HUD_ARM_MS,
  HUD_FRAME_MAX_SAMPLES,
  hudLevel,
  type DictationHudEvent
} from '@shared/dictation-hud'
import { DICTATION_HUD_WORKLET_NAME, DICTATION_HUD_WORKLET_SRC } from './worklet-src'
import { PreRollRing, failureForError } from './hud-model'

/** A burst of devicechange events settles into one check this long after the last event. */
export const DICTATION_DEVICE_SETTLE_MS = 250

/**
 * Exact processing is mandatory. Windows stereo and hands-free devices reject it with
 * OverconstrainedError, so dictation never opens. Windows asks for those as a preference.
 * macOS keeps the exact request.
 */
export function dictationMicTrackConstraints(windows: boolean): MediaTrackConstraints {
  if (windows) {
    return {
      autoGainControl: { ideal: true },
      channelCount: { ideal: 1 },
      echoCancellation: { ideal: true },
      noiseSuppression: { ideal: true }
    }
  }
  return { autoGainControl: true, channelCount: 1, echoCancellation: true, noiseSuppression: true }
}

/**
 * The constraints for the microphone chosen in Settings. It is found by label because this window has its own
 * device ids. Not chosen, not connected or not listable leaves the system default.
 */
async function chosenMicConstraints(
  windows: boolean,
  label: string,
  missing: () => void
): Promise<MediaTrackConstraints> {
  const base = dictationMicTrackConstraints(windows)
  try {
    const inputs = await navigator.mediaDevices.enumerateDevices()
    const mine = inputs.find((d) => d.kind === 'audioinput' && d.label === label)
    if (mine) return { ...base, deviceId: { ideal: mine.deviceId } }
    // Without any readable name there is nothing to compare, so nothing is claimed.
    if (inputs.some((d) => d.kind === 'audioinput' && d.label)) missing()
    return base
  } catch {
    return base
  }
}

function captureUsesWindows(): boolean {
  const platform = typeof navigator === 'undefined' ? undefined : navigator.platform
  return typeof platform === 'string' && platform.toLowerCase().includes('win')
}

export interface CaptureDeviceRole {
  deviceId?: string
  groupId?: string
}

/**
 * The warm microphone should be dropped. The opened device is gone, or neither the default nor the
 * communications role still names it. An empty report or an empty list stays: enumeration can fail,
 * and a track that never names itself must not be dropped on every devicechange.
 */
export function captureDeviceRoleStale(track: CaptureDeviceRole, inputs: readonly CaptureDeviceRole[]): boolean {
  const id = typeof track.deviceId === 'string' ? track.deviceId : ''
  const group = typeof track.groupId === 'string' ? track.groupId : ''
  if (!id && !group) return false
  const listed = inputs.filter((device) => device && typeof device.deviceId === 'string')
  if (listed.length === 0) return false
  if (id === 'default' || id === 'communications') {
    const role = listed.find((device) => device.deviceId === id)
    const roleGroup = typeof role?.groupId === 'string' ? role.groupId : ''
    if (!group || !roleGroup) return false
    return group !== roleGroup
  }
  const concrete = listed.filter((device) => device.deviceId !== 'default' && device.deviceId !== 'communications')
  const mine = concrete.find((device) => device.deviceId === id)
  if (id && !mine) return true
  const listedGroup = typeof mine?.groupId === 'string' ? mine.groupId : ''
  const mineGroup = listedGroup || group
  const roleGroups = new Set(
    listed
      .filter((device) => device.deviceId === 'default' || device.deviceId === 'communications')
      .map((device) => (typeof device.groupId === 'string' ? device.groupId : ''))
      .filter((value) => value.length > 0)
  )
  if (roleGroups.size === 0 || !mineGroup) return false
  return !roleGroups.has(mineGroup)
}

interface Graph {
  stream: MediaStream
  context: AudioContext
  node: AudioWorkletNode
  source: MediaStreamAudioSourceNode
  mute: GainNode
  track: MediaStreamTrack
  stopDeviceWatch?: () => void
}

interface LiveTurn {
  id: string
  sequence: number
  maxFrames: number
}

export interface HudCaptureOptions {
  send(event: DictationHudEvent): void
  /** The meter: one level (0..1) per frame while a turn is live. */
  onLevel(level: number): void
  /** The microphone chosen in Settings is not connected, so the default is used. Said once per choice. */
  onMicMissing?(): void
  now?(): number
}

let workletUrl: string | null = null
function moduleUrl(): string {
  if (!workletUrl) workletUrl = URL.createObjectURL(new Blob([DICTATION_HUD_WORKLET_SRC], { type: 'text/javascript' }))
  return workletUrl
}

export class HudCapture {
  #graph: Graph | null = null
  #opening: Promise<Graph> | null = null
  #turn: LiveTurn | null = null
  #ring = new PreRollRing()
  #warmTimer: ReturnType<typeof setTimeout> | null = null
  #warmMs = 0
  #micLabel = ''
  #missingSaid = ''
  #flushWaiter: (() => void) | null = null
  #generation = 0
  /**
   * An early arm (the key is down, the hold not yet confirmed) has started opening the microphone. It has its own
   * counter because `#generation` is also bumped by `open`, which must keep the microphone the arm was opening;
   * `#armSeq` moves only when an arm is ended (disarm, a turn taking it over, release), so a late open that finishes
   * after its arm ended can tell that nobody wants the microphone any more and close it.
   */
  #armed = false
  #armSeq = 0
  #armTimer: ReturnType<typeof setTimeout> | null = null
  /** `open` calls in flight: the microphone belongs to them, not to an arm that ended. */
  #opens = 0
  /** A seal that arrived while the microphone was still opening (the key was released very quickly). */
  #sealWhenOpen: string | null = null
  #deviceTimer: ReturnType<typeof setTimeout> | null = null
  /** A devicechange arrived while a turn was live. Recheck once the microphone is idle again. */
  #deviceDirty = false

  constructor(private readonly options: HudCaptureOptions) {}

  /** The microphone chosen in Settings, '' for the system default. A parked microphone of another choice is closed. */
  preferMic(label: string): void {
    if (label === this.#micLabel) return
    this.#micLabel = label
    if (this.#graph && !this.#deviceBusy() && !this.#armed) this.#teardown()
  }

  /**
   * The dictation key went down: start opening the microphone now, so the quarter second the key watcher
   * waits before it calls a hold overlaps the driver's own start-up. No turn exists yet and nothing is sent
   * to main. A failure here is silent: the turn that follows opens it again and reports its own failure.
   */
  arm(): void {
    if (this.#turn || this.#opens > 0) return
    if (this.#armed) {
      // The press is still pending: renew the expiry. The microphone is already opening or open.
      if (this.#armTimer) clearTimeout(this.#armTimer)
      this.#armTimer = setTimeout(() => this.disarm(), HUD_ARM_MS)
      return
    }
    this.#armed = true
    const seq = ++this.#armSeq
    this.#clearWarm()
    this.#ring.arm((this.options.now ?? Date.now)())
    this.#armTimer = setTimeout(() => this.disarm(), HUD_ARM_MS)
    if (this.#graph && this.#alive(this.#graph)) return
    this.#releaseStaleGraph()
    this.#acquire().then(
      () => {
        // The arm ended while the microphone was still opening: nobody asked for it, so let it go (or park it warm).
        if (seq !== this.#armSeq && this.#unclaimed()) this.#maybeRelease()
      },
      () => {
        if (seq === this.#armSeq) this.#endArm()
      }
    )
  }

  /** The press ended without a hold: close what `arm` opened (a warm hold keeps it, as after any turn). */
  disarm(): void {
    if (!this.#armed) return
    this.#ring.disarm()
    this.#armSeq += 1
    this.#endArm()
    if (this.#unclaimed()) this.#maybeRelease()
  }

  #endArm(): void {
    this.#armed = false
    if (this.#armTimer) clearTimeout(this.#armTimer)
    this.#armTimer = null
  }

  #unclaimed(): boolean {
    return this.#turn === null && !this.#armed && this.#opens === 0
  }

  async open(turnId: string, maxMs: number, warmMs: number): Promise<void> {
    this.#clearWarm()
    this.#warmMs = warmMs
    // The turn takes over whatever the arm opened.
    this.#armSeq += 1
    this.#endArm()
    this.#opens += 1
    const generation = ++this.#generation
    this.#releaseStaleGraph()
    const warm = this.#graph !== null && this.#alive(this.#graph)
    try {
      const graph = warm ? (this.#graph as Graph) : await this.#acquire()
      if (generation !== this.#generation) {
        if (!this.#turn) this.#maybeRelease()
        return
      }
      void graph
      const prerollFrames = Math.ceil(((HUD_ARM_AUDIO_MS / 1000) * 16_000) / 1024)
      const turnFrames = Math.ceil(((maxMs / 1000) * 16_000) / 1024) + prerollFrames + 2
      this.#turn = { id: turnId, sequence: 0, maxFrames: turnFrames }
      this.options.send({ type: 'opened', turnId, warm })
      // Speech from the key-down, not only the short warm pre-roll: the field can still be binding.
      const rolled = this.#ring.drain((this.options.now ?? Date.now)())
      this.#ring.disarm()
      for (const samples of rolled) this.#deliver(samples)
      if (this.#sealWhenOpen === turnId) {
        this.#sealWhenOpen = null
        await this.seal(turnId)
      }
    } catch (error) {
      if (generation !== this.#generation) return
      this.options.send({ type: 'failed', turnId, reason: failureForError(error) })
      this.#teardown()
    } finally {
      this.#opens -= 1
      const parked = this.#graph
      if (this.#deviceDirty && parked && !this.#deviceBusy()) void this.#settleDeviceChange(parked)
    }
  }

  /** Stop streaming, push the tail, tell main the frame count, and release or park the microphone. */
  async seal(turnId: string): Promise<void> {
    const turn = this.#turn
    if (!turn) {
      // The microphone is still opening: seal the moment it is live, so a quick tap still yields what it heard.
      if (this.#opening || this.#graph) this.#sealWhenOpen = turnId
      return
    }
    if (turn.id !== turnId) return
    await this.#flush()
    if (this.#turn !== turn) return
    this.#turn = null
    this.options.send({ type: 'sealed', turnId, frameCount: turn.sequence })
    this.#maybeRelease()
  }

  cancel(turnId: string): void {
    this.#sealWhenOpen = null
    this.#generation += 1
    if (this.#turn && this.#turn.id !== turnId) return
    this.#turn = null
    this.#maybeRelease()
  }

  /** Close the microphone now, whatever the warm hold says. */
  release(): void {
    this.#sealWhenOpen = null
    this.#armSeq += 1
    this.#endArm()
    this.#generation += 1
    this.#turn = null
    this.#warmMs = 0
    this.#teardown()
  }

  async #acquire(): Promise<Graph> {
    this.#opening ??= this.#build().finally(() => {
      this.#opening = null
    })
    return this.#opening
  }

  #releaseStaleGraph(): void {
    // A dead context must not keep the microphone. The key-down arm stays, so speech while the new one opens is kept.
    if (!this.#turn && this.#graph && !this.#alive(this.#graph)) this.#teardown(true)
  }

  #watchDevices(graph: Graph): void {
    const media = navigator.mediaDevices
    if (!media?.addEventListener || !media.removeEventListener) return
    const onChange = (): void => {
      if (this.#deviceTimer) clearTimeout(this.#deviceTimer)
      this.#deviceTimer = setTimeout(() => {
        this.#deviceTimer = null
        void this.#settleDeviceChange(graph)
      }, DICTATION_DEVICE_SETTLE_MS)
    }
    media.addEventListener('devicechange', onChange)
    graph.stopDeviceWatch = () => {
      media.removeEventListener('devicechange', onChange)
      if (this.#deviceTimer) clearTimeout(this.#deviceTimer)
      this.#deviceTimer = null
    }
  }

  async #settleDeviceChange(graph: Graph): Promise<void> {
    if (this.#graph !== graph) return
    if (this.#deviceBusy()) {
      this.#deviceDirty = true
      return
    }
    let inputs: CaptureDeviceRole[] = []
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      inputs = devices.filter((device) => device.kind === 'audioinput')
    } catch {
      this.#deviceDirty = false
      return
    }
    if (this.#graph !== graph) return
    if (this.#deviceBusy()) {
      this.#deviceDirty = true
      return
    }
    this.#deviceDirty = false
    const settings = graph.track.getSettings?.() ?? {}
    if (!captureDeviceRoleStale(settings, inputs)) return
    this.#teardown()
  }

  #deviceBusy(): boolean {
    return this.#turn !== null || this.#opens > 0 || this.#opening !== null
  }

  async #build(): Promise<Graph> {
    const stream = await navigator.mediaDevices.getUserMedia({
      // With no chosen microphone the request is made at once: the early arm counts on it.
      audio: this.#micLabel
        ? await chosenMicConstraints(captureUsesWindows(), this.#micLabel, () => this.#sayMissing())
        : dictationMicTrackConstraints(captureUsesWindows())
    })
    let context: AudioContext | null = null
    try {
      const track = stream.getAudioTracks()[0]
      if (!track) throw Object.assign(new Error('no audio track'), { name: 'NotFoundError' })
      context = new AudioContext()
      await context.resume()
      await context.audioWorklet.addModule(moduleUrl())
      const source = context.createMediaStreamSource(stream)
      const node = new AudioWorkletNode(context, DICTATION_HUD_WORKLET_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers'
      })
      const mute = context.createGain()
      mute.gain.value = 0
      node.port.onmessage = (event: MessageEvent) => this.#onMessage(event.data)
      source.connect(node)
      node.connect(mute)
      mute.connect(context.destination)
      const graph: Graph = { stream, context, node, source, mute, track }
      track.addEventListener('ended', () => this.#onTrackEnded(graph), { once: true })
      this.#graph = graph
      this.#watchDevices(graph)
      return graph
    } catch (error) {
      // A context that never became a graph is invisible to #teardown, so close it here.
      try {
        void context?.close().catch(() => undefined)
      } catch {
        /* a synchronous close must not keep the microphone or hide the build error */
      }
      for (const t of stream.getTracks()) t.stop()
      throw error
    }
  }

  #sayMissing(): void {
    if (this.#missingSaid === this.#micLabel) return
    this.#missingSaid = this.#micLabel
    this.options.onMicMissing?.()
  }

  #alive(graph: Graph): boolean {
    return graph.track.readyState === 'live' && graph.context.state === 'running'
  }

  #onMessage(data: unknown): void {
    const message = data as { type?: string; samples?: Float32Array }
    if (message.type === 'flushed') {
      const waiter = this.#flushWaiter
      this.#flushWaiter = null
      waiter?.()
      return
    }
    if (message.type !== 'frame' || !(message.samples instanceof Float32Array)) return
    if (!this.#turn) {
      this.#ring.push(message.samples, (this.options.now ?? Date.now)())
      return
    }
    this.#deliver(message.samples)
  }

  #deliver(samples: Float32Array): void {
    const turn = this.#turn
    if (!turn || samples.length === 0 || samples.length > HUD_FRAME_MAX_SAMPLES) return
    if (turn.sequence >= turn.maxFrames) return
    this.options.onLevel(hudLevel(samples))
    this.options.send({
      type: 'frame',
      turnId: turn.id,
      sequence: turn.sequence++,
      samples: samples as Float32Array<ArrayBuffer>
    })
  }

  #flush(): Promise<void> {
    const graph = this.#graph
    if (!graph) return Promise.resolve()
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(done, 250)
      this.#flushWaiter = done
      graph.node.port.postMessage('flush')
    })
  }

  #onTrackEnded(graph: Graph): void {
    if (this.#graph !== graph) return
    const turn = this.#turn
    this.#teardown()
    if (turn) {
      this.#turn = null
      this.options.send({ type: 'failed', turnId: turn.id, reason: 'lost' })
    }
  }

  #maybeRelease(): void {
    if (this.#warmMs > 0 && this.#graph && this.#alive(this.#graph)) {
      // open() drops the arm flag before the ring is drained. A cancel then must not leave the 3s window armed.
      this.#ring.disarm()
      this.#ring.clear()
      this.#clearWarm()
      this.#warmTimer = setTimeout(() => this.#teardown(), this.#warmMs)
      if (this.#deviceDirty) void this.#settleDeviceChange(this.#graph)
      return
    }
    this.#teardown()
  }

  #clearWarm(): void {
    if (this.#warmTimer) clearTimeout(this.#warmTimer)
    this.#warmTimer = null
  }

  #teardown(keepArm = false): void {
    this.#deviceDirty = false
    this.#clearWarm()
    if (!keepArm) this.#ring.disarm()
    this.#ring.clear()
    const graph = this.#graph
    this.#graph = null
    if (!graph) return
    graph.stopDeviceWatch?.()
    graph.node.port.onmessage = null
    try {
      graph.source.disconnect()
      graph.node.disconnect()
      graph.mute.disconnect()
    } catch {
      /* already disconnected */
    }
    for (const track of graph.stream.getTracks()) track.stop()
    void graph.context.close().catch(() => undefined)
  }
}
