/**
 * Re-route a meeting after the user changes its CallType (enterprise plan D9). The retraction itself is S1's and
 * lives on another branch, so it arrives as an injected dependency: S3 passes the real `retract`, `label` and
 * `reingest` implementations; this function owns only the order of operations and the validation.
 */
import { parseCallTypeLabel, type CallCategory } from '@shared/call-type'

export interface ReclassifyDeps {
  /** Remove everything derived from the meeting from its current store (S1 retraction). */
  retract: (file: string) => Promise<void>
  /** Persist the explicit label (source 'user') on the meeting so the next classification obeys it. */
  label: (file: string, type: { category: CallCategory; subtype?: string }) => Promise<void>
  /** Extract the meeting again; the explicit label now routes it to the new store. */
  reingest: (file: string) => Promise<void>
}

export type ReclassifyResult =
  | { ok: true; changed: boolean }
  | { ok: false; reason: 'invalid-type' | 'retract-failed' | 'label-failed' | 'reingest-failed' }

export async function reclassifyMeeting(
  meetingRef: { file: string; currentType?: string },
  newType: string,
  deps: ReclassifyDeps
): Promise<ReclassifyResult> {
  const next = parseCallTypeLabel(newType)
  if (!next) return { ok: false, reason: 'invalid-type' }
  const label = next.subtype ? `${next.category}/${next.subtype}` : next.category
  if (meetingRef.currentType && parseCallTypeLabel(meetingRef.currentType) && meetingRef.currentType === label) {
    return { ok: true, changed: false }
  }
  // Order matters: label first (so a crash between steps re-routes correctly on the next ingest), then retract
  // the old store, then re-extract into the new one.
  try {
    await deps.label(meetingRef.file, next)
  } catch {
    return { ok: false, reason: 'label-failed' }
  }
  try {
    await deps.retract(meetingRef.file)
  } catch {
    return { ok: false, reason: 'retract-failed' }
  }
  try {
    await deps.reingest(meetingRef.file)
  } catch {
    return { ok: false, reason: 'reingest-failed' }
  }
  return { ok: true, changed: true }
}
