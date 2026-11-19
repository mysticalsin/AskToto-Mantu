/** What a speaker label carries from main to the renderer on a feed reply (parakeet, apple speech, speaker embed). */
export interface SpeakerFeedLabel {
  name?: string
  /** The name is a best guess; the line shows "(not sure)". Omitted when the label is confident. */
  unsure?: boolean
  /** Labels main merged since its last reply: absorbed label -> surviving label. */
  relabel?: Record<string, string>
  echo?: boolean
}

/** Map one label from the speaker helper to its wire shape. Null (no label) is the empty object, and an echo window
 *  carries nothing but `echo`: its name and source mean nothing. */
export function toSpeakerFeedLabel(
  label: {
    name: string
    confidence: 'high' | 'low'
    echo?: boolean
    relabel?: Record<string, string>
  } | null
): SpeakerFeedLabel {
  if (!label) return {}
  if (label.echo) return { echo: true }
  return {
    name: label.name,
    ...(label.confidence === 'low' ? { unsure: true } : {}),
    ...(label.relabel && Object.keys(label.relabel).length > 0 ? { relabel: label.relabel } : {})
  }
}
