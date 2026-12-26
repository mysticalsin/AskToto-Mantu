/**
 * French decode hint for an import and for the careful redecode.
 * The only tag sent to the host is `fr`. Meeting text is never logged.
 */
import { resolveFrenchLanguageHint } from '../shared/asr-decode-bias'

export function importParakeetLanguage(language: unknown): { language: 'fr' } | undefined {
  if (typeof language !== 'string') return undefined
  const hint = resolveFrenchLanguageHint({ session: language, detected: language })
  return hint ? { language: hint } : undefined
}

export interface CarefulFrenchInput {
  meetingLanguage?: string | null
  session?: string | null
  osLocale?: string | null
}

/** French when the saved meeting, the session pin, or the OS locale says French. */
export function carefulFrenchRequest(input: CarefulFrenchInput): { language: 'fr' } | undefined {
  const hint = resolveFrenchLanguageHint({
    session: input.session,
    osLocale: input.osLocale,
    detected: input.meetingLanguage
  })
  return hint ? { language: hint } : undefined
}

/** Unique majority of saved line languages. A tie or an untagged meeting stays unhinted. */
export function majorityTranscriptLanguage(lines: readonly { lang?: string | null }[]): string | null {
  const counts = new Map<string, number>()
  for (const line of lines) {
    if (typeof line.lang !== 'string') continue
    const lang = line.lang.trim()
    if (!lang) continue
    counts.set(lang, (counts.get(lang) ?? 0) + 1)
  }
  let best: string | null = null
  let bestCount = 0
  let tied = false
  for (const [lang, count] of counts) {
    if (count > bestCount) {
      best = lang
      bestCount = count
      tied = false
    } else if (count === bestCount) {
      tied = true
    }
  }
  return best && !tied ? best : null
}
