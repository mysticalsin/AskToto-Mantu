import { describe, it, expect } from 'vitest'
import { makeVad, isSpeechLikeWindow, hasVoice, vadWindowsFromPcm } from './vad'

const SR = 16000
const FRAME = 128 // one AudioWorklet quantum
const SPEECH = 0.08 // RMS of clear speech (above the 0.012 ON threshold)
const SILENCE = 0.001 // RMS of a quiet room (below the 0.006 OFF threshold)
const frames = (seconds: number): number => Math.round((seconds * SR) / FRAME)

/** Drive the VAD the way the worklet does (track buffer fill, reset on emit) and record each emit. */
function run(segments: Array<{ rms: number; sec: number }>): Array<{ speechSec: number; sinceResetSec: number }> {
  const vad = makeVad()
  const emits: Array<{ speechSec: number; sinceResetSec: number }> = []
  let samplesSinceReset = 0
  for (const seg of segments) {
    for (let i = 0; i < frames(seg.sec); i++) {
      samplesSinceReset += FRAME
      if (vad.step(seg.rms, FRAME)) {
        emits.push({ speechSec: 0, sinceResetSec: samplesSinceReset / SR })
        vad.reset()
        samplesSinceReset = 0
      }
    }
  }
  return emits
}

// Ported verbatim from src/renderer/src/lib/vad.test.ts (MQA-044 makeVad + isSpeechLikeWindow coverage) —
// vad.ts there is now a thin re-export of this module, so both suites exercise the same implementation.
describe('makeVad — voice-activity endpointing', () => {
  it('emits once, ~0.6s after a real utterance ends', () => {
    const emits = run([
      { rms: SPEECH, sec: 1.2 },
      { rms: SILENCE, sec: 1.0 }
    ])
    expect(emits).toHaveLength(1)
    // 1.2s speech + ~0.6s of trailing silence before the endpoint fires.
    expect(emits[0].sinceResetSec).toBeGreaterThanOrEqual(1.2 + 0.58)
    expect(emits[0].sinceResetSec).toBeLessThanOrEqual(1.2 + 0.75)
  })

  it('rejects a short transient (cough/click) — under the min-speech floor → no emit', () => {
    const emits = run([
      { rms: SPEECH, sec: 0.15 }, // < 0.3s real speech
      { rms: SILENCE, sec: 1.0 }
    ])
    expect(emits).toHaveLength(0)
  })

  it('does NOT cut a sentence on short inter-word gaps', () => {
    // Three speech bursts separated by 0.3s gaps (< the 0.6s endpoint), then a real 1s pause.
    const emits = run([
      { rms: SPEECH, sec: 0.5 },
      { rms: SILENCE, sec: 0.3 },
      { rms: SPEECH, sec: 0.5 },
      { rms: SILENCE, sec: 0.3 },
      { rms: SPEECH, sec: 0.5 },
      { rms: SILENCE, sec: 1.0 }
    ])
    expect(emits).toHaveLength(1) // only the final 0.6s+ silence ends the turn
  })

  it('emits separate windows for two distinct turns', () => {
    const emits = run([
      { rms: SPEECH, sec: 0.6 },
      { rms: SILENCE, sec: 1.0 }, // turn 1 ends
      { rms: SPEECH, sec: 0.6 },
      { rms: SILENCE, sec: 1.0 } // turn 2 ends
    ])
    expect(emits).toHaveLength(2)
  })

  it('never emits on pure silence (no speech ever)', () => {
    const emits = run([{ rms: SILENCE, sec: 10 }])
    expect(emits).toHaveLength(0)
  })

  it('hysteresis: a value between OFF and ON does not start a turn on its own', () => {
    // 0.009 is above OFF (0.006) but below ON (0.012) → must NOT enter the speech state.
    const emits = run([
      { rms: 0.009, sec: 1.0 },
      { rms: SILENCE, sec: 1.0 }
    ])
    expect(emits).toHaveLength(0)
  })

  // MQA-044 — the 'them' channel is boosted 3.0× (listen.ts) to lift un-AGC'd call speech over the fixed
  // thresholds, which also lifts a steady far-end bed (conference comfort noise, hold music, a fan) to or
  // above the 0.006 exit. Once real speech had set the speech flag, the bed kept it set: `silence` was
  // zeroed every quantum, the endpoint could never fire, and the remote side reached the ASR only when the
  // worklet's 6s hard cap force-cut it — mid-word, up to 6s after the question ended.
  it('endpoints a remote turn riding a steady boosted bed (MQA-044)', () => {
    const BED = 0.009 // a 0.003 far-end bed × the 3.0× boost: above the 0.006 exit, below the 0.012 entry
    const emits = run([
      { rms: BED, sec: 2 },
      { rms: SPEECH, sec: 1.2 },
      { rms: BED, sec: 3 }
    ])
    expect(emits).toHaveLength(1) // latched, the bed produced no endpoint at all — ever
    // The turn ends 3.2s in; the endpoint must follow it, not a 6s buffer boundary.
    expect(emits[0].sinceResetSec).toBeGreaterThanOrEqual(3.2 + 0.58)
    expect(emits[0].sinceResetSec).toBeLessThanOrEqual(3.2 + 1.0)
  })

  it('escapes the speech state when the bed itself rides above the entry threshold (MQA-044)', () => {
    const LOUD_BED = 0.015 // above ON, so the VAD latches on the bed alone before anyone has spoken
    const emits = run([
      { rms: LOUD_BED, sec: 4 },
      { rms: SPEECH, sec: 1.2 },
      { rms: LOUD_BED, sec: 3 }
    ])
    expect(emits).toHaveLength(1)
    expect(emits[0].sinceResetSec).toBeGreaterThan(5.2) // after the turn ended, not part-way through it
    expect(emits[0].sinceResetSec).toBeLessThanOrEqual(6.5)
  })

  it('keeps a steady monologue in one turn until the real pause', () => {
    // A constant level is what the live AGC produces on a long answer. The floor used to creep up to
    // that level and endpoint the turn about 12s in, then stay there so the rest of the answer was deaf
    // until a pause. One emit, and only after the real trailing silence.
    const emits = run([
      { rms: SPEECH, sec: 20 },
      { rms: SILENCE, sec: 1 }
    ])
    expect(emits).toHaveLength(1)
    expect(emits[0].sinceResetSec).toBeGreaterThanOrEqual(20 + 0.58)
    expect(emits[0].sinceResetSec).toBeLessThanOrEqual(20 + 0.75)
  })

  it('endpoints when a loud bed returns in the moment the floor catches the voice', () => {
    // A 0.2× park leaves the exit under the bed until the creep climbs back. An answer that stops in
    // that moment never ends. This one stops there: the bed must close it once, ~0.6s later.
    const BED = 0.04
    const emits = run([
      { rms: BED, sec: 2 },
      { rms: 0.12, sec: 12 },
      { rms: BED, sec: 2 }
    ])
    expect(emits).toHaveLength(1)
    expect(emits[0].sinceResetSec).toBeGreaterThanOrEqual(14 + 0.58)
    expect(emits[0].sinceResetSec).toBeLessThanOrEqual(14 + 0.75)
  })

  it('endpoints when a slightly quieter bed arrives in the moment the floor is parked', () => {
    // The first park leaves the exit just under the voice. A bed only a little quieter then sits in the
    // caught band, is parked again, and the turn never ends. It has to close once, ~0.6s after the drop.
    const emits = run([
      { rms: 0.02, sec: 1 },
      { rms: 0.12, sec: 12.5 },
      { rms: 0.08, sec: 2 }
    ])
    expect(emits).toHaveLength(1)
    expect(emits[0].sinceResetSec).toBeGreaterThanOrEqual(13.5 + 0.58)
    expect(emits[0].sinceResetSec).toBeLessThanOrEqual(13.5 + 0.9)
  })

  it('ignores a non-finite quantum instead of sticking the floor', () => {
    const emits = run([
      { rms: 0.08, sec: 1.2 },
      { rms: Number.NaN, sec: 0.05 },
      { rms: 0.08, sec: 0.4 },
      { rms: 0.001, sec: 1 }
    ])
    expect(emits).toHaveLength(1)
    expect(emits[0].sinceResetSec).toBeGreaterThanOrEqual(1.65 + 0.58)
    expect(emits[0].sinceResetSec).toBeLessThanOrEqual(1.65 + 0.75)
  })

  it('keeps the turn across a deep dip after the floor has caught the voice', () => {
    // Exiting on that dip used to leave the floor up at the voice, so the rest of the answer could not
    // re-enter. One emit, and only after the real trailing silence.
    const emits = run([
      { rms: 0.12, sec: 12.5 },
      { rms: 0.07, sec: 0.4 },
      { rms: 0.12, sec: 1 },
      { rms: 0.001, sec: 1 }
    ])
    expect(emits).toHaveLength(1)
    expect(emits[0].sinceResetSec).toBeGreaterThanOrEqual(13.9 + 0.58)
    expect(emits[0].sinceResetSec).toBeLessThanOrEqual(13.9 + 0.75)
  })

  it('endpoints a quiet answer when the bed returns before the floor climbs back', () => {
    const BED = 0.009
    const emits = run([
      { rms: BED, sec: 2 },
      { rms: 0.02, sec: 8 },
      { rms: BED, sec: 2 }
    ])
    expect(emits).toHaveLength(1)
    expect(emits[0].sinceResetSec).toBeGreaterThanOrEqual(10 + 0.58)
    expect(emits[0].sinceResetSec).toBeLessThanOrEqual(10 + 0.75)
  })

  it('leaves a quiet-room turn exactly where it was (the adaptive floor stays out of the way)', () => {
    // The mic channel never carries a bed above the absolute floor, so nothing about its endpointing may
    // move: same single emit, same ~0.6s trailing silence as before the floor existed.
    const emits = run([
      { rms: 0.0005, sec: 2 },
      { rms: SPEECH, sec: 2.5 },
      { rms: SILENCE, sec: 1.5 }
    ])
    expect(emits).toHaveLength(1)
    expect(emits[0].sinceResetSec).toBeGreaterThanOrEqual(4.5 + 0.58)
    expect(emits[0].sinceResetSec).toBeLessThanOrEqual(4.5 + 0.75)
  })

  it('reset() clears state so the next turn starts fresh', () => {
    const vad = makeVad()
    for (let i = 0; i < frames(0.5); i++) vad.step(SPEECH, FRAME)
    vad.reset()
    // After reset, a brief transient + silence must not emit (speech counter was cleared).
    let emitted = false
    for (let i = 0; i < frames(0.15); i++) emitted ||= vad.step(SPEECH, FRAME)
    for (let i = 0; i < frames(1.0); i++) emitted ||= vad.step(SILENCE, FRAME)
    expect(emitted).toBe(false)
  })

  it('keeps hasSpeech() after a short burst so batch windows do not move', () => {
    const vad = makeVad()
    expect(vad.hasSpeech()).toBe(false)
    expect(vad.transientEnded()).toBe(false)
    for (let i = 0; i < frames(0.15); i++) vad.step(SPEECH, FRAME)
    expect(vad.hasSpeech()).toBe(true)
    for (let i = 0; i < frames(0.7); i++) expect(vad.step(SILENCE, FRAME)).toBe(false)
    expect(vad.hasSpeech()).toBe(true)
    expect(vad.transientEnded()).toBe(true)
  })
})

/** Build a zero-mean buffer from per-segment RMS levels: samples alternate ±rms (exact RMS, exact mean 0),
 *  optionally riding a DC pedestal to simulate a loopback driver offset. */
function envelope(segments: Array<{ rms: number; sec: number }>, dc = 0): Float32Array {
  const total = segments.reduce((s, seg) => s + Math.round(seg.sec * SR), 0)
  const buf = new Float32Array(total)
  let o = 0
  for (const seg of segments) {
    const n = Math.round(seg.sec * SR)
    for (let i = 0; i < n; i++) buf[o++] = dc + (i % 2 === 0 ? seg.rms : -seg.rms)
  }
  return buf
}

describe('isSpeechLikeWindow — steady-background gate (them-channel boost fallout)', () => {
  const BED = { rms: 0.03, sec: 3 } // steady bed at ~2.5× the VAD ON threshold — what the 3.0× boost produces

  it('drops a steady bed (hold music / fan): flat envelope, no syllabic spread', () => {
    expect(isSpeechLikeWindow(envelope([BED]), Math.round(BED.sec * SR))).toBe(false)
  })

  it('drops a gently wobbling bed (±1.6 dB stays far under the 8 dB speech spread)', () => {
    const segs = Array.from({ length: 30 }, (_, i) => ({ rms: i % 2 === 0 ? 0.025 : 0.03, sec: 0.1 }))
    const buf = envelope(segs)
    expect(isSpeechLikeWindow(buf, buf.length)).toBe(false)
  })

  it('keeps speech: syllabic bursts with near-silent gaps', () => {
    const segs = [0, 0, 0, 0].flatMap(() => [
      { rms: 0.08, sec: 0.4 },
      { rms: 0.001, sec: 0.2 }
    ])
    const buf = envelope(segs)
    expect(isSpeechLikeWindow(buf, buf.length)).toBe(true)
  })

  it('keeps speech over a loud music bed (peaks ≥ 8 dB above the bed)', () => {
    const segs = [0, 0, 0, 0].flatMap(() => [
      { rms: 0.08, sec: 0.4 }, // speech peaks
      { rms: 0.02, sec: 0.2 } // bed shows through in the gaps
    ])
    const buf = envelope(segs)
    expect(isSpeechLikeWindow(buf, buf.length)).toBe(true)
  })

  it('keeps a 0.2s reply that cannot move the p90 of a bed-dominated window', () => {
    // "Yes." is about 0.2s. In a window the bed already filled, that is under a tenth of the frames, so
    // p90 stays on the bed. The held-run check has to see those 0.2s or the reply is dropped with the bed.
    const buf = envelope([
      { rms: 0.009, sec: 4 },
      { rms: 0.08, sec: 0.2 },
      { rms: 0.009, sec: 0.6 }
    ])
    expect(isSpeechLikeWindow(buf, buf.length)).toBe(true)
  })

  it('keeps a short reply that fills under a tenth of a bed-dominated window (MQA-044)', () => {
    // A bed emits nothing on its own, so the window that finally closes around a brief remote reply opened
    // seconds earlier and is ~90% bed. The p90 frame then lands on the bed, the ratio reads ~1, and the
    // real utterance was dropped with the window it arrived in.
    const buf = envelope([
      { rms: 0.009, sec: 4 },
      { rms: 0.08, sec: 0.5 }, // "Sure." — 10 of the window's 102 frames
      { rms: 0.009, sec: 0.6 }
    ])
    expect(isSpeechLikeWindow(buf, buf.length)).toBe(true)
  })

  it('a lone transient over a bed is still not enough to pass (no run, no speech)', () => {
    const buf = envelope([
      { rms: 0.009, sec: 4 },
      { rms: 0.08, sec: 0.1 }, // click/keystroke: 2 frames, under the 0.2s held-speech floor
      { rms: 0.009, sec: 0.6 }
    ])
    expect(isSpeechLikeWindow(buf, buf.length)).toBe(false)
  })

  it('fails open on windows too short to judge (< 0.4s)', () => {
    const buf = envelope([{ rms: 0.03, sec: 0.3 }])
    expect(isSpeechLikeWindow(buf, buf.length)).toBe(true)
  })

  it('is scale-invariant: the 3.0× channel gain cannot change the verdict', () => {
    const bed = envelope([BED])
    const speech = envelope(
      [0, 0, 0, 0].flatMap(() => [
        { rms: 0.08, sec: 0.4 },
        { rms: 0.001, sec: 0.2 }
      ])
    )
    const boost = (b: Float32Array): Float32Array => b.map((v) => v * 3)
    expect(isSpeechLikeWindow(boost(bed), bed.length)).toBe(false)
    expect(isSpeechLikeWindow(boost(speech), speech.length)).toBe(true)
  })

  it('a DC offset does not compress the spread against real speech (mean-removed RMS)', () => {
    const segs = [0, 0, 0, 0].flatMap(() => [
      { rms: 0.08, sec: 0.4 },
      { rms: 0.001, sec: 0.2 }
    ])
    const buf = envelope(segs, 0.5) // raw frame RMS would be ~0.5 everywhere → ratio ~1 → speech eaten
    expect(isSpeechLikeWindow(buf, buf.length)).toBe(true)
  })
})

// --- vadWindowsFromPcm — the batch counterpart ------------------------------------------------------------

/** Synthesize a 16kHz sine burst (real speech-band signal, not the ±rms square wave `envelope` uses —
 *  vadWindowsFromPcm's own frameRms/isSpeechLikeWindow gates should treat either shape as speech). */
function sineBurst(sec: number, amp: number, hz = 220): Float32Array {
  const n = Math.round(sec * SR)
  const buf = new Float32Array(n)
  for (let i = 0; i < n; i++) buf[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR)
  return buf
}

function silence(sec: number): Float32Array {
  return new Float32Array(Math.round(sec * SR))
}

function concat(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

describe('vadWindowsFromPcm — batch VAD windowing', () => {
  it('silence-only yields no windows', () => {
    expect(vadWindowsFromPcm(silence(5), SR)).toEqual([])
  })

  it('two speech bursts separated by a 1s gap yield two non-overlapping windows', () => {
    // Each burst is followed by enough trailing silence (1s > the 0.6s endpoint) to close its own window.
    const pcm = concat(sineBurst(0.6, 0.3), silence(1.0), sineBurst(0.6, 0.3), silence(1.0))
    const windows = vadWindowsFromPcm(pcm, SR)
    expect(windows).toHaveLength(2)
    // Windows never overlap, and stay in buffer order.
    expect(windows[0].end).toBeLessThanOrEqual(windows[1].start)
    // Each window is tight around its burst (± the 0.15s pad), not the whole 1s silent gap either side.
    const dur = (w: { start: number; end: number }): number => (w.end - w.start) / SR
    expect(dur(windows[0])).toBeGreaterThanOrEqual(0.6)
    expect(dur(windows[0])).toBeLessThan(1.2)
    expect(dur(windows[1])).toBeGreaterThanOrEqual(0.6)
    expect(dur(windows[1])).toBeLessThan(1.2)
    // Second burst's real content starts at 1.6s into the buffer; padded start sits ~0.15s ahead of that,
    // not back near the middle of the 1s silent gap (which would mean the pad/trim step isn't working).
    expect(windows[1].start / SR).toBeGreaterThan(1.4)
    expect(windows[1].start / SR).toBeLessThan(1.6)
  })

  it('a burst longer than maxWindowSec splits at the last short pause before the cap', () => {
    // A continuous unmodulated tone reads as a steady non-speech bed to isSpeechLikeWindow (no envelope
    // spread), same as real hold music would — so this needs an actually speech-shaped signal: the same
    // syllabic burst/gap rhythm as the ported "does NOT cut a sentence on short inter-word gaps" makeVad
    // test above (0.5s speech / 0.3s gap, gap well under the 0.6s endpoint so the VAD never naturally
    // closes), just repeated long enough to run past the 15s cap. The batch cap can use a short pause;
    // the live worklet still force-cuts at its own unchanged 6s cap.
    const units = Array.from({ length: 24 }, () => [
      { rms: SPEECH, sec: 0.5 },
      { rms: SILENCE, sec: 0.3 }
    ]).flat()
    const pcm = envelope([...units, { rms: SILENCE, sec: 1.0 }]) // trailing silence closes out the remainder
    const windows = vadWindowsFromPcm(pcm, SR, { maxWindowSec: 15 })
    expect(windows.length).toBeGreaterThanOrEqual(2)
    // The final complete pause before the cap is 14.1–14.4s. Preserve speech on both sides of its midpoint.
    expect(windows[0].end).toBe(14.25 * SR)
    expect(Math.max(...windows.map((window) => window.end - window.start))).toBeLessThanOrEqual(15 * SR)
    expect(windows[1].start).toBeGreaterThanOrEqual(windows[0].end)
    expectSpeechCoveredOnce(pcm, windows)
  })

  it('applies pre/post padding around an isolated burst', () => {
    const leadSilence = 2.0
    const burstSec = 0.6
    const full = concat(silence(leadSilence), sineBurst(burstSec, 0.3), silence(2.0))
    const windows = vadWindowsFromPcm(full, SR)
    expect(windows).toHaveLength(1)
    const burstStart = leadSilence * SR
    const burstEnd = (leadSilence + burstSec) * SR
    // Padded start/end sit ~0.15s outside the actual burst (generous tolerance for the 10ms trim scan and
    // the VAD's own onset lag), and strictly inside the raw burst bounds without any pad at all.
    expect(windows[0].start).toBeLessThan(burstStart)
    expect(windows[0].start).toBeGreaterThan(burstStart - SR * 0.3)
    expect(windows[0].end).toBeGreaterThan(burstEnd)
    expect(windows[0].end).toBeLessThan(burstEnd + SR * 0.3)
  })

  it('existing makeVad behavior is untouched by the batch addition', () => {
    // Same assertion as the very first makeVad test above, re-run after vadWindowsFromPcm has been defined
    // in the same module — guards against the batch code mutating any shared/module-level state.
    const emits = run([
      { rms: SPEECH, sec: 1.2 },
      { rms: SILENCE, sec: 1.0 }
    ])
    expect(emits).toHaveLength(1)
  })
})

/** Syllabically modulated speech with NO silence: even its quieter frames remain above the trim floor. */
function continuousSpeech(sec: number): Float32Array {
  const pcm = new Float32Array(Math.round(sec * SR))
  for (let i = 0; i < pcm.length; i++) {
    const amplitude = Math.floor(i / (SR * 0.1)) % 2 === 0 ? SPEECH : 0.02
    pcm[i] = i % 2 === 0 ? amplitude : -amplitude
  }
  return pcm
}

function expectSpeechCoveredOnce(pcm: Float32Array, windows: Array<{ start: number; end: number }>): void {
  const visits = new Uint8Array(pcm.length)
  for (const window of windows) {
    for (let i = window.start; i < window.end; i++) visits[i] += 1
  }
  let missing = 0
  let repeated = 0
  for (let i = 0; i < pcm.length; i++) {
    if (Math.abs(pcm[i]) >= 0.005 && visits[i] === 0) missing += 1
    if (visits[i] > 1) repeated += 1
  }
  expect({ missing, repeated }).toEqual({ missing: 0, repeated: 0 })
}

describe('MQA-309 batch caps preserve speech at observed pauses', () => {
  it('keeps a continuous near-cap word/number span intact by splitting at the preceding genuine pause', () => {
    // Mirrors physical QA timing: a 240ms pause around 13.2s precedes a phrase crossing the old 15s cap.
    // The test models audio, not the words or a guessed textual correction.
    const phraseStart = Math.round(13.34 * SR)
    const phraseEnd = Math.round(15.34 * SR)
    const pcm = concat(continuousSpeech(13.1), silence(0.24), continuousSpeech(4), silence(1))
    const windows = vadWindowsFromPcm(pcm, SR)
    expect(windows.some((window) => window.start <= phraseStart && window.end >= phraseEnd)).toBe(true)
    expect(windows[0].end / SR).toBeGreaterThanOrEqual(13.1)
    expect(windows[0].end / SR).toBeLessThanOrEqual(13.34)
    expect(windows[1].start).toBe(windows[0].end)
    expectSpeechCoveredOnce(pcm, windows)
  })

  it('prefers the latest qualifying pause, not an earlier one or a near-cap 40ms dip', () => {
    const pcm = concat(
      continuousSpeech(12.1),
      silence(0.2),
      continuousSpeech(1),
      silence(0.2),
      continuousSpeech(1.2),
      silence(0.04),
      continuousSpeech(2),
      silence(1)
    )
    const windows = vadWindowsFromPcm(pcm, SR)
    expect(windows[0].end / SR).toBeGreaterThanOrEqual(13.3)
    expect(windows[0].end / SR).toBeLessThanOrEqual(13.5)
    expectSpeechCoveredOnce(pcm, windows)
  })

  it('retains exact bounded hard cuts when sustained speech has no qualifying pause', () => {
    const pcm = continuousSpeech(34)
    const windows = vadWindowsFromPcm(pcm, SR)
    expect(windows).toHaveLength(3)
    expect(windows[0]).toEqual({ start: 0, end: SR * 15 })
    expect(windows[1]).toEqual({ start: SR * 15, end: SR * 30 })
    expectSpeechCoveredOnce(pcm, windows)
  })

  it('never exceeds a non-quantum-aligned cap through quantum rounding, merging or padding', () => {
    const maxWindowSec = 0.703
    const maxSamples = Math.round(SR * maxWindowSec)
    const pcm = concat(silence(0.11), continuousSpeech(4), silence(0.37))
    const windows = vadWindowsFromPcm(pcm, SR, { maxWindowSec })
    expect(windows.length).toBeGreaterThan(1)
    expect(Math.max(...windows.map((window) => window.end - window.start))).toBeLessThanOrEqual(maxSamples)
    expectSpeechCoveredOnce(pcm, windows)
  })

  it('does not reuse a very old pause outside the bounded lookback', () => {
    const pcm = concat(continuousSpeech(10), silence(0.2), continuousSpeech(7), silence(1))
    const windows = vadWindowsFromPcm(pcm, SR)
    expect(windows[0].end).toBe(SR * 15)
    expectSpeechCoveredOnce(pcm, windows)
  })

  it('produces identical integer offsets and immutable PCM for replay/resume', () => {
    const pcm = concat(continuousSpeech(13.1), silence(0.24), continuousSpeech(18), silence(1))
    const before = pcm.slice()
    const windows = vadWindowsFromPcm(pcm, SR)
    expect(vadWindowsFromPcm(pcm, SR)).toEqual(windows)
    expect(Buffer.from(pcm.buffer).equals(Buffer.from(before.buffer))).toBe(true)
    for (const [index, window] of windows.entries()) {
      expect(Number.isInteger(window.start) && Number.isInteger(window.end)).toBe(true)
      expect(window.end - window.start).toBeLessThanOrEqual(SR * 15)
      if (index) expect(window.start).toBeGreaterThanOrEqual(windows[index - 1].end)
    }
    expectSpeechCoveredOnce(pcm, windows)
  })

  it('batch windows are unchanged by the live transient rule', () => {
    const word = sineBurst(0.2, 0.3)
    const gap = silence(0.8)
    const pcm = concat(word, gap, word, gap, word, gap, sineBurst(1, 0.3), silence(1))
    // Pinned from the pre-STT4 state machine (af541de1): short words accumulate instead of being zeroed.
    expect(vadWindowsFromPcm(pcm, SR)).toEqual([
      { start: 0, end: 21600 },
      { start: 29600, end: 66400 }
    ])
  })
})

// --- a voice, not a bump --------------------------------------------------------------------------------

/** Dull knocks on a quiet microphone: 0.35 s of low-passed noise dying away, every 2.3 s. No pitch anywhere. */
function knocks(sec: number): Float32Array {
  let seed = 7
  const next = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
  let low = 0
  const pcm = new Float32Array(Math.round(sec * SR))
  for (let i = 0; i < pcm.length; i++) {
    const at = (i / SR) % 2.3
    low += (next() - low) * 0.05
    pcm[i] = at < 0.35 ? low * 1.2 * Math.exp(-at * 9) : next() * 0.0004
  }
  return pcm
}

describe('a window needs a voice before it is transcribed', () => {
  it('finds no voice in knocks, and no window in an imported file that holds only knocks', () => {
    const pcm = knocks(12)
    expect(hasVoice(pcm, pcm.length)).toBe(false)
    expect(vadWindowsFromPcm(pcm, SR)).toEqual([])
  })

  // What Chromium's noise suppression hands the worklet for a desk knock: a clean decaying tone in digital silence.
  it('finds no voice in a ringing knock, which repeats at a pitch only while it dies away', () => {
    for (const [hz, ms] of [
      [90, 18],
      [130, 18],
      [260, 18],
      [130, 40]
    ]) {
      const pcm = new Float32Array(2 * SR)
      for (const at of [0.5, 0.76, 1.06, 1.4]) {
        const s = Math.round(at * SR)
        for (let i = 0; i < 0.15 * SR; i++) {
          pcm[s + i] += 0.45 * Math.exp(-i / (SR * (ms / 1000))) * Math.sin((2 * Math.PI * hz * i) / SR)
        }
      }
      expect(hasVoice(pcm, pcm.length), `${hz} Hz, ${ms} ms`).toBe(false)
      expect(vadWindowsFromPcm(pcm, SR)).toEqual([])
    }
  })

  it('finds the voice in a short word among knocks', () => {
    const pcm = concat(knocks(2.3), sineBurst(0.2, 0.1), silence(1))
    expect(hasVoice(pcm, pcm.length)).toBe(true)
  })

  it('keeps a whispered word, which has no pitch but sits high', () => {
    let seed = 11
    const next = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
    let last = 0
    const hiss = (sec: number): Float32Array =>
      new Float32Array(Math.round(sec * SR)).map(() => {
        const white = next()
        const high = white - last
        last = white
        return high * 0.03
      })
    const word = concat(silence(1), hiss(0.3), silence(1))
    expect(hasVoice(word, word.length)).toBe(true)
    const click = concat(silence(1), hiss(0.012), silence(1))
    expect(hasVoice(click, click.length)).toBe(false)
  })

  it('does not add up pitched frames that are seconds apart into a voice', () => {
    const chanceHits = new Float32Array(7 * SR)
    for (let k = 0; k < 6; k++) chanceHits.set(sineBurst(0.02, 0.2, 200), Math.round((0.3 + k * 1.1) * SR))
    expect(hasVoice(chanceHits, chanceHits.length)).toBe(false)
  })

  it('does not judge a flat signal or a window too short to hold a pitch', () => {
    expect(hasVoice(new Float32Array(SR).fill(0.2), SR)).toBe(true)
    expect(hasVoice(knocks(0.05), Math.round(0.05 * SR))).toBe(true)
  })
})
