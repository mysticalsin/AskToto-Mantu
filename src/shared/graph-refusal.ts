import type { Settings } from './ipc'

/**
 * Task MI-5: why these settings allow no knowledge graph, or null. Transcripts are encrypted and there is no readable
 * substitute to point graphify at. With `publishBrainPages` on, the build reads the plaintext `wiki/` mirror instead
 * (canonical, CRM-corrected names). It is a fact of the settings, not the result of a build: the build and the card in
 * Settings both ask here each time, and nobody keeps the answer.
 */
export function graphifyRefusalReason(s: Pick<Settings, 'encryptTranscripts' | 'publishBrainPages'>): string | null {
  if (s.encryptTranscripts && !s.publishBrainPages) {
    return 'Knowledge graph is unavailable while at-rest encryption is on (your notes are encrypted on disk). Turn on "Publish meeting intelligence" in Settings to build it from the plaintext wiki mirror instead.'
  }
  return null
}

/** A company lock is not the person's to undo, so the sentence asks for nothing. */
export function refusalFor(refusal: string, lockedKeys: readonly string[]): string {
  if (!lockedKeys.includes('publishBrainPages')) return refusal
  return refusal.replace(/Turn on .*$/, 'Your organization turned "Publish meeting intelligence" off.')
}
