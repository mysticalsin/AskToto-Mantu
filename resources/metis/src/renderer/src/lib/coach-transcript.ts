/**
 * The cloud coach receives spoken words only. Channel labels (THEM, YOU, SPEAKER)
 * and person names that transcriptToText puts on those lines stay out of the request.
 */

const LANGUAGE_SWITCH = /^\[conversation switches to .+\]$/
const CHANNEL_LABEL = /^(?:THEM|YOU|SPEAKER)(?: \([^)\r\n]+\))?: (.*)$/
const NAMED_SPEAKER = /^([^:\r\n]{1,80}): (.*)$/

/** Drop transcriptToText labels and names. Leave an already plain utterance unchanged. */
export function coachTranscriptText(rendered: string, _knownNames: readonly string[] = []): string {
  const kept: string[] = []
  for (const line of rendered.split('\n')) {
    if (LANGUAGE_SWITCH.test(line)) continue
    const channel = CHANNEL_LABEL.exec(line)
    if (channel) {
      kept.push(channel[1])
      continue
    }
    const named = NAMED_SPEAKER.exec(line)
    if (named) {
      kept.push(named[2])
      continue
    }
    kept.push(line)
  }
  return kept.join('\n').trim()
}

/** Full coach prompt. Empty when the transcript has no spoken words left. */
export function coachRequestPrompt(
  instructions: string,
  renderedTranscript: string,
  knownNames: readonly string[] = []
): string {
  const text = coachTranscriptText(renderedTranscript, knownNames)
  if (!text) return ''
  return `${instructions}\n\nTranscript:\n"""\n${text}\n"""`
}
