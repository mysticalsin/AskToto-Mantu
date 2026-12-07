/** When a dictation may unload the recognizer it warmed. A shared meeting or import keeps it. */

/** Long enough that a pause between sentences does not cold-load the recognizer. */
export const DICTATION_MODEL_RELEASE_MS = 60_000

const SETTLED = new Set(['idle', 'done', 'failed', 'off'])

export function dictationReleaseDelayMs(input: {
  warmed: boolean
  meetingOrImportBusy: boolean
  voiceBusy: boolean
  state: string
}): number | null {
  if (!input.warmed || input.meetingOrImportBusy || input.voiceBusy) return null
  if (!SETTLED.has(input.state)) return null
  return DICTATION_MODEL_RELEASE_MS
}

/** Look again later when a meeting, an import, or a voice turn still holds the recognizer. */
export function dictationReleaseRetryMs(input: {
  warmed: boolean
  meetingOrImportBusy: boolean
  voiceBusy: boolean
  state: string
}): number | null {
  if (!input.warmed || !SETTLED.has(input.state)) return null
  if (!input.meetingOrImportBusy && !input.voiceBusy) return null
  return DICTATION_MODEL_RELEASE_MS
}
