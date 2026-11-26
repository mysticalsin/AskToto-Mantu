import { CHUNK_MS } from '../core/types'
import type { AudioChunk, AudioFrame } from '../core/types'

const MIXED = '__mixed__'
const SAMPLE_RATE = 16_000

interface Stream {
  speakerId: string | null
  startMs: number
  frames: Int16Array[]
  samples: number
}

function frameMs(samples: number): number {
  return (samples / SAMPLE_RATE) * 1000
}

function concat(frames: Int16Array[], samples: number): Int16Array {
  const out = new Int16Array(samples)
  let o = 0
  for (const f of frames) {
    out.set(f, o)
    o += f.length
  }
  return out
}

/**
 * Batches frames into ~5 s chunks, one stream per speaker (or one mixed stream when the adapter gives no
 * speaker). A chunk is cut when the stream has accumulated at least `chunkMs` of audio. The chunker holds audio
 * only in memory; drop() discards it without emitting.
 */
export class Chunker {
  private readonly streams = new Map<string, Stream>()

  constructor(private readonly chunkMs: number = CHUNK_MS) {}

  push(frame: AudioFrame): AudioChunk[] {
    const key = frame.speakerId ?? MIXED
    let s = this.streams.get(key)
    if (!s) {
      s = { speakerId: frame.speakerId, startMs: frame.atMs, frames: [], samples: 0 }
      this.streams.set(key, s)
    }
    s.frames.push(frame.pcm16)
    s.samples += frame.pcm16.length
    if (frameMs(s.samples) >= this.chunkMs) {
      this.streams.delete(key)
      return [this.cut(key, s)]
    }
    return []
  }

  /** Emit whatever is buffered (normal end of meeting only). Ordered by start time. */
  flush(): AudioChunk[] {
    const out = [...this.streams.entries()].filter(([, s]) => s.samples > 0).map(([k, s]) => this.cut(k, s))
    this.streams.clear()
    return out.sort((a, b) => a.startMs - b.startMs)
  }

  /** Discard everything buffered. Returns the number of samples dropped (for content-free accounting). */
  drop(): number {
    let n = 0
    for (const s of this.streams.values()) n += s.samples
    this.streams.clear()
    return n
  }

  bufferedSamples(): number {
    let n = 0
    for (const s of this.streams.values()) n += s.samples
    return n
  }

  private cut(key: string, s: Stream): AudioChunk {
    return {
      streamKey: key,
      speakerId: s.speakerId,
      startMs: s.startMs,
      endMs: Math.round(s.startMs + frameMs(s.samples)),
      pcm16: concat(s.frames, s.samples)
    }
  }
}
