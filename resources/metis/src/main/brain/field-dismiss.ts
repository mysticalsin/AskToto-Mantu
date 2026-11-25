import type { Settings } from '@shared/ipc'
import type { EntityKind } from '@shared/brain'
import { isDismissedSuggestion, provenantValueKey } from '@shared/provenance-dismiss'
import { slugify, withEntityLock } from './store'
import { appendCorrectionEntry, readCorrectionsJournalSafe } from './corrections'
import { readFieldProvenance, VALUE_CHANGED_ERROR } from './field-provenance'
import { applyFieldDismiss } from './field-dismiss-apply'
import { ensureDismissFingerprinter } from './field-dismiss-fp'

/** Dismiss the pending suggestion on one field (feature 001, Intelligence dashboard). Refused unless the field is
 *  still pending review with the value the reviewer looked at; dismissing an already-dismissed value is a no-op
 *  success. Journal-first like every other correction, so a rebuild reproduces it. */
export async function dismissEntityField(
  s: Settings,
  payload: { kind: EntityKind; id: string; field: string },
  expectedValue: unknown
): Promise<{ ok: boolean; error?: string }> {
  return withEntityLock(async () => {
    const at = new Date().toISOString()
    const target = { kind: payload.kind, id: slugify(payload.id), field: payload.field }
    const gate = await readCorrectionsJournalSafe(s)
    if (!gate.ok) return { ok: false, error: gate.error }
    const current = readFieldProvenance(s, target)
    if (!current) return { ok: false, error: `"${payload.field}" has no pending suggestion to dismiss.` }
    const sameValue = provenantValueKey(current.value) === provenantValueKey(expectedValue)
    if (isDismissedSuggestion(current) && sameValue) return { ok: true }
    if (current.state !== 'extracted') return { ok: false, error: 'This field is not pending review.' }
    if (!sameValue) return { ok: false, error: VALUE_CHANGED_ERROR }
    // Only a salted fingerprint is stored, never the value: it is meeting content (BRAIN-S1).
    let fp: Awaited<ReturnType<typeof ensureDismissFingerprinter>>
    try {
      fp = await ensureDismissFingerprinter(s)
    } catch {
      return { ok: false, error: 'Try again shortly.' }
    }
    const entryPayload = { ...target, fp: fp(current.value) }
    const pre = await applyFieldDismiss(s, entryPayload, { dryRun: true })
    if (!pre.ok) return { ok: false, error: pre.error }
    await appendCorrectionEntry(s, { seq: 0, at, kind: 'field_dismiss', payload: entryPayload }, gate)
    const r = await applyFieldDismiss(s, entryPayload)
    if (!r.ok) return { ok: false, error: r.error }
    return { ok: true }
  })
}
