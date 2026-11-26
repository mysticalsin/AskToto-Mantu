/**
 * Dismissed field suggestions (feature 001, specs/001-dismiss-field-suggestion). Pure helpers shared by main, the
 * renderer and the schema in ./brain: a provenant field remembers the values a reviewer dismissed, and an `extracted`
 * value on that list is neither pending review nor shown.
 */

/** Most dismissed values one field remembers; the oldest is dropped first. */
export const DISMISSED_VALUES_MAX = 10

/** One identity rule for provenant values, matching main's eqStrict / eqVelocity / eqAmount: an amount is
 *  {value, currency}, a velocity is {signal, evidence}, anything else compares as itself. Pure, so the renderer and
 *  the Intelligence dashboard can use it too. */
export function provenantValueKey(value: unknown): string {
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>
    if ('currency' in v) return JSON.stringify(['amount', v.value, v.currency])
    if ('signal' in v) return JSON.stringify(['velocity', v.signal, v.evidence])
  }
  return JSON.stringify(['plain', value ?? null])
}

/** True when `value` is one the reviewer dismissed for this field. */
export function isDismissedValue(dismissed: readonly unknown[] | undefined, value: unknown): boolean {
  if (!dismissed || dismissed.length === 0) return false
  const key = provenantValueKey(value)
  return dismissed.some((d) => provenantValueKey(d) === key)
}

/** A machine suggestion the reviewer dismissed: still `extracted`, and its own value is in its `dismissed` list.
 *  Neither pending review nor shown. A human pin, edit or verification always wins (state is no longer extracted). */
export function isDismissedSuggestion(
  field: { state?: string; value: unknown; dismissed?: readonly unknown[] } | undefined
): boolean {
  return !!field && (field.state ?? 'extracted') === 'extracted' && isDismissedValue(field.dismissed, field.value)
}

/** The plain field mirrored from a provenance sidecar. A dismissed suggestion shows the field's schema default
 *  (`empty`) instead, so a value the reviewer rejected never reaches any reader of the plain field. */
export function mirrorProvenant<T>(field: { state?: string; value: T; dismissed?: readonly unknown[] }, empty: T): T {
  return isDismissedSuggestion(field) ? empty : field.value
}

/** `deal.velocity`'s schema default: the absence of a hard date, not a competing fact. */
export const EMPTY_VELOCITY = { signal: 'no-hard-date-found', evidence: '' } as const

/** Union of two dismissed lists (newest last), capped at DISMISSED_VALUES_MAX; undefined when both are empty. */
export function unionDismissed<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): T[] | undefined {
  const out: T[] = []
  for (const v of [...(a ?? []), ...(b ?? [])]) if (!isDismissedValue(out, v)) out.push(v)
  return out.length ? out.slice(-DISMISSED_VALUES_MAX) : undefined
}

/** The field as a reader should see it: a dismissed suggestion reads as never extracted. */
export function visibleProvenantField<F extends { state?: string; value: unknown; dismissed?: readonly unknown[] }>(
  field: F | undefined
): F | undefined {
  return isDismissedSuggestion(field) ? undefined : field
}
