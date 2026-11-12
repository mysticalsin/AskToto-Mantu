import type { Settings } from '@shared/ipc'
import type { EntityKind, ProvenantField } from '@shared/brain'
import { EMPTY_VELOCITY, isDismissedSuggestion, mirrorProvenant, unionDismissed } from '@shared/provenance-dismiss'
import { cloneEntity, readAccount, readDeal, readPerson, writeAccount, writeDeal, writePerson } from './store'

// Feature 001 (specs/001-dismiss-field-suggestion): the one implementation of a `field_dismiss` correction. It lives
// outside corrections.ts so replay there can import it without a cycle (field-dismiss.ts holds the live entry).

/** Remember `payload.value` as dismissed on one provenant field and re-mirror the plain field (a dismissed
 *  suggestion shows the field's schema default). Shared by the live dismissEntityField and replay. Idempotent: the
 *  dismissed list never holds a value twice, so a replay after the live write changes nothing. On replay the value
 *  is remembered even when the field has since moved on, so a later extraction of it is still ignored. */
export async function applyFieldDismiss(
  s: Settings,
  payload: { kind: EntityKind; id: string; field: string; value?: unknown },
  opts?: { dryRun?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  const noSuggestion = { ok: false, error: `"${payload.field}" has no suggestion to dismiss.` }
  const remember = <T>(field: ProvenantField<T>): ProvenantField<T> => ({
    ...field,
    dismissed: unionDismissed(field.dismissed, [payload.value as T])
  })
  if (payload.kind === 'person') {
    const found = readPerson(s, payload.id)
    if (!found) return { ok: false, error: 'Person not found.' }
    const person = cloneEntity(found)
    if (payload.field === 'role') {
      if (!person.role_provenance) return noSuggestion
      person.role_provenance = remember(person.role_provenance)
      person.role = mirrorProvenant<string | null>(person.role_provenance, null)
    } else if (payload.field === 'org') {
      if (!person.org_provenance) return noSuggestion
      person.org_provenance = remember(person.org_provenance)
      person.account = mirrorProvenant<string | null>(person.org_provenance, null)
    } else return { ok: false, error: `Unsupported field "${payload.field}" for person.` }
    if (!opts?.dryRun) await writePerson(s, payload.id, person)
    return { ok: true }
  }
  if (payload.kind === 'account') {
    const found = readAccount(s, payload.id)
    if (!found) return { ok: false, error: 'Account not found.' }
    const account = cloneEntity(found)
    if (payload.field !== 'sector') return { ok: false, error: `Unsupported field "${payload.field}" for account.` }
    if (!account.sector_provenance) return noSuggestion
    account.sector_provenance = remember(account.sector_provenance)
    account.sector = mirrorProvenant(account.sector_provenance, 'other')
    if (!opts?.dryRun) await writeAccount(s, payload.id, account)
    return { ok: true }
  }
  const found = readDeal(s, payload.id)
  if (!found) return { ok: false, error: 'Deal not found.' }
  const deal = cloneEntity(found)
  if (payload.field === 'stage') {
    if (!deal.stage_provenance) return noSuggestion
    deal.stage_provenance = remember(deal.stage_provenance)
    deal.stage = mirrorProvenant(deal.stage_provenance, '')
  } else if (payload.field === 'win_likelihood_band') {
    if (!deal.win_likelihood_band_provenance) return noSuggestion
    deal.win_likelihood_band_provenance = remember(deal.win_likelihood_band_provenance)
    const bandDismissed = isDismissedSuggestion(deal.win_likelihood_band_provenance)
    deal.win_likelihood_band = bandDismissed ? null : deal.win_likelihood_band_provenance.value
    deal.band_evidence = bandDismissed ? '' : (deal.win_likelihood_band_provenance.quote ?? '')
  } else if (payload.field === 'velocity') {
    if (!deal.velocity_provenance) return noSuggestion
    deal.velocity_provenance = remember(deal.velocity_provenance)
    deal.velocity = mirrorProvenant(deal.velocity_provenance, { ...EMPTY_VELOCITY })
  } else if (payload.field === 'amount') {
    if (!deal.amount) return noSuggestion
    deal.amount = remember(deal.amount)
  } else if (payload.field === 'close_date') {
    if (!deal.close_date) return noSuggestion
    deal.close_date = remember(deal.close_date)
  } else return { ok: false, error: `Unsupported field "${payload.field}" for deal.` }
  if (!opts?.dryRun) await writeDeal(s, payload.id, deal)
  return { ok: true }
}
