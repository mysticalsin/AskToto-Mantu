// The speech the weak-PC proof plays into the microphone, and the score of what the app saved.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Synthetic recordings already in the repository: English, French, English, about 60 seconds.
export const CLIP_IDS = ['en-us-clean', 'fr-fr-clean', 'en-uk-clean']
// A passage is lost when this many reference words, mostly in a row, have no match.
const LOST_RUN = 10
const LOST_DENSITY = 0.8

export function normaliseWords(text) {
  return String(text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
}

/** Word error rate, plus the reference words that sit in missing passages (word alignment). */
export function scoreTranscript(reference, hypothesis) {
  const a = normaliseWords(reference)
  const b = normaliseWords(hypothesis)
  const d = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  )
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] !== b[j - 1] ? 1 : 0))
    }
  }
  const matched = new Array(a.length).fill(false)
  for (let i = a.length, j = b.length; i > 0 && j > 0; ) {
    const same = a[i - 1] === b[j - 1]
    if (d[i][j] === d[i - 1][j - 1] + (same ? 0 : 1)) {
      matched[i - 1] = same
      i--
      j--
    } else if (d[i][j] === d[i - 1][j] + 1) i--
    else j--
  }
  // An alignment may pair a stray "the" inside a dropped passage, so passages are joined across one or two such
  // hits. Scattered recognition errors never get dense enough to count.
  const misses = matched.flatMap((hit, index) => (hit ? [] : [index]))
  let wordsLost = 0
  let longestMissedRun = 0
  for (let start = 0, end = 1; start < misses.length; start = end, end++) {
    while (end < misses.length && misses[end] - misses[end - 1] <= 3) end++
    const missed = end - start
    const span = misses[end - 1] - misses[start] + 1
    longestMissedRun = Math.max(longestMissedRun, missed)
    if (missed >= LOST_RUN && missed / span >= LOST_DENSITY) wordsLost += missed
  }
  const wer = a.length ? d[a.length][b.length] / a.length : 0
  return { words: a.length, wer: Math.round(wer * 1000) / 1000, wordsLost, longestMissedRun }
}

/** A 16-bit mono WAV of the clips, with silence before the first and between them. */
export function wavFromClips(clips, { leadSeconds = 0.5, gapSeconds = 1, sampleRate = 16000 } = {}) {
  const lead = Math.round(leadSeconds * sampleRate)
  const gap = Math.round(gapSeconds * sampleRate)
  const samples = clips.reduce((sum, clip) => sum + clip.length, lead + gap * Math.max(0, clips.length - 1))
  const wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF', 0, 'ascii')
  wav.writeUInt32LE(36 + samples * 2, 4)
  wav.write('WAVEfmt ', 8, 'ascii')
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(sampleRate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36, 'ascii')
  wav.writeUInt32LE(samples * 2, 40)
  let offset = 44 + lead * 2
  for (const clip of clips) {
    for (const sample of clip) {
      wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), offset)
      offset += 2
    }
    offset += gap * 2
  }
  return wav
}

export function loadSpeech(repoRoot) {
  const bench = join(repoRoot, 'test-fixtures', 'asr-bench')
  const manifest = JSON.parse(readFileSync(join(bench, 'manifest.json'), 'utf8'))
  const picked = CLIP_IDS.map((id) => {
    const clip = manifest.clips.find((entry) => entry.id === id)
    if (!clip) throw new Error(`the speech clip ${id} is not in the manifest`)
    const bytes = readFileSync(join(bench, 'pcm', `${id}.f32`))
    const samples = new Float32Array(bytes.length / 4)
    for (let i = 0; i < samples.length; i++) samples[i] = bytes.readFloatLE(i * 4)
    return { samples, reference: clip.reference }
  })
  const wav = wavFromClips(picked.map((clip) => clip.samples))
  return {
    wav,
    reference: picked.map((clip) => clip.reference).join(' '),
    speechSeconds: picked.reduce((sum, clip) => sum + clip.samples.length, 0) / manifest.sampleRate,
    fileSeconds: (wav.length - 44) / 2 / manifest.sampleRate
  }
}
