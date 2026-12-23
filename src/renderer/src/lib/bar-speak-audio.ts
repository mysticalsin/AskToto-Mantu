/**
 * The audio, text and teardown helpers of the speak-to-write controller.
 */
export const BAR_SPEAK_TARGET_SAMPLE_RATE = 16_000
export const BAR_SPEAK_MAX_SECONDS = 30
export const BAR_SPEAK_MAX_SAMPLES = BAR_SPEAK_TARGET_SAMPLE_RATE * BAR_SPEAK_MAX_SECONDS

/** A voice memo's limit, and the size of the pieces it is decoded in (the engines take 30 s at most per call). */
export const VOICE_MEMO_MAX_MS = 10 * 60_000
export const VOICE_MEMO_SEGMENT_MS = 25_000

export type SpeakFeedReply =
  | string
  | { text?: string; name?: string; echo?: boolean; separation?: 'warming' | 'unavailable' }
  | null
  | undefined

/** Joins trimmed spoken text onto an existing input string with a single space when needed. */
export function appendSpokenText(existing: string, transcript: string): string {
  const spoken = transcript.trim()
  if (!spoken) return existing
  if (!existing) return spoken
  return /\s$/.test(existing) ? `${existing}${spoken}` : `${existing} ${spoken}`
}

/** Resamples mono PCM to 16,000 Hz using linear interpolation, capped at 30 seconds. */
export function downsampleTo16kMono(input: Float32Array, inputSampleRate: number): Float32Array {
  if (input.length === 0 || !Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
    return new Float32Array(0)
  }
  if (inputSampleRate === BAR_SPEAK_TARGET_SAMPLE_RATE) {
    return input.slice(0, BAR_SPEAK_MAX_SAMPLES)
  }
  const ratio = inputSampleRate / BAR_SPEAK_TARGET_SAMPLE_RATE
  const outLength = Math.min(BAR_SPEAK_MAX_SAMPLES, Math.max(1, Math.floor(input.length / ratio)))
  const out = new Float32Array(outLength)
  for (let i = 0; i < outLength; i += 1) {
    const srcPos = i * ratio
    const lo = Math.floor(srcPos)
    const hi = Math.min(lo + 1, input.length - 1)
    const frac = srcPos - lo
    out[i] = input[lo] + (input[hi] - input[lo]) * frac
  }
  return out
}

/** Extracts clean text from a parakeetFeed or appleSpeechFeed response. */
export function extractSpeakFeedText(reply: SpeakFeedReply): string {
  if (typeof reply === 'string') return reply.trim()
  if (reply && typeof reply === 'object' && typeof reply.text === 'string') {
    return reply.text.trim()
  }
  return ''
}

export function mergeChunks(chunks: Float32Array[], maxRawSamples: number): Float32Array {
  let total = 0
  for (const chunk of chunks) {
    total += chunk.length
    if (total >= maxRawSamples) {
      total = maxRawSamples
      break
    }
  }
  if (total === 0) return new Float32Array(0)
  const out = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    if (offset >= total) break
    const take = Math.min(chunk.length, total - offset)
    out.set(chunk.subarray(0, take), offset)
    offset += take
  }
  return out
}

/**
 * Where to end a piece: the quietest 200 ms in its last five seconds, so a word is not cut in two.
 */
export function quietestCut(samples: Float32Array, sampleRate: number): number {
  const frame = Math.max(1, Math.round(sampleRate / 5))
  let best = samples.length
  let bestEnergy = Number.POSITIVE_INFINITY
  for (let end = samples.length; end - frame >= Math.max(0, samples.length - sampleRate * 5); end -= frame) {
    let energy = 0
    for (let i = end - frame; i < end; i += 1) energy += (samples[i] as number) * (samples[i] as number)
    if (energy < bestEnergy) {
      bestEnergy = energy
      best = end - (frame >> 1)
    }
  }
  return best
}

export function stopMediaTracks(stream: { getTracks: () => Array<{ stop: () => void }> } | null): void {
  if (!stream) return
  try {
    for (const track of stream.getTracks()) {
      try {
        track.stop()
      } catch {
        /* track already stopped */
      }
    }
  } catch {
    /* ignore stream teardown failure */
  }
}

export function disconnectNode(node: { disconnect?: () => void } | null): void {
  if (!node) return
  try {
    node.disconnect?.()
  } catch {
    /* ignore */
  }
}

export function closeAudioContext(ctx: { close: () => unknown }): void {
  try {
    void Promise.resolve(ctx.close()).catch(() => undefined)
  } catch {
    /* ignore close errors */
  }
}
