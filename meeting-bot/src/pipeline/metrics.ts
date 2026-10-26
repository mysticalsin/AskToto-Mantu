import type { TranscriptChunk } from '../core/types'

export interface SpeakerMetrics {
  speaker: string
  speakingMs: number
  talkRatio: number
  words: number
  paceWpm: number
  questions: number
}
export interface MeetingMetrics {
  totalSpeakingMs: number
  speakers: SpeakerMetrics[]
  overallPaceWpm: number
  questions: number
  longestMonologue: { speaker: string; ms: number } | null
}

/** Consecutive segments by one speaker closer than this are one monologue. */
export const MONOLOGUE_GAP_MS = 2_000

export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
}

/** A question is a sentence that ends in a question mark (including the Spanish/Arabic/full-width forms). */
export function countQuestions(text: string): number {
  const m = text.match(/[^.!?¿？]*[?？]/g)
  return m ? m.filter((s) => /[\p{L}\p{N}]/u.test(s)).length : 0
}

const round = (n: number, d = 2): number => Math.round(n * 10 ** d) / 10 ** d

export function computeMetrics(segments: TranscriptChunk[]): MeetingMetrics {
  const ordered = [...segments].sort((a, b) => a.startMs - b.startMs || a.seq - b.seq)
  const by = new Map<string, { ms: number; words: number; questions: number }>()
  for (const s of ordered) {
    const who = s.speaker ?? 'Unknown'
    const e = by.get(who) ?? { ms: 0, words: 0, questions: 0 }
    e.ms += Math.max(0, s.endMs - s.startMs)
    e.words += countWords(s.text)
    e.questions += countQuestions(s.text)
    by.set(who, e)
  }
  const total = [...by.values()].reduce((a, e) => a + e.ms, 0)
  const speakers: SpeakerMetrics[] = [...by.entries()]
    .map(([speaker, e]) => ({
      speaker,
      speakingMs: e.ms,
      talkRatio: total > 0 ? round(e.ms / total, 4) : 0,
      words: e.words,
      paceWpm: e.ms > 0 ? round(e.words / (e.ms / 60_000), 1) : 0,
      questions: e.questions
    }))
    .sort((a, b) => b.speakingMs - a.speakingMs || a.speaker.localeCompare(b.speaker))

  let longest: { speaker: string; ms: number } | null = null
  let cur: { speaker: string; startMs: number; endMs: number } | null = null
  const close = (): void => {
    if (!cur) return
    const ms = cur.endMs - cur.startMs
    if (!longest || ms > longest.ms) longest = { speaker: cur.speaker, ms }
  }
  for (const s of ordered) {
    const who = s.speaker ?? 'Unknown'
    if (cur && cur.speaker === who && s.startMs - cur.endMs <= MONOLOGUE_GAP_MS) {
      cur.endMs = Math.max(cur.endMs, s.endMs)
    } else {
      close()
      cur = { speaker: who, startMs: s.startMs, endMs: s.endMs }
    }
  }
  close()

  const words = [...by.values()].reduce((a, e) => a + e.words, 0)
  return {
    totalSpeakingMs: total,
    speakers,
    overallPaceWpm: total > 0 ? round(words / (total / 60_000), 1) : 0,
    questions: [...by.values()].reduce((a, e) => a + e.questions, 0),
    longestMonologue: longest
  }
}
