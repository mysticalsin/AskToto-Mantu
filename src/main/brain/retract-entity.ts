import type { AccountEntity, DealEntity, PersonEntity, ProvenantField } from '@shared/brain'
import { isDismissedSuggestion, mirrorProvenant } from '@shared/provenance-dismiss'
import { commitmentKey } from './entity-values'

/**
 * Per-meeting retraction of ONE entity (pure, no IO; BRAIN-S1). Given an entity and the deleted meeting's file key,
 * remove everything whose provenance cites only that meeting:
 *  - ledger rows and list items stamped `meeting: <file>` (quotes, stance trail, commitments, signals, missed signals,
 *    feedback, win/loss reasons) and the meeting's own reference;
 *  - provenant fields (role, org, sector, stage, band, velocity, amount, close date) whose current value came from the
 *    meeting: the best earlier value from ANOTHER meeting is restored, otherwise the field is cleared. Superseded
 *    history entries citing the meeting are dropped (a value several meetings cited loses only this citation).
 * An entity left with no supporting meeting is reported unsupported: the caller deletes it, unless a human pinned
 * something on it, in which case only the human-entered fields are kept (`reduceToHuman`).
 */

export interface RetractTally {
  /** Rows and list items removed (quotes, signals, commitments, ...). */
  items: number
  /** Provenant fields whose current value was replaced or cleared. */
  fields: number
  /** Meeting references removed from an entity's `meetings`. */
  refs: number
  /** Superseded history entries removed. */
  history: number
  /** commitmentKey() of every commitment row removed (journal and mark scrubbing match on it). */
  commitmentKeys: Set<string>
}

export const newTally = (): RetractTally => ({ items: 0, fields: 0, refs: 0, history: 0, commitmentKeys: new Set() })
const total = (t: RetractTally): number => t.items + t.fields + t.refs + t.history

export interface RetractedEntity<E> {
  entity: E
  /** Anything about the meeting was found on this entity. */
  touched: boolean
  /** The entity still has a surviving meeting. */
  supported: boolean
  /** Unsupported, but a human pinned or decided something on it: keep the human-entered fields only. */
  humanKept: boolean
}

const isHuman = (f: ProvenantField<unknown> | undefined): boolean => f?.state === 'pinned' || f?.state === 'edited'

/** The provenant field after the meeting is retracted; undefined when nothing from another meeting remains. */
export function retractField<T>(
  field: ProvenantField<T> | undefined,
  file: string,
  t: RetractTally
): ProvenantField<T> | undefined {
  if (!field) return field
  const superseded = field.superseded.filter((e) => e.source_file !== file)
  t.history += field.superseded.length - superseded.length
  if (field.source_file !== file)
    return superseded.length === field.superseded.length ? field : { ...field, superseded }
  t.fields += 1
  // A dismissed older value is never promoted while another one remains; with none left the field stays suppressed.
  const next = superseded.find((e) => !e.dismissed) ?? superseded[0]
  if (!next) return undefined
  return {
    value: next.value,
    source_file: next.source_file,
    date: next.date,
    confidence: next.confidence ?? 'INFERRED',
    // No source and not inferred is a value the user typed; a migrated value of unknown origin is inferred.
    state: next.source_file === '' && next.confidence !== 'INFERRED' ? 'pinned' : 'extracted',
    superseded: superseded.filter((e) => e !== next),
    ...(field.dismissed ? { dismissed: field.dismissed } : {}),
    ...(next.dismissed ? { suppressed: true as const } : {})
  }
}

function dropRows<R>(rows: R[], keep: (r: R) => boolean, t: RetractTally, onDrop?: (r: R) => void): R[] {
  const kept: R[] = []
  for (const r of rows) {
    if (keep(r)) kept.push(r)
    else onDrop?.(r)
  }
  t.items += rows.length - kept.length
  return kept
}

function dropMeetingRefs(refs: { file: string }[], file: string, t: RetractTally): void {
  const before = refs.length
  const kept = refs.filter((m) => m.file !== file)
  refs.length = 0
  refs.push(...kept)
  t.refs += before - kept.length
}

const dropCommitments = <C extends { meeting: string; text: string }>(rows: C[], file: string, t: RetractTally): C[] =>
  dropRows(
    rows,
    (c) => c.meeting !== file,
    t,
    (c) => t.commitmentKeys.add(commitmentKey(c.text))
  )

function verdict<E extends { meetings: { file: string }[] }>(
  entity: E,
  touched: boolean,
  human: boolean
): RetractedEntity<E> {
  const supported = entity.meetings.length > 0
  return { entity, touched, supported, humanKept: touched && !supported && human }
}

export function retractPerson(source: PersonEntity, file: string, t: RetractTally): RetractedEntity<PersonEntity> {
  const before = total(t)
  const p: PersonEntity = structuredClone(source)
  dropMeetingRefs(p.meetings, file, t)
  p.quotes = dropRows(p.quotes, (q) => q.meeting !== file, t)
  p.stance_trail = dropRows(p.stance_trail, (x) => x.meeting !== file, t)
  p.commitments = dropCommitments(p.commitments ?? [], file, t)
  if (p.role_provenance) {
    p.role_provenance = retractField(p.role_provenance, file, t)
    p.role = p.role_provenance ? mirrorProvenant<string | null>(p.role_provenance, null) : null
  }
  if (p.org_provenance) {
    p.org_provenance = retractField(p.org_provenance, file, t)
    p.account = p.org_provenance ? mirrorProvenant<string | null>(p.org_provenance, null) : null
  }
  return verdict(p, total(t) > before, isHuman(p.role_provenance) || isHuman(p.org_provenance))
}

export function retractAccount(source: AccountEntity, file: string, t: RetractTally): RetractedEntity<AccountEntity> {
  const before = total(t)
  const a: AccountEntity = structuredClone(source)
  dropMeetingRefs(a.meetings, file, t)
  a.win_reasons = dropRows(a.win_reasons, (r) => r.meeting !== file, t)
  a.loss_reasons = dropRows(a.loss_reasons, (r) => r.meeting !== file, t)
  if (a.sector_provenance) {
    a.sector_provenance = retractField(a.sector_provenance, file, t)
    a.sector = a.sector_provenance ? mirrorProvenant(a.sector_provenance, 'other') : 'other'
    a.sector_confidence = a.sector_provenance ? a.sector_provenance.confidence : 'INFERRED'
  }
  return verdict(a, total(t) > before, isHuman(a.sector_provenance))
}

const NO_VELOCITY = { signal: 'no-hard-date-found', evidence: '' } as const

export function retractDeal(source: DealEntity, file: string, t: RetractTally): RetractedEntity<DealEntity> {
  const before = total(t)
  const d: DealEntity = structuredClone(source)
  dropMeetingRefs(d.meetings, file, t)
  d.signals = dropRows(d.signals, (x) => x.meeting !== file, t)
  d.missed_signals = dropRows(d.missed_signals, (x) => x.meeting !== file, t)
  d.feedback = dropRows(d.feedback, (x) => x.meeting !== file, t)
  d.commitments = dropCommitments(d.commitments, file, t)
  if (d.stage_provenance) {
    d.stage_provenance = retractField(d.stage_provenance, file, t)
    d.stage = d.stage_provenance ? mirrorProvenant(d.stage_provenance, '') : ''
  }
  if (d.win_likelihood_band_provenance) {
    d.win_likelihood_band_provenance = retractField(d.win_likelihood_band_provenance, file, t)
    const bandHidden = isDismissedSuggestion(d.win_likelihood_band_provenance)
    const band = d.win_likelihood_band_provenance
    d.win_likelihood_band = band && !bandHidden ? band.value : null
    d.band_evidence = bandHidden ? '' : (d.win_likelihood_band_provenance?.quote ?? '')
  }
  if (d.velocity_provenance) {
    d.velocity_provenance = retractField(d.velocity_provenance, file, t)
    d.velocity = d.velocity_provenance ? mirrorProvenant(d.velocity_provenance, { ...NO_VELOCITY }) : { ...NO_VELOCITY }
  }
  d.amount = retractField(d.amount, file, t)
  d.close_date = retractField(d.close_date, file, t)
  if (!d.amount) delete d.amount
  if (!d.close_date) delete d.close_date
  const human = [d.stage_provenance, d.win_likelihood_band_provenance, d.velocity_provenance, d.amount, d.close_date]
  return verdict(d, total(t) > before, human.some(isHuman) || d.outcome !== 'open')
}

const human = <T>(f: ProvenantField<T> | undefined): ProvenantField<T> | undefined =>
  isHuman(f) && f ? { ...f, superseded: [] } : undefined

/** Keep only what a human entered (pinned or edited fields); everything else about the person is cleared. */
export function reducePersonToHuman(source: PersonEntity): PersonEntity {
  const p: PersonEntity = { ...structuredClone(source), meetings: [], quotes: [], stance_trail: [], commitments: [] }
  p.role_provenance = human(p.role_provenance)
  p.role = p.role_provenance ? mirrorProvenant<string | null>(p.role_provenance, null) : null
  p.org_provenance = human(p.org_provenance)
  p.account = p.org_provenance ? mirrorProvenant<string | null>(p.org_provenance, null) : null
  return p
}

export function reduceAccountToHuman(source: AccountEntity): AccountEntity {
  const a: AccountEntity = {
    ...structuredClone(source),
    meetings: [],
    win_reasons: [],
    loss_reasons: [],
    people: [],
    deals: []
  }
  a.sector_provenance = human(a.sector_provenance)
  a.sector = a.sector_provenance ? mirrorProvenant(a.sector_provenance, 'other') : 'other'
  a.sector_confidence = a.sector_provenance ? a.sector_provenance.confidence : 'INFERRED'
  return a
}

/** A deal keeps its human outcome too. */
export function reduceDealToHuman(source: DealEntity): DealEntity {
  const d: DealEntity = {
    ...structuredClone(source),
    meetings: [],
    signals: [],
    missed_signals: [],
    feedback: [],
    commitments: [],
    band_evidence: ''
  }
  d.stage_provenance = human(d.stage_provenance)
  d.stage = d.stage_provenance ? mirrorProvenant(d.stage_provenance, '') : ''
  d.win_likelihood_band_provenance = human(d.win_likelihood_band_provenance)
  d.win_likelihood_band = d.win_likelihood_band_provenance ? d.win_likelihood_band_provenance.value : null
  d.velocity_provenance = human(d.velocity_provenance)
  d.velocity = d.velocity_provenance ? mirrorProvenant(d.velocity_provenance, { ...NO_VELOCITY }) : { ...NO_VELOCITY }
  d.amount = human(d.amount)
  d.close_date = human(d.close_date)
  if (!d.amount) delete d.amount
  if (!d.close_date) delete d.close_date
  return d
}
