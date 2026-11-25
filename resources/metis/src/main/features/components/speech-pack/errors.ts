export type SpeechPackErrorKind = 'offline' | 'disk' | 'tamper' | 'captive' | 'http' | 'cancelled' | 'policy'

/** A terminal failure. Carries a kind and byte counts only — never a path, URL body or user content. */
export class SpeechPackError extends Error {
  constructor(
    readonly kind: SpeechPackErrorKind,
    message: string,
    readonly requiredBytes?: number,
    readonly freeBytes?: number,
    /** Content-free cause for the audit trail; the message stays the stable, user-facing mapping key. */
    readonly detail?: string
  ) {
    super(message)
    this.name = 'SpeechPackError'
  }
}
