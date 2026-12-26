/**
 * Confidential meetings never feed ask context (enterprise plan D3). The ingest gate stops new confidential
 * meetings from being extracted; this covers what was derived before the flag was set, until S1's retraction
 * has removed it. An entity whose every contributing meeting is confidential is dropped from the context block,
 * and the rest lose the confidential meetings' refs, commitments, reasons and provenance-managed values.
 */
import type { MeetingRef } from '@shared/brain'

type Sourced = { source_file?: string }

export function excludeConfidentialFromEntity<T extends { meetings: MeetingRef[] }>(
  entity: T,
  confidential: ReadonlySet<string>
): T | null {
  if (confidential.size === 0) return entity
  const meetings = entity.meetings.filter((m) => !confidential.has(m.file))
  if (entity.meetings.length > 0 && meetings.length === 0) return null
  const out: Record<string, unknown> = { ...entity, meetings }
  for (const [key, value] of Object.entries(entity)) {
    if (Array.isArray(value) && key !== 'meetings') {
      out[key] = value.filter((item) => {
        const src = (item as { meeting?: unknown })?.meeting
        return typeof src !== 'string' || !confidential.has(src)
      })
    } else if (
      value &&
      typeof value === 'object' &&
      (key.endsWith('_provenance') || key === 'amount' || key === 'close_date')
    ) {
      const file = (value as Sourced).source_file
      if (typeof file === 'string' && confidential.has(file)) {
        out[key] = undefined
        if (key === 'role_provenance') out.role = undefined
        else if (key === 'org_provenance') out.account = undefined
        else if (key === 'stage_provenance') out.stage = undefined
        else if (key === 'sector_provenance') out.sector = undefined
        else if (key === 'win_likelihood_band_provenance' || key === 'band_provenance') {
          out.win_likelihood_band = undefined
          out.band_evidence = undefined
        } else if (key === 'velocity_provenance') {
          out.velocity = undefined
        }
      } else if (Array.isArray((value as { superseded?: unknown }).superseded)) {
        const prov = value as unknown as { superseded: Array<{ source_file?: unknown }> }
        const filteredSuperseded = prov.superseded.filter(
          (entry) => typeof entry?.source_file !== 'string' || !confidential.has(entry.source_file)
        )
        if (filteredSuperseded.length !== prov.superseded.length) {
          out[key] = { ...prov, superseded: filteredSuperseded }
        }
      }
    }
  }
  return out as T
}
