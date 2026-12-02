import { PCM_16K_RESAMPLER_SRC } from '../lib/pcm-format'

/**
 * The dictation HUD's audio worklet. Unlike the command capture it never seals: it runs for as long as the microphone is
 * open and posts 1024-sample frames (64 ms) of 16 kHz mono audio, so the page can keep a short pre-roll while the
 * microphone is warm and start a turn without losing the first syllable. `flush` posts the partial frame at once (so
 * the tail of an utterance is not left behind in the worklet) and answers `flushed`.
 */
export const DICTATION_HUD_WORKLET_NAME = 'dictation-hud-worklet'

export const DICTATION_HUD_WORKLET_SRC = `
const SAMPLE_RATE = 16000
const FRAME_SAMPLES = 1024
const Pcm16kResampler = ${PCM_16K_RESAMPLER_SRC}
class DictationHudWorklet extends AudioWorkletProcessor {
  constructor() {
    super()
    this.resampler = new Pcm16kResampler(sampleRate, SAMPLE_RATE)
    this.converted = new Float32Array(8192)
    this.frame = new Float32Array(FRAME_SAMPLES)
    this.fill = 0
    this.port.onmessage = (event) => {
      if (event.data === 'flush') {
        this.emitFrame()
        this.port.postMessage({ type: 'flushed' })
      }
    }
  }
  emitFrame() {
    if (!this.fill) return
    const samples = this.frame.slice(0, this.fill)
    this.port.postMessage({ type: 'frame', samples }, [samples.buffer])
    this.fill = 0
  }
  process(inputs) {
    const input = inputs[0]
    if (!input || input.length !== 1 || !input[0] || !this.resampler.valid) return true
    const count = this.resampler.write(input[0], this.converted)
    for (let i = 0; i < count; i++) {
      this.frame[this.fill++] = this.converted[i]
      if (this.fill === FRAME_SAMPLES) this.emitFrame()
    }
    return true
  }
}
registerProcessor('${DICTATION_HUD_WORKLET_NAME}', DictationHudWorklet)
`
