import { z } from 'zod'
import type { Settings } from '@shared/ipc'
import {
  AmountValueSchema,
  BandSchema,
  SectorSchema,
  VelocitySchema,
  type EntityKind,
  type ProvenantField
} from '@shared/brain'
import {
  EMPTY_VELOCITY,
  isDismissFingerprint,
  isDismissedSuggestion,
  mirrorProvenant
} from '@shared/provenance-dismiss'
import { mainLog } from '../logger'
import { cloneEntity, readAccount, readDeal, readPerson, writeAccount, writeDeal, writePerson } from './store'
import { ensureDismissFingerprinter, type DismissFp } from './field-dismiss-fp'
import { settleDismissals, withDismissed } from './field-dismiss-settle'

// Feature 001 (specs/001-dismiss-field-suggestion): the one implementation of a `field_dismiss` correction. It lives
// outside corrections.ts so replay there can import it without a cycle (field-dismiss.ts holds the live entry).

const MAX_FIELD_STRING_LEN = 2000
const text = z.string().max(MAX_FIELD_STRING_LEN)
/** The value schema of each dismissible field, the ones applyFieldUpdate validates a pin with. Only an entry written
 *  before fingerprints (it carries the raw value) is checked against these. */
const VALUE_SCHEMAS: Record<string, z.ZodTypeAny> = {
  'person.role': text,
  'person.org': text,
  'account.sector': SectorSchema,
  'deal.stage': text,
  'deal.win_likelihood_band': BandSchema.nullable(),
  'deal.velocity': VelocitySchema,
  'deal.amount': AmountValueSchema,
  'deal.close_date': text
}

type DismissPayload = { kind: EntityKind; id: string; field: string; fp?: string; value?: unknown }

/** Remember one dismissed value on one provenant field and re-mirror the plain field (a dismissed suggestion shows the
 *  field's schema default). Shared by the live dismissEntityField and replay. Idempotent: a fingerprint is never listed
 *  twice, so a replay after the live write changes nothing. On replay the fingerprint is remembered even when the
 *  field has since moved on, so a later extraction of that value is still ignored. A malformed entry is refused before
 *  anything is written. */
export async function applyFieldDismiss(
  s: Settings,
  payload: DismissPayload,
  opts?: { dryRun?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  const schema = VALUE_SCHEMAS[`${payload.kind}.${payload.field}`]
  if (!schema) return { ok: false, error: `Unsupported field "${payload.field}" for ${payload.kind}.` }
  let fp: DismissFp
  try {
    fp = await ensureDismissFingerprinter(s)
  } catch {
    // The suppression list exists but cannot be read: write nothing, and let the caller retry or warn.
    return { ok: false, error: 'Try again shortly.' }
  }
  let fingerprint: string
  if (payload.fp !== undefined) {
    if (!isDismissFingerprint(payload.fp)) return { ok: false, error: `Invalid dismissal for ${payload.field}.` }
    fingerprint = payload.fp
  } else {
    const parsed = schema.safeParse(payload.value)
    if (!parsed.success || payload.value === undefined) {
      return { ok: false, error: `Invalid value for ${payload.field}.` }
    }
    fingerprint = fp(parsed.data)
  }
  const noSuggestion = { ok: false, error: `"${payload.field}" has no suggestion to dismiss.` }
  let matched = false
  const land = <T>(field: ProvenantField<T>): ProvenantField<T> => {
    const settled = settleDismissals(withDismissed(field, fingerprint, fp), fp)
    matched = settled.suppressed === true || settled.superseded.some((e) => e.dismissed)
    return settled
  }
  const result = await applyToEntity(s, payload, land, noSuggestion, opts?.dryRun === true)
  if (result.ok && !opts?.dryRun && !matched) {
    mainLog.warn(`[brain] a dismissal replayed for ${payload.kind} field ${payload.field} matched no value`)
  }
  return result
}

async function applyToEntity(
  s: Settings,
  payload: DismissPayload,
  land: <T>(field: ProvenantField<T>) => ProvenantField<T>,
  noSuggestion: { ok: boolean; error: string },
  dryRun: boolean
): Promise<{ ok: boolean; error?: string }> {
  if (payload.kind === 'person') {
    const found = readPerson(s, payload.id)
    if (!found) return { ok: false, error: 'Person not found.' }
    const person = cloneEntity(found)
    if (payload.field === 'role') {
      if (!person.role_provenance) return noSuggestion
      person.role_provenance = land(person.role_provenance)
      person.role = mirrorProvenant<string | null>(person.role_provenance, null)
    } else {
      if (!person.org_provenance) return noSuggestion
      person.org_provenance = land(person.org_provenance)
      person.account = mirrorProvenant<string | null>(person.org_provenance, null)
    }
    if (!dryRun) await writePerson(s, payload.id, person)
    return { ok: true }
  }
  if (payload.kind === 'account') {
    const found = readAccount(s, payload.id)
    if (!found) return { ok: false, error: 'Account not found.' }
    const account = cloneEntity(found)
    if (!account.sector_provenance) return noSuggestion
    account.sector_provenance = land(account.sector_provenance)
    account.sector = mirrorProvenant(account.sector_provenance, 'other')
    if (!dryRun) await writeAccount(s, payload.id, account)
    return { ok: true }
  }
  const found = readDeal(s, payload.id)
  if (!found) return { ok: false, error: 'Deal not found.' }
  const deal = cloneEntity(found)
  if (payload.field === 'stage') {
    if (!deal.stage_provenance) return noSuggestion
    deal.stage_provenance = land(deal.stage_provenance)
    deal.stage = mirrorProvenant(deal.stage_provenance, '')
  } else if (payload.field === 'win_likelihood_band') {
    if (!deal.win_likelihood_band_provenance) return noSuggestion
    deal.win_likelihood_band_provenance = land(deal.win_likelihood_band_provenance)
    const hidden = isDismissedSuggestion(deal.win_likelihood_band_provenance)
    deal.win_likelihood_band = hidden ? null : deal.win_likelihood_band_provenance.value
    deal.band_evidence = hidden ? '' : (deal.win_likelihood_band_provenance.quote ?? '')
  } else if (payload.field === 'velocity') {
    if (!deal.velocity_provenance) return noSuggestion
    deal.velocity_provenance = land(deal.velocity_provenance)
    deal.velocity = mirrorProvenant(deal.velocity_provenance, { ...EMPTY_VELOCITY })
  } else if (payload.field === 'amount') {
    if (!deal.amount) return noSuggestion
    deal.amount = land(deal.amount)
  } else {
    if (!deal.close_date) return noSuggestion
    deal.close_date = land(deal.close_date)
  }
  if (!dryRun) await writeDeal(s, payload.id, deal)
  return { ok: true }
}
