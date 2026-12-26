/**
 * Dismissed field suggestions (FRI-02, BRAIN-FR-25). Pure helpers shared by main, the renderer and the brain schema.
 *
 * A reviewer's dismissal is a human decision about machine-derived meeting content, so the content itself is never
 * stored with it: a field keeps `dismissed`, a list of salted fingerprints of the values it rejected (matching
 * happens in the main process, which holds the salt). Main also derives two markers from that list, so readers that
 * cannot fingerprint (the record page, the dashboard, retraction) stay correct: `suppressed` on the field when its own
 * current value is dismissed, and `dismissed: true` on a superseded entry whose value is dismissed.
 */

/** Most dismissed fingerprints one field remembers; the oldest is dropped first. */
export const DISMISSED_VALUES_MAX = 10

/** The shape of a stored fingerprint (`fp1:` plus 24 hex characters). */
export const DISMISS_FINGERPRINT_RE = /^fp1:[0-9a-f]{24}$/

export function isDismissFingerprint(value: unknown): value is string {
  return typeof value === 'string' && DISMISS_FINGERPRINT_RE.test(value)
}

/** One identity rule for provenant values: an amount is {value, currency}, a velocity is {signal, evidence}, anything
 *  else compares as itself. It is the input of the fingerprint, never stored. */
export function provenantValueKey(value: unknown): string {
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>
    if ('currency' in v) return JSON.stringify(['amount', v.value, v.currency])
    if ('signal' in v) return JSON.stringify(['velocity', v.signal, v.evidence])
  }
  return JSON.stringify(['plain', value ?? null])
}

/** A machine suggestion the reviewer dismissed: still `extracted` and marked `suppressed` by the host. A human pin,
 *  edit or verification always wins (state is no longer extracted). */
export function isDismissedSuggestion(
  field: { state?: string; value: unknown; suppressed?: boolean; dismissed?: readonly unknown[] } | undefined
): boolean {
  return !!field && (field.state ?? 'extracted') === 'extracted' && field.suppressed === true
}

/** The plain field mirrored from a provenance sidecar. A dismissed suggestion shows the field's schema default
 *  (`empty`), so a value the reviewer rejected never reaches any reader of the plain field. */
export function mirrorProvenant<T>(
  field: { state?: string; value: T; suppressed?: boolean; dismissed?: readonly unknown[] },
  empty: T
): T {
  return isDismissedSuggestion(field) ? empty : field.value
}

/** `deal.velocity`'s schema default: the absence of a hard date, not a competing fact. */
export const EMPTY_VELOCITY = { signal: 'no-hard-date-found', evidence: '' } as const

/** Union of two dismissed lists (newest last), capped at DISMISSED_VALUES_MAX; undefined when both are empty. */
export function unionDismissed<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): T[] | undefined {
  const out: T[] = []
  for (const v of [...(a ?? []), ...(b ?? [])]) if (!out.includes(v)) out.push(v)
  return out.length ? out.slice(-DISMISSED_VALUES_MAX) : undefined
}

/** The field as a reader should see it: a dismissed suggestion reads as never extracted. */
export function visibleProvenantField<
  F extends { state?: string; value: unknown; suppressed?: boolean; dismissed?: readonly unknown[] }
>(field: F | undefined): F | undefined {
  return isDismissedSuggestion(field) ? undefined : field
}
