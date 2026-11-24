/**
 * Drops transcript lines that a recognizer invents on very quiet audio: stock sign-off and credit phrases,
 * or a line that only echoes the vocabulary list it was primed with. Pure, no I/O.
 *
 * The check applies ONLY when the source audio was faint. The same words spoken at a normal level are real
 * speech and are never touched, so a genuine "Thank you." from a clear recording always survives.
 */

/** Chunk RMS (full scale -1..1) below which the source audio counts as faint. Normal speech sits near 0.05. */
export const FAINT_AUDIO_RMS = 0.01

const STOCK_PHRASES = new Set([
  'thank you',
  'thanks',
  'thanks for watching',
  'thanks for listening',
  'thank you for watching',
  'thank you for listening',
  'please subscribe',
  'bye'
])

const STOCK_PREFIXES = ['subtitles by', 'subtitled by', 'captions by', 'transcribed by', 'translated by']

function words(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

export function isFaintAudioHallucination(text: string, audioRms: number, vocabulary: readonly string[] = []): boolean {
  if (!(audioRms < FAINT_AUDIO_RMS)) return false
  const tokens = words(text)
  if (tokens.length === 0) return false
  const joined = tokens.join(' ')
  if (STOCK_PHRASES.has(joined)) return true
  if (STOCK_PREFIXES.some((prefix) => joined.startsWith(prefix))) return true
  if (tokens.length < 2 || vocabulary.length === 0) return false
  const vocab = new Set(vocabulary.flatMap(words))
  return tokens.every((token) => vocab.has(token))
}
