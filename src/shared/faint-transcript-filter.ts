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
  'bye',
  // French
  'merci',
  'merci beaucoup',
  'merci d avoir regarde',
  'merci de votre attention',
  'au revoir',
  // Portuguese
  'obrigado',
  'obrigada',
  'muito obrigado',
  'muito obrigada',
  'obrigado por assistir',
  'obrigada por assistir',
  'tchau',
  // Spanish
  'gracias',
  'muchas gracias',
  'gracias por ver',
  'gracias por ver el video',
  'gracias por su atencion',
  'suscribete',
  'adios'
])

const STOCK_PREFIXES = [
  'subtitles by',
  'subtitled by',
  'captions by',
  'transcribed by',
  'translated by',
  'sous titres realises par',
  'sous titrage',
  'legendas por',
  'legendas pela comunidade',
  'subtitulos por',
  'subtitulos realizados por'
]

/** True when stock phrases tile the whole line ("Thank you. Thanks for watching."). */
function coveredByStockPhrases(tokens: string[]): boolean {
  const n = tokens.length
  if (n === 0) return false
  const reach: boolean[] = [true]
  for (let start = 0; start < n; start++) {
    if (!reach[start]) continue
    let phrase = ''
    const last = Math.min(n, start + 8)
    for (let end = start; end < last; end++) {
      phrase = phrase.length === 0 ? tokens[end]! : `${phrase} ${tokens[end]}`
      if (STOCK_PHRASES.has(phrase)) reach[end + 1] = true
    }
  }
  return reach[n] === true
}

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
  if (coveredByStockPhrases(tokens)) return true
  if (STOCK_PREFIXES.some((prefix) => joined.startsWith(prefix))) return true
  if (tokens.length < 2 || vocabulary.length === 0) return false
  const vocab = new Set(vocabulary.flatMap(words))
  return tokens.every((token) => vocab.has(token))
}
