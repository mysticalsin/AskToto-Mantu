import type { AudioChunk, Transcriber } from '../core/types'
import type { Summarizer } from '../pipeline/notes'

/** Dominant frequency from zero crossings. Enough to tell the synthetic tones apart; no speech involved. */
export function estimateHz(pcm: Int16Array, sampleRate = 16_000): number {
  let crossings = 0
  for (let i = 1; i < pcm.length; i++) {
    if (pcm[i - 1] < 0 !== pcm[i] < 0) crossings++
  }
  const seconds = pcm.length / sampleRate
  return seconds > 0 ? crossings / (2 * seconds) : 0
}

/**
 * Deterministic stand-in for the speech relay: a script keyed by tone frequency (rounded to 50 Hz) gives the
 * lines that tone "says", used in order. A silent chunk transcribes to the empty string.
 */
export class FakeTranscriber implements Transcriber {
  readonly calls: { startMs: number; endMs: number; hz: number }[] = []
  private readonly used = new Map<number, number>()

  constructor(private readonly script: Record<number, string[]>) {}

  async transcribe(chunk: AudioChunk): Promise<string> {
    const hz = estimateHz(chunk.pcm16)
    this.calls.push({ startMs: chunk.startMs, endMs: chunk.endMs, hz })
    let peak = 0
    for (const v of chunk.pcm16) peak = Math.max(peak, Math.abs(v))
    if (peak < 200) return ''
    const key = Math.round(hz / 50) * 50
    const lines = this.script[key]
    if (!lines || lines.length === 0) return `unscripted tone ${key}`
    const n = this.used.get(key) ?? 0
    this.used.set(key, n + 1)
    return lines[n % lines.length]
  }
}

/**
 * Deterministic summariser. Overview = segment/speaker counts. One key point per speaker (their first line).
 * A line starting "ACTION:" is an action item owned by its speaker; "ACTION(name):" names the owner.
 */
export class FakeSummarizer implements Summarizer {
  calls = 0
  async summarize(input: Parameters<Summarizer['summarize']>[0]): ReturnType<Summarizer['summarize']> {
    this.calls++
    const speakers = new Set<string>()
    const firstBy = new Map<string, string>()
    const actionItems: { text: string; owner: string | null }[] = []
    for (const s of input.segments) {
      const who = s.speaker ?? 'Unknown'
      speakers.add(who)
      const m = s.text.match(/^ACTION(?:\(([^)]*)\))?:\s*(.+)$/)
      if (m) actionItems.push({ text: m[2], owner: m[1] ?? s.speaker })
      else if (!firstBy.has(who) && s.text) firstBy.set(who, s.text)
    }
    return {
      overview: `${input.segments.length} segments from ${speakers.size} speakers.`,
      keyPoints: [...firstBy.entries()].map(([speaker, text]) => ({
        topic: `Points from ${speaker}`,
        speaker,
        text
      })),
      actionItems
    }
  }
}
