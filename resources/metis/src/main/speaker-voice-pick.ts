/** Which voice names an analysed window, and the echo-bleed check that guards it (SPEAKER-INTELLIGENCE-PLAN §3.3). */
import { cosineSimilarity } from './speaker-cluster'
import type { SpeakerWindowAnalysis } from './speaker-turns'

/** Cosine similarity above which a THEM window is treated as the operator's OWN voice leaking through
 *  the loopback rather than the other person speaking. Deliberately higher than the enrolled-profile
 *  threshold: this is claiming "you just heard yourself", the strongest claim speaker-id.ts makes, so it
 *  needs the strongest evidence. ~0.7 per SPEAKER-INTELLIGENCE-PLAN §3.3. */
const ECHO_THRESHOLD = 0.7

/**
 * Exported for unit testing: the pure decision behind labelWindow's echo-defense check (see
 * ECHO_THRESHOLD's block comment above). `operatorCentroid` is null whenever no operator voiceprint
 * exists yet (a brand-new install, or speaker identification just turned on), echo defense degrades to
 * "never fires" rather than throwing, exactly like every other missing-data case in speaker-id.ts.
 */
export function isEchoBleed(embedding: Float32Array, operatorCentroid: Float32Array | null): boolean {
  if (!operatorCentroid || operatorCentroid.length === 0 || embedding.length !== operatorCentroid.length) {
    return false
  }
  return cosineSimilarity(embedding, operatorCentroid) >= ECHO_THRESHOLD
}

export interface PickedVoice {
  embedding: Float32Array
  /** Its share of all speech in the window. */
  share: number
  speechMs: number
  /** Other voices with their own audio, not the operator. */
  heard: Array<{ embedding: Float32Array; speechMs: number }>
  /** True when the operator's own voice dominated and another voice was used instead. */
  forceLow: boolean
}

/** The voice that names an analysed window: the dominant one. When that is the operator's own voice bleeding
 *  through the loopback, another voice with speech of its own keeps the line (low confidence); with none the
 *  window is an echo and null comes back. */
export function pickVoice(
  analysis: SpeakerWindowAnalysis,
  dominantLocal: number,
  operator: Float32Array | null
): PickedVoice | null {
  const total = analysis.speakers.reduce((sum, s) => sum + s.speechMs, 0)
  const voices = analysis.speakers
    .filter((s): s is typeof s & { embedding: Float32Array } => s.embedding !== null)
    .sort((a, b) => Number(b.local === dominantLocal) - Number(a.local === dominantLocal) || b.speechMs - a.speechMs)
  const echoing = voices[0] !== undefined && isEchoBleed(voices[0].embedding, operator)
  const primary = echoing ? voices.slice(1).find((s) => !isEchoBleed(s.embedding, operator)) : voices[0]
  if (!primary) return null
  return {
    embedding: primary.embedding,
    share: total > 0 ? primary.speechMs / total : 1,
    speechMs: primary.speechMs,
    heard: voices.filter((s) => s !== primary && !isEchoBleed(s.embedding, operator)),
    forceLow: echoing
  }
}
