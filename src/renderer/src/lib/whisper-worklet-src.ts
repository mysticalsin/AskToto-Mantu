/**
 * Inlined AudioWorklet processor source for live transcription, loaded at runtime via a Blob URL.
 *
 * Why a string + Blob instead of a separate worklet module loaded with `new URL(...)`: that pattern is
 * transpiled by the Vite dev server but is NOT emitted as a fetchable asset in the packaged Electron
 * build, so `audioWorklet.addModule()` failed in production with "The user aborted a request." and the
 * microphone never captured. A Blob URL works identically in dev and prod, and `blob:` is allowed by the
 * renderer CSP (`script-src`/`worker-src`).
 *
 * This is plain JS run on the audio rendering thread (no main-thread jank of the deprecated
 * ScriptProcessorNode). It buffers PCM and emits a window at END-OF-TURN (a short trailing silence after
 * speech) rather than on a fixed clock, so a spoken question reaches the model ~1s after the speaker stops
 * instead of whenever a 6s boundary happens to land — much lower turn-detection latency. A 6s hard cap
 * still force-emits during long monologues, and near-silent windows are dropped (ASR hallucinates on them),
 * as are steady non-speech windows — boosted loopback background (hold music, fans) that rides above the
 * VAD floor but has none of speech's syllabic envelope modulation (see isSpeechLikeWindow in ./vad).
 *
 * The endpoint decision (speech-onset hysteresis + transient rejection) is the `makeVad` factory from
 * ./vad — embedded here via `.toString()` so the unit-tested logic and the realtime logic are ONE source.
 */
import { makeVad, isSpeechLikeWindow, hasVoice } from './vad'
import { makeAgc } from './agc'
import { FIRST_PARTIAL_SAMPLES, OPENING_PARTIAL_SAMPLES } from '@shared/asr-latency'
import { PCM_16K_RESAMPLER_SRC } from './pcm-format'

export const WHISPER_WORKLET_SRC = `
const SAMPLE_RATE = 16000
const MAX_SAMPLES = SAMPLE_RATE * 6   // hard cap per window (long monologue → forced cut)
const PARTIAL_SAMPLES = ${FIRST_PARTIAL_SAMPLES} // first caption before the 6s cap (docs/asr/QUALITY.md)
const OPENING_PARTIAL_SAMPLES = ${OPENING_PARTIAL_SAMPLES} // the one partial of a skipPartials capture
const OPENING_PARTIAL_QUIET = SAMPLE_RATE / 5 // that one waits while the voice has been silent this long
const PARTIAL_RECHECK_SAMPLES = 800 // after a refused partial, wait one 50 ms speech-likeness frame
const EMIT_RMS = 0.005                // whole-window energy below this → drop (silence; ASR hallucinates on it)
const CUT_SEARCH = Math.round(SAMPLE_RATE * 1.5) // at the cap, look for the quietest spot in this much trailing audio
const CUT_WINDOW = SAMPLE_RATE / 10   // 100 ms analysis window for that search
const CUT_HOP = SAMPLE_RATE / 100     // 10 ms step
const MIN_TAIL = SAMPLE_RATE / 2      // a carried remainder shorter than 0.5 s is merged into the chunk instead
const PRE_ROLL_SAMPLES = Math.round(SAMPLE_RATE * 0.5)
// Keep 0.5 s of lead-in while idle so pauses never consume the 6 s cap.
const PRE_ROLL_COMPACT = PRE_ROLL_SAMPLES + Math.round(SAMPLE_RATE * 0.25)
const SPOOL_SAMPLES = SAMPLE_RATE * 2 // meeting-audio spool chunk (only when processorOptions.spool is set)
const makeVad = ${makeVad.toString()}
const makeAgc = ${makeAgc.toString()}
const isSpeechLikeWindow = ${isSpeechLikeWindow.toString()}
const hasVoice = ${hasVoice.toString()}
const Pcm16kResampler = ${PCM_16K_RESAMPLER_SRC}
class WhisperWorklet extends AudioWorkletProcessor {
  constructor(options) {
    super()
    // Pre-allocated window; each ~128-sample quantum copies in at \`fill\`. A per-instance VAD decides when
    // the turn has ended; we then emit one transferable copy — O(1) per quantum, zero steady-state alloc.
    this.buf = new Float32Array(MAX_SAMPLES)
    this.fill = 0
    this.partialSent = false
    this.partialHold = 0
    this.speechAt = -1
    this.sealed = false
    this.paused = false
    this.vad = makeVad()
    this.agc = makeAgc(options?.processorOptions?.followQuieter === true) // lifts quiet speech before the floors and the VAD see it
    this.spool = options?.processorOptions?.spool === true ? new Float32Array(SPOOL_SAMPLES) : null
    this.spoolFill = 0
    // Ultra-low-end devices skip the mid-utterance preview chunk: the final emit re-sends the whole turn,
    // so the partial would double Whisper work on a 2-core machine (spec 004 FR-009). The opening turn keeps
    // one, or the first words would wait for the end of a long sentence.
    this.skipPartials = options?.processorOptions?.skipPartials === true
    this.partialAt = this.skipPartials ? OPENING_PARTIAL_SAMPLES : PARTIAL_SAMPLES
    // The requested AudioContext rate is not guaranteed. Use the context's actual worklet rate and
    // reject a mismatched option rather than passing malformed PCM into the fixed 16 kHz pipeline.
    const requestedRate = options?.processorOptions?.sourceSampleRate
    this.sourceSampleRate = requestedRate === sampleRate ? requestedRate : sampleRate
    this.resampler = new Pcm16kResampler(this.sourceSampleRate, SAMPLE_RATE)
    // Normally one 128-sample Web Audio quantum, with a bounded maximum window buffer so supported
    // nonstandard offline/test blocks still convert without allocating on process().
    this.resampled = new Float32Array(MAX_SAMPLES)
    this.port.onmessage = (e) => {
      // Pause: hand over the words said so far and take in nothing more. The audio context can run for seconds
      // after this, and what is said then belongs neither in a line nor in the stored meeting audio.
      if (e.data === 'pause') {
        this.paused = true
        this.emit()
        this.flushSpool()
        return
      }
      if (e.data === 'resume') {
        this.paused = false
        return
      }
      if (e.data?.type === 'seal-and-flush' && typeof e.data.requestId === 'string') {
        // Seal first so process() can never append audio after this exact stop boundary. MessagePort
        // preserves sender order: any final audio emit is observed before its matching acknowledgement.
        this.sealed = true
        this.emit()
        this.flushSpool()
        this.port.postMessage({ type: 'flush-ack', requestId: e.data.requestId })
      }
    }
  }
  flushSpool() {
    const n = this.spoolFill
    if (!this.spool || n === 0) return
    this.spoolFill = 0
    const pcm = new Int16Array(n)
    for (let i = 0; i < n; i++) { const v = this.spool[i]; pcm[i] = Math.max(-32768, Math.min(32767, Math.round((v > 1 ? 1 : v < -1 ? -1 : v) * 32767))) }
    this.port.postMessage({ type: 'spool', pcm, sampleRate: SAMPLE_RATE }, [pcm.buffer])
  }
  keepable(n) {
    if (n === 0) return false
    let s = 0
    for (let i = 0; i < n; i++) { const v = this.buf[i]; s += v * v }
    const rms = Math.sqrt(s / n)
    if (rms < EMIT_RMS) return false
    if (!isSpeechLikeWindow(this.buf, n)) return false
    // A 0.2 s noise burst clears the held-run gate. Crossings are counted only above twice the window
    // RMS: a tone's peaks stay same-sign, noise flips. A steady tone never reaches that level.
    let loud = 0
    let cross = 0
    let prev = 0
    const loudAt = rms * 2
    for (let i = 0; i < n; i++) {
      const v = this.buf[i]
      if ((v < 0 ? -v : v) < loudAt) { prev = v; continue }
      if ((v >= 0 && prev < 0) || (v < 0 && prev >= 0)) cross++
      loud++
      prev = v
    }
    if (loud >= 800 && cross > loud * 0.25) return false
    return hasVoice(this.buf, n)
  }
  emitPartial() {
    if (this.partialSent || this.fill < this.partialAt || this.fill < this.partialHold) return
    // A turn that is dying away sends its final in a moment; a preview now would only make a weak PC decode it late.
    if (this.skipPartials && this.vad.quietFor() >= OPENING_PARTIAL_QUIET) return
    if (!this.keepable(this.fill)) {
      this.partialHold = this.fill + PARTIAL_RECHECK_SAMPLES
      return
    }
    this.partialSent = true
    if (this.skipPartials) this.partialAt = Infinity
    const chunk = this.buf.slice(0, this.fill)
    this.port.postMessage({ audio: chunk, sampleRate: SAMPLE_RATE, partial: true }, [chunk.buffer])
  }
  emit() {
    const n = this.fill
    const shown = this.partialSent
    this.fill = 0
    this.partialSent = false
    this.partialHold = 0
    this.speechAt = -1
    this.vad.reset()
    // A turn whose preview is on screen passed as speech: its final always follows, or those words would be lost.
    if (!shown && !this.keepable(n)) return
    if (this.skipPartials) this.partialAt = Infinity
    const chunk = this.buf.slice(0, n)
    this.port.postMessage({ audio: chunk, sampleRate: SAMPLE_RATE, partial: false }, [chunk.buffer])
  }
  // Hard cap reached: cut at the centre of the quietest 100 ms window in the last 1.5 s so a word is not
  // split mid-frame, carry the rest into the next window, and merge a sub-0.5 s remainder into this chunk.
  cutAtQuietest() {
    const end = this.fill
    let best = end
    let bestSum = Infinity
    let sum = 0
    const first = end - CUT_SEARCH
    for (let i = first; i < first + CUT_WINDOW; i++) sum += this.buf[i] * this.buf[i]
    for (let start = first; start + CUT_WINDOW <= end; start += CUT_HOP) {
      if (start > first) {
        for (let i = start - CUT_HOP; i < start; i++) sum -= this.buf[i] * this.buf[i]
        for (let i = start + CUT_WINDOW - CUT_HOP; i < start + CUT_WINDOW; i++) sum += this.buf[i] * this.buf[i]
      }
      if (sum <= bestSum + 1e-9) { bestSum = Math.min(sum, bestSum); best = start + CUT_WINDOW / 2 }
    }
    if (end - best < MIN_TAIL) best = end
    const tail = this.buf.slice(best, end)
    this.fill = best
    this.emit()
    this.buf.set(tail, 0)
    this.fill = tail.length
    // Re-seed VAD speech state from the carried tail so a sentence finishing shortly after the 6 s cap
    // still endpoints cleanly instead of stranding in the buffer until the next cap.
    let start = 0
    for (let p = 0; p < tail.length; p += 128) {
      const blockEnd = Math.min(tail.length, p + 128)
      let sq = 0
      for (let i = p; i < blockEnd; i++) sq += tail[i] * tail[i]
      const had = this.vad.hasSpeech()
      const ended = this.vad.step(Math.sqrt(sq / (blockEnd - p)), blockEnd - p)
      if (this.speechAt < 0 && !had && this.vad.hasSpeech()) this.speechAt = p - start
      if (ended) {
        this.fill = blockEnd - start
        this.emit()
        const rest = tail.subarray(blockEnd)
        this.buf.set(rest, 0)
        this.fill = rest.length
        start = blockEnd
      }
    }
  }
  process(inputs) {
    if (this.sealed || this.paused) return true
    const input = inputs[0]
    if (!input || input.length !== 1 || !input[0] || input[0].length === 0 || !this.resampler.valid) return true
    const data = input[0]
    const n = this.resampler.write(data, this.resampled)
    if (n === 0) return true
    this.agc.process(this.resampled, n)
    if (this.spool) {
      for (let i = 0; i < n; i++) {
        this.spool[this.spoolFill++] = this.resampled[i]
        if (this.spoolFill >= SPOOL_SAMPLES) this.flushSpool()
      }
    }
    // Energy of this quantum (~128 samples ≈ 8ms) → drives the VAD's speech/silence endpointing.
    let fs = 0
    for (let i = 0; i < n; i++) { const v = this.resampled[i]; fs += v * v }
    const rms = Math.sqrt(fs / n)

    let offset = 0
    let cut = false
    while (offset < n) {
      const take = Math.min(MAX_SAMPLES - this.fill, n - offset)
      // Do not create a subarray view per render quantum: copy the bounded range into the preallocated
      // turn buffer directly so the realtime path remains allocation-free until an emitted window.
      for (let i = 0; i < take; i++) this.buf[this.fill + i] = this.resampled[offset + i]
      this.fill += take
      offset += take
      if (this.fill >= MAX_SAMPLES) {
        this.cutAtQuietest() // hard cap → cut a long monologue at its quietest point
        cut = true
      }
    }

    const hadSpeech = this.vad.hasSpeech()
    const endpoint = cut ? false : this.vad.step(rms, n)
    if (!cut && this.speechAt < 0 && !hadSpeech && this.vad.hasSpeech()) {
      this.speechAt = Math.max(0, this.fill - n)
    }
    const shortReplyEnded = !cut && this.speechAt >= 0 && this.vad.transientEnded()
    if (endpoint || shortReplyEnded) {
      this.emit() // end of turn, or a short reply followed by a full pause
    } else if (this.fill >= PRE_ROLL_COMPACT) {
      // Trim only idle lead-in. Samples from the first active quantum, minus 0.5 s, stay in the window.
      const keepFrom = this.speechAt >= 0
        ? Math.max(0, this.speechAt - PRE_ROLL_SAMPLES)
        : Math.max(0, this.fill - PRE_ROLL_SAMPLES)
      if (keepFrom > 0) {
        this.buf.copyWithin(0, keepFrom, this.fill)
        this.fill -= keepFrom
        if (this.speechAt >= 0) this.speechAt -= keepFrom
        this.partialSent = false
        this.partialHold = 0
      }
    }
    if (this.vad.hasSpeech() && !this.partialSent && this.fill >= this.partialAt) this.emitPartial()
    return true
  }
}
registerProcessor('whisper-worklet', WhisperWorklet)
`
