/**
 * C3: Pause-Driven Paragraph Segmentation & Pre-ASR Energy VAD / Missing-Word Segment Recovery. Pure.
 *
 * - `applyPauseSegmentation`: aligns word timings strictly to tokens; if the recognizer already
 *   punctuated the text, never invents periods from pauses and only upgrades existing sentence
 *   endings (`.!?`) at gaps >= 1.6s into `\n\n`. For unpunctuated text, inserts sentence breaks
 *   at >= 0.6s and paragraph breaks at >= 1.6s.
 * - `annotateShortPauses`: inserts `<pause>` markers at gaps >= 0.35s for optional LLM cleanup context.
 * - `analyzePreAsrSpeechGate`: 20ms frame / 10ms hop energy VAD using adaptive p20 noise floor * 3.0.
 * - `shouldRecoverMissingSegments`: detects truncated batch decodes on multi-segment clips >= 5.0s.
 */

export const DEFAULT_SENTENCE_GAP_SEC = 0.6
export const DEFAULT_PARAGRAPH_GAP_SEC = 1.6
export const DEFAULT_ANNOTATION_GAP_SEC = 0.35

export const VAD_SAMPLE_RATE = 16_000
export const VAD_FRAME_SIZE = 320
export const VAD_HOP_SIZE = 160
export const VAD_NOISE_MULTIPLIER = 3.0

export interface WordTiming {
  readonly word: string
  readonly start: number
  readonly end: number
}

export interface PauseSegmentOptions {
  readonly sentenceGapSec?: number
  readonly paragraphGapSec?: number
}

export interface PauseAnnotationOptions {
  readonly annotationGapSec?: number
}

export interface VadSpeechSegment {
  readonly startSec: number
  readonly endSec: number
  readonly startSample: number
  readonly endSample: number
}

export interface PreAsrSpeechGateOptions {
  readonly sampleRate?: number
  readonly frameSize?: number
  readonly hopSize?: number
  readonly noiseMultiplier?: number
  readonly minThresholdRms?: number
  readonly maxNoiseFloorRms?: number
  readonly mergeGapFrames?: number
  readonly minSegmentFrames?: number
}

export interface PreAsrSpeechGateResult {
  readonly hasSpeech: boolean
  readonly durationSec: number
  readonly noiseFloorRms: number
  readonly thresholdRms: number
  readonly voicedRatio: number
  readonly segments: readonly VadSpeechSegment[]
}

export interface MissingSegmentRecoveryInput {
  readonly durationSec: number
  readonly wordCount: number
  readonly vadSegments: readonly VadSpeechSegment[]
}

interface AlignedToken {
  readonly raw: string
  readonly start: number
  readonly end: number
}

const MODEL_PUNCTUATION_RE = /[,;:.!?]/
const SENTENCE_ENDING_RE = /[.!?]["'\u201D\u2019)\]]*$/

function normalizeAlignedWord(token: string): string {
  return token
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .toLowerCase()
}

function alignTokensToTimings(text: string, wordTimings: readonly WordTiming[]): AlignedToken[] | null {
  if (!text || wordTimings.length < 2) return null
  const tokens: AlignedToken[] = []
  for (const match of text.matchAll(/\S+/g)) {
    const start = match.index ?? 0
    const raw = match[0]
    tokens.push({ raw, start, end: start + raw.length })
  }
  if (tokens.length !== wordTimings.length) return null

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i] as AlignedToken
    const timing = wordTimings[i] as WordTiming
    if (!Number.isFinite(timing.start) || !Number.isFinite(timing.end) || timing.end < timing.start) {
      return null
    }
    const left = normalizeAlignedWord(tok.raw)
    const right = normalizeAlignedWord(timing.word)
    if (!left || left !== right) return null
  }
  return tokens
}

function capitalizeWordStart(token: string): string {
  return token.replace(/^([^\p{L}]*)(\p{Ll})/u, (_m, lead: string, ch: string) => lead + ch.toUpperCase())
}

/**
 * Applies pause-driven sentence and paragraph segmentation with strict word-to-token
 * alignment and a model-punctuated veto.
 */
export function applyPauseSegmentation(
  text: string,
  wordTimings: readonly WordTiming[],
  options: PauseSegmentOptions = {}
): string {
  const tokens = alignTokensToTimings(text, wordTimings)
  if (!tokens) return text

  const sentenceGapSec = options.sentenceGapSec ?? DEFAULT_SENTENCE_GAP_SEC
  const paragraphGapSec = options.paragraphGapSec ?? DEFAULT_PARAGRAPH_GAP_SEC
  const hasModelPunctuation = MODEL_PUNCTUATION_RE.test(text)

  const parts: string[] = []
  let capitalizeNext = false

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i] as AlignedToken
    let wordText = capitalizeNext ? capitalizeWordStart(tok.raw) : tok.raw
    capitalizeNext = false

    if (i === tokens.length - 1) {
      parts.push(wordText)
      break
    }

    const nextTok = tokens[i + 1] as AlignedToken
    const currTiming = wordTimings[i] as WordTiming
    const nextTiming = wordTimings[i + 1] as WordTiming
    const gap = nextTiming.start - currTiming.end
    const originalGap = text.slice(tok.end, nextTok.start)

    if (hasModelPunctuation) {
      // Model-punctuated veto: never invent periods; only upgrade existing sentence endings at >= 1.6s.
      if (gap >= paragraphGapSec && SENTENCE_ENDING_RE.test(wordText)) {
        parts.push(wordText, '\n\n')
      } else {
        parts.push(wordText, originalGap)
      }
    } else if (gap >= paragraphGapSec) {
      wordText = `${wordText}.`
      parts.push(wordText, '\n\n')
      capitalizeNext = true
    } else if (gap >= sentenceGapSec) {
      wordText = `${wordText}.`
      parts.push(wordText, ' ')
      capitalizeNext = true
    } else {
      parts.push(wordText, originalGap)
    }
  }

  return parts.join('')
}

/**
 * Builds `<pause>` markup at word gaps >= 0.35s for optional LLM cleanup context.
 * Aborts cleanly on any alignment mismatch.
 */
export function annotateShortPauses(
  text: string,
  wordTimings: readonly WordTiming[],
  options: PauseAnnotationOptions = {}
): string {
  const tokens = alignTokensToTimings(text, wordTimings)
  if (!tokens) return text

  const annotationGapSec = options.annotationGapSec ?? DEFAULT_ANNOTATION_GAP_SEC
  const parts: string[] = []

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i] as AlignedToken
    parts.push(tok.raw)
    if (i === tokens.length - 1) break
    const nextTok = tokens[i + 1] as AlignedToken
    const currTiming = wordTimings[i] as WordTiming
    const nextTiming = wordTimings[i + 1] as WordTiming
    const gap = nextTiming.start - currTiming.end
    if (gap >= annotationGapSec) {
      parts.push(' <pause> ')
    } else {
      parts.push(text.slice(tok.end, nextTok.start))
    }
  }

  return parts.join('')
}

/**
 * Energy-based pre-ASR VAD speech gate (20ms frame / 10ms hop, adaptive p20 noise floor * 3.0).
 */
export function analyzePreAsrSpeechGate(
  samples: Float32Array,
  options: PreAsrSpeechGateOptions = {}
): PreAsrSpeechGateResult {
  const sampleRate = options.sampleRate ?? VAD_SAMPLE_RATE
  const frameSize = options.frameSize ?? VAD_FRAME_SIZE
  const hopSize = options.hopSize ?? VAD_HOP_SIZE
  const noiseMultiplier = options.noiseMultiplier ?? VAD_NOISE_MULTIPLIER
  const minThresholdRms = options.minThresholdRms ?? 0.005
  const maxNoiseFloorRms = options.maxNoiseFloorRms ?? 0.025
  const mergeGapFrames = options.mergeGapFrames ?? 15
  const minSegmentFrames = options.minSegmentFrames ?? 3

  const durationSec = sampleRate > 0 ? samples.length / sampleRate : 0
  if (samples.length < frameSize || frameSize <= 0 || hopSize <= 0) {
    return {
      hasSpeech: false,
      durationSec,
      noiseFloorRms: 0,
      thresholdRms: minThresholdRms,
      voicedRatio: 0,
      segments: []
    }
  }

  const frameCount = Math.floor((samples.length - frameSize) / hopSize) + 1
  const rmsValues = new Float32Array(frameCount)
  for (let f = 0; f < frameCount; f += 1) {
    const offset = f * hopSize
    let sumSq = 0
    for (let j = 0; j < frameSize; j += 1) {
      const v = samples[offset + j] as number
      if (Number.isFinite(v)) sumSq += v * v
    }
    rmsValues[f] = Math.sqrt(sumSq / frameSize)
  }

  const sorted = Float32Array.from(rmsValues).sort()
  const p20Idx = Math.floor((sorted.length - 1) * 0.2)
  const rawP20 = sorted[p20Idx] as number
  const noiseFloorRms = Math.min(rawP20, maxNoiseFloorRms)
  const thresholdRms = Math.max(minThresholdRms, noiseFloorRms * noiseMultiplier)

  const voicedFlags = new Uint8Array(frameCount)
  let voicedFrames = 0
  for (let f = 0; f < frameCount; f += 1) {
    if ((rmsValues[f] as number) > thresholdRms) {
      voicedFlags[f] = 1
      voicedFrames += 1
    }
  }

  // Extract raw contiguous voiced spans, bridging brief intra-word pauses.
  const rawSpans: Array<{ startFrame: number; endFrame: number }> = []
  let activeStart = -1
  for (let f = 0; f < frameCount; f += 1) {
    if (voicedFlags[f] === 1) {
      if (activeStart === -1) activeStart = f
    } else if (activeStart !== -1) {
      rawSpans.push({ startFrame: activeStart, endFrame: f - 1 })
      activeStart = -1
    }
  }
  if (activeStart !== -1) {
    rawSpans.push({ startFrame: activeStart, endFrame: frameCount - 1 })
  }

  const mergedSpans: Array<{ startFrame: number; endFrame: number }> = []
  for (const span of rawSpans) {
    const prev = mergedSpans[mergedSpans.length - 1]
    if (prev && span.startFrame - prev.endFrame - 1 <= mergeGapFrames) {
      prev.endFrame = span.endFrame
    } else {
      mergedSpans.push({ ...span })
    }
  }

  const segments: VadSpeechSegment[] = []
  for (const span of mergedSpans) {
    if (span.endFrame - span.startFrame + 1 < minSegmentFrames) continue
    const startSample = span.startFrame * hopSize
    const endSample = Math.min(samples.length, span.endFrame * hopSize + frameSize)
    segments.push({
      startSec: startSample / sampleRate,
      endSec: endSample / sampleRate,
      startSample,
      endSample
    })
  }

  return {
    hasSpeech: segments.length > 0,
    durationSec,
    noiseFloorRms,
    thresholdRms,
    voicedRatio: frameCount > 0 ? voicedFrames / frameCount : 0,
    segments
  }
}

/**
 * Triggers per-segment recovery for clips >= 5.0s with >= 2 voiced segments when batch
 * decoding looks truncated (`wordCount <= 2`, `wordsPerSec < 0.9`, or `wordCount <= segmentCount + 2`).
 */
export function shouldRecoverMissingSegments(input: MissingSegmentRecoveryInput): boolean {
  const { durationSec, wordCount, vadSegments } = input
  if (!Number.isFinite(durationSec) || durationSec < 5.0) return false
  if (vadSegments.length < 2) return false
  if (wordCount <= 2) return true
  const wordsPerSec = wordCount / durationSec
  if (wordsPerSec < 0.9) return true
  if (wordCount <= vadSegments.length + 2) return true
  return false
}

export const PauseSegmenter = {
  applyPauseSegmentation,
  annotateShortPauses,
  analyzePreAsrSpeechGate,
  shouldRecoverMissingSegments
} as const
