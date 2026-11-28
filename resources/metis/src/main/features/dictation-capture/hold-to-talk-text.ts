/**
 * Hold to talk types the user's words. It does not name a speaker and it does not write a meeting line.
 * A recognizer that prefixes a speaker label is reduced to the words.
 */
const SPEAKER_PREFIX = /^(?:speaker|unknown speaker)\s+\d+\s*:\s*/i

export function holdToTalkText(raw: string): string {
  let text = raw.replace(/\s+/g, ' ').trim()
  while (SPEAKER_PREFIX.test(text)) text = text.replace(SPEAKER_PREFIX, '').trim()
  return text
}
