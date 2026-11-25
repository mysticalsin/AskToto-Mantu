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
import { HUD_ARM_MS, HUD_FRAME_MAX_SAMPLES, hudLevel, type DictationHudEvent } from '@shared/dictation-hud'
import { DICTATION_HUD_WORKLET_NAME, DICTATION_HUD_WORKLET_SRC } from './worklet-src'
import { PreRollRing, failureForError } from './hud-model'

const CONSTRAINTS: MediaStreamConstraints = {
  audio: { autoGainControl: true, channelCount: 1, echoCancellation: true, noiseSuppression: true }
}

interface Graph {
  stream: MediaStream
  context: AudioContext
  node: AudioWorkletNode
  source: MediaStreamAudioSourceNode
  mute: GainNode
  track: MediaStreamTrack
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

  constructor(private readonly options: HudCaptureOptions) {}

  /**
   * The dictation key went down: start opening the microphone now, so the quarter second the key watcher waits before it
   * calls a hold overlaps the driver's own start-up. No turn exists yet and nothing is sent to main. A failure here is
   * silent: the turn that follows opens it again and reports its own failure.
   */
  arm(): void {
    if (this.#turn || this.#opens > 0) return
    if (this.#armed) {
      // Main says the press is still pending: renew the expiry, nothing else (the microphone is already opening or open).
      if (this.#armTimer) clearTimeout(this.#armTimer)
      this.#armTimer = setTimeout(() => this.disarm(), HUD_ARM_MS)
      return
    }
    this.#armed = true
    const seq = ++this.#armSeq
    this.#clearWarm()
    this.#armTimer = setTimeout(() => this.disarm(), HUD_ARM_MS)
    if (this.#graph && this.#alive(this.#graph)) return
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
    const warm = this.#graph !== null && this.#alive(this.#graph)
    try {
      const graph = warm ? (this.#graph as Graph) : await this.#acquire()
      if (generation !== this.#generation) {
        if (!this.#turn) this.#maybeRelease()
        return
      }
      void graph
      this.#turn = { id: turnId, sequence: 0, maxFrames: Math.ceil(((maxMs / 1000) * 16_000) / 1024) + 2 }
      this.options.send({ type: 'opened', turnId, warm })
      // A warm microphone hands over what it heard just before the key: the first syllable is not lost.
      for (const samples of this.#ring.drain((this.options.now ?? Date.now)())) this.#deliver(samples)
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
    }
  }

  /** Stop streaming, push out the tail, tell main how many frames it should have, and release (or park) the microphone. */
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

  async #build(): Promise<Graph> {
    const stream = await navigator.mediaDevices.getUserMedia(CONSTRAINTS)
    try {
      const track = stream.getAudioTracks()[0]
      if (!track) throw Object.assign(new Error('no audio track'), { name: 'NotFoundError' })
      const context = new AudioContext()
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
      return graph
    } catch (error) {
      for (const t of stream.getTracks()) t.stop()
      throw error
    }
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
      this.#ring.clear()
      this.#clearWarm()
      this.#warmTimer = setTimeout(() => this.#teardown(), this.#warmMs)
      return
    }
    this.#teardown()
  }

  #clearWarm(): void {
    if (this.#warmTimer) clearTimeout(this.#warmTimer)
    this.#warmTimer = null
  }

  #teardown(): void {
    this.#clearWarm()
    this.#ring.clear()
    const graph = this.#graph
    this.#graph = null
    if (!graph) return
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
