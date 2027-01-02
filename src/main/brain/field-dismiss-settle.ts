import type { ProvenantField } from '@shared/brain'
import {
  DISMISSED_VALUES_MAX,
  isDismissFingerprint,
  provenantValueKey,
  unionDismissed
} from '@shared/provenance-dismiss'
import { pushSuperseded } from './store'
import type { DismissFp } from './field-dismiss-fp'

// FRI-02: the one place that turns a field's dismissed fingerprints into its derived state. Every writer of a
// provenant field (extraction merge, entity merge, dismiss) ends here, so the state is a function of the set of
// sightings and the set of dismissals, never of the order they arrived in, and live equals rebuild.

const sameValue = (a: unknown, b: unknown): boolean => provenantValueKey(a) === provenantValueKey(b)

/** Migrate raw values (written before fingerprints) to fingerprints. A raw entry stays only while no salt exists. */
export function migrateDismissed(list: readonly unknown[] | undefined, fp: DismissFp): unknown[] | undefined {
  if (!list?.length) return undefined
  const mapped = list.map((d) => (isDismissFingerprint(d) ? d : fp(d) || d))
  return unionDismissed(mapped, undefined)
}

/** Does `value` match one dismissed entry (a fingerprint, or a raw legacy value while no salt exists)? */
export function isDismissedBy(list: readonly unknown[] | undefined, value: unknown, fp: DismissFp): boolean {
  if (!list?.length) return false
  const mine = fp(value)
  return list.some((d) => (isDismissFingerprint(d) ? d === mine : sameValue(d, value)))
}

/** Add one fingerprint to a field's dismissed list, keeping the cap. */
export function withDismissed<T>(field: ProvenantField<T>, fingerprint: string, fp: DismissFp): ProvenantField<T> {
  const list = unionDismissed(migrateDismissed(field.dismissed, fp), [fingerprint])
  return { ...field, ...(list ? { dismissed: list.slice(-DISMISSED_VALUES_MAX) } : {}) }
}

/**
 * Derive the field's dismissal state. When the current `extracted` value is dismissed, the best superseded value
 * that is not dismissed becomes current (the dismissed one joins the history); with none left the field is
 * `suppressed`. While the salt cannot be read the field is returned as it is: the state is not re-derived, so a
 * transient read failure never writes a dismissed value back as pending.
 */
export function settleDismissals<T>(field: ProvenantField<T>, fp: DismissFp): ProvenantField<T> {
  if (field.dismissed?.length && fp.blocked()) return field
  const list = migrateDismissed(field.dismissed, fp)
  const { suppressed: _s, dismissed: _d, ...rest } = field
  const plain = (e: ProvenantField<T>['superseded'][number]): ProvenantField<T>['superseded'][number] => {
    const { dismissed: _flag, ...entry } = e
    return entry
  }
  if (!list) return { ...rest, superseded: field.superseded.map(plain) }
  const hit = (v: unknown): boolean => isDismissedBy(list, v, fp)
  let cur: ProvenantField<T> = { ...rest, superseded: field.superseded.map(plain), dismissed: list }
  if (cur.state === 'extracted' && hit(cur.value)) {
    const next = cur.superseded.find((e) => !hit(e.value))
    if (next) {
      const others = cur.superseded.filter((e) => e !== next)
      const demoted = { value: cur.value, date: cur.date, source_file: cur.source_file, confidence: cur.confidence }
      const { quote: _q, ...noQuote } = cur
      cur = {
        ...noQuote,
        value: next.value,
        date: next.date,
        source_file: next.source_file,
        confidence: next.confidence ?? 'INFERRED',
        // No source and not inferred is a value the user typed; a migrated value of unknown origin is inferred.
        state: next.source_file === '' && next.confidence !== 'INFERRED' ? 'pinned' : 'extracted',
        superseded: pushSuperseded(others, demoted, next.value, sameValue)
      }
    }
  }
  return {
    ...cur,
    superseded: cur.superseded.map((e) => (hit(e.value) ? { ...e, dismissed: true as const } : e)),
    ...(cur.state === 'extracted' && hit(cur.value) ? { suppressed: true as const } : {})
  }
}
