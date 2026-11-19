import type { CaptureSelectionOutcome } from './listen-capture-state'

/**
 * The live recording chip's tooltip in plain words (feature 003 FR-009). Sample rates, channel counts, engine and
 * model names stay out of the bar; Settings shows them for diagnostics.
 */
export function liveChipTitle(input: {
  paused: boolean
  degradedNote?: string | null
  selectionOutcome?: CaptureSelectionOutcome | null
  recognizer?: { languageMode: string; language: string | null } | null
}): string | undefined {
  if (input.paused) return undefined
  const parts: string[] = []
  if (input.degradedNote) parts.push(input.degradedNote)
  switch (input.selectionOutcome) {
    case 'requested-device':
      parts.push('Listening with the microphone you chose.')
      break
    case 'system-default':
      parts.push('Listening with your default microphone.')
      break
    case 'fallback-default':
      parts.push("The microphone you chose isn't available, so Métis uses your default one.")
      break
    case 'unavailable':
      parts.push('No microphone is available.')
      break
  }
  if (input.recognizer) {
    const name = languageName(input.recognizer.language)
    parts.push(
      name && (input.recognizer.languageMode === 'explicit' || input.recognizer.languageMode === 'pinned')
        ? `Transcribing in ${name}.`
        : 'Transcribing, language detected automatically.'
    )
  }
  return parts.length ? parts.join(' ') : undefined
}

function languageName(code: string | null): string | null {
  if (!code) return null
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code
  } catch {
    return code
  }
}
