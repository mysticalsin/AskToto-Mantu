import { basename } from 'node:path'
import { RENDERABLE_PROVENANCE_STATES, type ProvenanceState, type Confidence, type ProvenantField } from '@shared/brain'
import { isDismissedSuggestion } from '@shared/provenance-dismiss'
import { slugify } from './store'
import {
  appendDeterministicChangeLog,
  applyIdKeyedListOps,
  detectPlaceholderLeaks,
  extractBracketCitations,
  normalizeDeterministicChangeLog,
  validateSectionPatch
} from './section-patch-validator'

export {
  appendDeterministicChangeLog,
  applyIdKeyedListOps,
  detectPlaceholderLeaks,
  extractBracketCitations,
  validateSectionPatch
}

function passesSoftGate(state: ProvenanceState, confidence: Confidence): boolean {
  return RENDERABLE_PROVENANCE_STATES.has(state) || (state === 'extracted' && confidence === 'EXTRACTED')
}

interface RenderInfo<T> {
  renders: boolean
  value?: T
  sourceFile?: string
  date?: string
  /** A person typed or pinned this value. */
  typed?: boolean
}

export const NOT_CONFIDENTIAL = (sf: string, confidential: Set<string>): boolean => !sf || !confidential.has(sf)

/** Non-numeric provenant fields (role/org/sector/stage/win_likelihood_band/velocity): renders when the
 *  live value passes the soft gate (verified/pinned/edited, OR extracted+EXTRACTED). When the live
 *  value's own source meeting is confidential, falls back to the newest non-confidential entry in
 *  `superseded` — filtering the provenance chain at RENDER time only, per the MI-5 brief; the brain
 *  store itself is never mutated. A superseded entry carries no `state` (see SupersededEntry in
 *  store.ts), so it is always treated as machine-extracted tier, gated by its own recorded confidence. */
export function renderNonNumeric<T>(field: ProvenantField<T> | undefined, confidential: Set<string>): RenderInfo<T> {
  if (!field) return { renders: false }
  // Feature 001: a dismissed suggestion is never published, and never replaced by an older sighting either.
  if (isDismissedSuggestion(field)) return { renders: false }
  if (NOT_CONFIDENTIAL(field.source_file, confidential)) {
    return {
      renders: passesSoftGate(field.state, field.confidence),
      value: field.value,
      sourceFile: field.source_file,
      date: field.date,
      typed: field.state === 'edited' || field.state === 'pinned'
    }
  }
  for (const e of field.superseded) {
    if (!NOT_CONFIDENTIAL(e.source_file, confidential)) continue
    return {
      renders: passesSoftGate('extracted', e.confidence ?? 'INFERRED'),
      value: e.value,
      sourceFile: e.source_file,
      date: e.date
    }
  }
  return { renders: false }
}

/** Numeric provenant fields (deal amount/close_date) — the STRICT MI-4 gate: renders ONLY when
 *  state ∈ {verified, pinned, edited}, never merely EXTRACTED confidence. When the live value's source
 *  meeting is confidential, this NEVER falls back into `superseded` — a superseded entry carries no
 *  `state` at all (see SupersededEntry), so there is no way to know a historical sighting was ever
 *  independently verified; guessing would be exactly the silent-unverified-number leak this gate exists
 *  to prevent. A confidential-sourced current number renders "not established" instead. */
export function renderNumeric<T>(field: ProvenantField<T> | undefined, confidential: Set<string>): RenderInfo<T> {
  if (!field) return { renders: false }
  if (!NOT_CONFIDENTIAL(field.source_file, confidential)) return { renders: false }
  return {
    renders: RENDERABLE_PROVENANCE_STATES.has(field.state),
    value: field.value,
    sourceFile: field.source_file,
    date: field.date,
    typed: field.state === 'edited' || field.state === 'pinned'
  }
}

/** What stands where a meeting would, for a value that records none. */
export const sourcelessLabel = (typed?: boolean): string => (typed ? 'edited by you' : 'source not recorded')

function citeSource({ sourceFile, date, typed }: RenderInfo<unknown>): string {
  if (!sourceFile) return date ? `${sourcelessLabel(typed)} (${date})` : sourcelessLabel(typed)
  const slug = slugify(basename(sourceFile))
  return `[${sourceFile}${date ? `, ${date}` : ''}](../meetings/${slug}.md)`
}

export function factRow<T>(label: string, info: RenderInfo<T>, format: (v: T) => string): string {
  if (!info.renders || info.value === undefined || info.value === null) {
    return `| ${label} | not established | — |`
  }
  return `| ${label} | ${format(info.value)} | ${citeSource(info)} |`
}

export function plainFactRow(label: string, value: string): string {
  return `| ${label} | ${value} | — |`
}

/** Locale-independent number formatting keeps generated pages byte-identical across machines. */
export function formatNumber(n: number): string {
  const sign = n < 0 ? '-' : ''
  const [intPart, frac] = Math.abs(n).toFixed(2).replace(/\.00$/, '').split('.')
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return sign + grouped + (frac ? `.${frac}` : '')
}

export interface ChangeRow {
  date: string
  text: string
}

/** Bounded, deterministic superseded history after excluding confidential meeting sources. */
export function changelogEntries(
  fields: Array<{ label: string; field: ProvenantField<unknown> | undefined; format: (v: unknown) => string }>,
  confidential: Set<string>
): ChangeRow[] {
  const rows: ChangeRow[] = []
  for (const { label, field, format } of fields) {
    if (!field) continue
    for (const entry of field.superseded) {
      if (!NOT_CONFIDENTIAL(entry.source_file, confidential)) continue
      const source = entry.source_file ? ` [${entry.source_file}]` : ''
      rows.push({ date: entry.date, text: `${label} was ${format(entry.value)}${source}` })
    }
  }
  return normalizeDeterministicChangeLog(rows, 10)
}

// ── Changelog (superseded history, capped 10, confidential entries excluded) ───────────────────────────
