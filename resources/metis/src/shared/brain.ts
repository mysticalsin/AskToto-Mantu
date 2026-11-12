import { z } from 'zod'
import type { RecallStatus } from './contracts/memory-partition'
import { CallTypeSchema, RetentionSkipReasonSchema } from './call-type'
import { BRAIN_RETENTION_RULES } from './brain-retention-prompt'
import { lenientRecruiting } from './brain-recruiting'
import { CallMetricsSchema, OpportunityBlockSchema } from './brain-opportunity'
import type { DealDecision } from './brain-decision'

/**
 * Mantu Intelligence "Brain" — the LLM-maintained knowledge store built from meeting transcripts.
 *
 * Three-layer design (Karpathy LLM-wiki pattern): raw transcripts stay immutable; the brain holds
 * per-meeting extractions plus compounding entity files (people / accounts / deals) and a relationship
 * graph; this module is the SCHEMA layer that governs what the LLM may write. Every relationship and
 * classification carries a confidence tag (graphify's EXTRACTED/INFERRED/AMBIGUOUS vocabulary) and every
 * claim must cite transcript evidence — the extraction prompt forbids fabrication outright.
 */

// v2 (Task MI-1): adds per-field provenance (ProvenantField, below) + entity-level schema_version/id/
// aliases. See the ProvenantField doc comment for why provenance is added as SIDECAR fields rather than
// replacing the plain role/org/sector/stage/win_likelihood_band/velocity fields in place.
export const BRAIN_SCHEMA_VERSION = 2

/** Why an existing .brain/index.json is read-only for this session (M2-0003). Content-free: never a
 *  path, decode-reason string, or filename — see brain/store.ts's read/replace invariant. */
export type IndexUnavailableCause = 'io' | 'undecryptable' | 'unsupported' | 'corrupt-kept'

export const ConfidenceSchema = z.enum(['EXTRACTED', 'INFERRED', 'AMBIGUOUS'])
export type Confidence = z.infer<typeof ConfidenceSchema>

/** Qualitative LLM-as-judge band — never a percentage; there is no labeled outcome data to calibrate one. */
export const BandSchema = z.enum(['good', 'mixed', 'concerning'])
export type Band = z.infer<typeof BandSchema>

export const SourceUseSchema = z.enum(['eligible', 'employment', 'unknown'])
export type SourceUse = z.infer<typeof SourceUseSchema>

/** Deal velocity: a hard calendar commitment beats soft organizational intent; absence is a valid answer. */
export const VelocitySchema = z.object({
  signal: z.enum(['hard-calendar-gate', 'soft-organizational-gate', 'no-hard-date-found']),
  evidence: z.string().default('')
})

/** Plain names for the velocity signal, the same words the Brain deal row shows. */
export const VELOCITY_LABELS: Record<z.infer<typeof VelocitySchema>['signal'], string> = {
  'hard-calendar-gate': 'Dated next step',
  'soft-organizational-gate': 'Soft intent',
  'no-hard-date-found': 'No date'
}

const SECTORS = [
  'retail',
  'banking',
  'insurance',
  'pharma',
  'healthcare',
  'automotive',
  'energy',
  'telecom',
  'technology',
  'public-sector',
  'manufacturing',
  'logistics',
  'media',
  'aerospace-defense',
  'consumer-goods',
  'professional-services',
  'other'
] as const
export const SectorSchema = z.enum(SECTORS)

export const MeetingPersonSchema = z.object({
  name: z.string(),
  role: z.string().nullable().default(null),
  org: z.string().nullable().default(null),
  confidence: ConfidenceSchema.default('EXTRACTED')
})

export const MeetingSignalSchema = z.object({
  kind: z.enum(['positive', 'objection', 'neutral']),
  statement: z.string(),
  quote: z.string().default(''), // verbatim transcript line supporting the statement ('' if paraphrase-only)
  confidence: ConfidenceSchema.default('EXTRACTED')
})

/**
 * A promise actually SPOKEN in a meeting — the atomic unit of follow-through (the Commitment Ledger).
 * `by` is 'you' (the app's user), 'them' (the other side generically), or a named person. Status only
 * moves off 'open' via later meeting evidence or explicit human action — never by LLM guesswork.
 */
export const CommitmentSchema = z.object({
  text: z.string(),
  by: z.string().default('you'),
  due_hint: z.string().default(''), // verbatim timing language ("by Friday", "after the board") or ''
  quote: z.string().default(''),
  confidence: ConfidenceSchema.default('EXTRACTED')
})
export type Commitment = z.infer<typeof CommitmentSchema>

/**
 * Task MI-4 — a single number actually STATED in the meeting, with the verbatim quote it must be
 * verified against (src/shared/grounding.ts's verifyNumericFact). `value` is exactly as stated — the
 * extraction prompt forbids unit conversion or computation, so a "€2.4M" quote yields value 2400000,
 * never a converted/derived figure. `quote` is `min(1)`: unlike every OTHER quote field in this schema
 * (which accept '' for a paraphrase-only item), a numeric fact with no quotable evidence is not a fact
 * worth recording at all — omit it from the array entirely rather than emit an unverifiable one.
 */
export const NumericFactSchema = z.object({
  kind: z.enum(['amount', 'percent', 'date', 'headcount']),
  value: z.number(),
  unit: z.string().nullable().default(null),
  quote: z.string().min(1),
  confidence: ConfidenceSchema.default('EXTRACTED')
})
export type NumericFact = z.infer<typeof NumericFactSchema>

/** A commitment as stored on an entity: carries its source meeting and a settlement status.
 *  'rejected' (Task MI-2) is a human override for a misheard/never-actually-made promise — distinct
 *  from 'broken' (a real promise that wasn't kept). Every existing `status === 'open'` filter (open-
 *  commitment surfaces in context.ts, BrainView.tsx) already excludes it for free by construction. */
export const LedgerCommitmentSchema = CommitmentSchema.extend({
  meeting: z.string(),
  date: z.string().default(''), // ISO date of the source meeting — drives aging on the dashboard
  status: z.enum(['open', 'kept', 'broken', 'rejected']).default('open')
})
export type LedgerCommitment = z.infer<typeof LedgerCommitmentSchema>

/**
 * Small local models sometimes emit an optional deal sidecar as an object whose fields are all null
 * instead of omitting the sidecar. Treat that representation as the documented "not stated" value
 * while keeping the validated extraction type strict for every real amount/date that reaches merge code.
 */
const OptionalDealAmountSchema = z.preprocess(
  (value) => {
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>
      if (record.value == null || record.currency == null || record.quote == null) return null
    }
    return value
  },
  z
    .object({ value: z.number(), currency: z.string(), quote: z.string().min(1) })
    .nullable()
    .optional()
)

const OptionalDealCloseDateSchema = z.preprocess(
  (value) => {
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>
      if (record.value == null || record.quote == null) return null
    }
    return value
  },
  z
    .object({ value: z.string(), quote: z.string().min(1) })
    .nullable()
    .optional()
)

/** One meeting's structured extraction — the unit the ingest LLM call must return as pure JSON. */
// MQA-112: the small bundled model (qwen3.5-0.8b) frequently returns an account/deal object with a null
// sub-field — most often `name: null` for a generic meeting with no company — instead of nulling the whole
// object. Every required string sub-field then fails Zod (`expected string, received null`), which failed
// the ENTIRE extraction and lost the meeting's real commitments. Turn any null field into undefined so the
// field's default applies instead of hard-rejecting. Applied as a preprocess so the object shape below
// stays the single source of truth for the fields.
// Turn the listed fields' null values into undefined so their schema DEFAULT applies instead of Zod
// hard-rejecting a `received null`. Deliberately field-scoped, not blanket: the deal's amount/close_date/
// win_likelihood_band sidecars have their OWN null handling (OptionalDealAmountSchema etc.) and must be
// left untouched — a blanket null→undefined broke their documented "null stays null" contract.
function nullFieldsToUndefined(v: unknown, fields: string[]): unknown {
  if (v == null || typeof v !== 'object') return v
  const out: Record<string, unknown> = { ...(v as Record<string, unknown>) }
  for (const k of fields) if (out[k] === null) out[k] = undefined
  return out
}

// An ACCOUNT with no usable name is not a real account (its `name` is a required field with no default —
// a nameless account never existed before). Collapse it to null. All its fields are plain (name/sector/
// confidences), so null-normalize them all first.
function collapseNamelessAccount(v: unknown): unknown {
  const c = nullFieldsToUndefined(v, ['name', 'sector', 'sector_confidence', 'confidence'])
  if (c && typeof c === 'object' && ((c as Record<string, unknown>).name ?? '') === '') return null
  return c
}

// A DEAL keeps its stage/band/velocity signal even without a named deal, so it is only null-normalized on
// its plain string fields — never the amount/close_date/band sidecars, which own their null handling.
function normalizeDealNulls(v: unknown): unknown {
  return nullFieldsToUndefined(v, ['name', 'stage', 'band_evidence'])
}

export const MeetingExtractionSchema = z.object({
  schema_version: z.number().default(BRAIN_SCHEMA_VERSION),
  /** Ingestion receipt for exact bounded source bytes; Main-only and stripped from renderer read payloads. */
  sourceDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  sourceRootId: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  title24: z.string().default(''),
  topics: z.array(z.string()).default([]),
  sentiment: BandSchema.default('mixed'),
  account: z.preprocess(
    collapseNamelessAccount,
    z
      .object({
        name: z.string(),
        sector: SectorSchema.default('other'),
        sector_confidence: ConfidenceSchema.default('INFERRED'),
        confidence: ConfidenceSchema.default('EXTRACTED')
      })
      .nullable()
      .default(null)
  ),
  people: z.array(MeetingPersonSchema).default([]),
  deal: z.preprocess(
    normalizeDealNulls,
    z
      .object({
        name: z.string().default(''),
        stage: z.string().default(''),
        win_likelihood_band: BandSchema.nullable().default(null),
        band_evidence: z.string().default(''),
        velocity: VelocitySchema.default({ signal: 'no-hard-date-found', evidence: '' }),
        // MI-4: only ever set when an amount/close date was EXPLICITLY stated with a quotable moment —
        // omitted (not a guessed/inferred figure) otherwise. Verified against the transcript by
        // ingest.ts's verifyExtraction() before it can reach the DealEntity's amount/close_date sidecars.
        amount: OptionalDealAmountSchema,
        close_date: OptionalDealCloseDateSchema
      })
      .nullable()
      .default(null)
  ),
  signals: z.array(MeetingSignalSchema).default([]),
  missed_signals: z
    .array(
      z.object({
        statement: z.string(),
        why_it_matters: z.string().default(''),
        quote: z.string().default(''), // the transcript moment that shows the missed opening ('' if none)
        confidence: ConfidenceSchema.default('INFERRED')
      })
    )
    .default([]),
  commitments: z.array(CommitmentSchema).default([]),
  // MI-4 — the verified numbers lane. Populated ONLY with numbers actually stated aloud, each with a
  // verbatim supporting quote; ingest.ts's verifyExtraction() re-checks every entry against the exact
  // (post-redaction, post-window) text the model saw and demotes anything that fails to AMBIGUOUS —
  // never strips it, so a quarantined figure stays visible to a human reviewer instead of vanishing.
  numeric_facts: z.array(NumericFactSchema).default([]),
  // Coaching notes. Accepts the legacy plain-string form (early extractions) and normalizes it: an
  // untagged note is by definition the model's inference, so it lands as INFERRED with no quote —
  // that legacy flatness is exactly why every insight once displayed an identical 60% confidence.
  feedback: z
    .array(
      z.union([
        z.string(),
        z.object({
          note: z.string(),
          quote: z.string().default(''), // verbatim moment the note is anchored to ('' if none)
          confidence: ConfidenceSchema.default('INFERRED')
        })
      ])
    )
    .transform((items) =>
      items.map((i) => (typeof i === 'string' ? { note: i, quote: '', confidence: 'INFERRED' as const } : i))
    )
    .default([]),
  // Stamped from the configured conversation mode, never inferred from transcript content.
  source_mode: z.string().default(''),
  source_use: SourceUseSchema.default('unknown'),
  // Retention (additive, all optional): the meeting's CallType; when a recruiting extraction must be deleted by
  // (ISO date); and why the meeting was not stored at all. A malformed model call_type is dropped, not fatal.
  call_type: z.preprocess((v) => (CallTypeSchema.safeParse(v).success ? v : undefined), CallTypeSchema.optional()),
  retain_until: z.string().optional(),
  // The recruiting context's job-relevant evidence; only present on calls routed to recruiting (brain-recruiting.ts).
  recruiting: lenientRecruiting,
  retention_skipped: RetentionSkipReasonSchema.optional(),
  // S3b: the second-pass opportunity block and the deterministic call metrics (sales / delivery calls only).
  // A malformed stored block is dropped, never fatal to the whole extraction.
  opportunity: z.preprocess(
    (v) => (OpportunityBlockSchema.safeParse(v).success ? v : undefined),
    OpportunityBlockSchema.optional()
  ),
  call_metrics: z.preprocess(
    (v) => (CallMetricsSchema.safeParse(v).success ? v : undefined),
    CallMetricsSchema.optional()
  ),
  // Stamped by the ingest job (not the model): source transcript basename + its ISO date, so consumers
  // (call-grade timelines, meeting feeds) can join extractions back to meetings without re-reading refs.
  source_file: z.string().default(''),
  // Stamped by the ingest job when a transcript came from a shared TEAM folder (settings.teamTranscriptFolders):
  // the folder's own name, so team-contributed knowledge is attributable and distinguishable from the
  // user's own meetings. Empty ('') for the user's own meetings.
  source_team: z.string().default(''),
  date: z.string().default('')
})
export type MeetingExtraction = z.infer<typeof MeetingExtractionSchema>

/** A brain reference back to the source meeting — file basename keeps the store portable with the folder. */
export const MeetingRefSchema = z.object({
  file: z.string(),
  date: z.string().default(''),
  title: z.string().default(''),
  /** Main-only SHA-256 identity of the canonical source root; stripped from renderer read payloads. */
  sourceRootId: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional()
})
export type MeetingRef = z.infer<typeof MeetingRefSchema>

/**
 * v2 provenance (Task MI-1, brain schema foundation) — per-field "who said this, when, how sure were
 * they" for the handful of entity fields that compound across meetings (role/org, sector, stage,
 * win_likelihood_band, velocity). `superseded` is the field's history: every prior value it held,
 * most-recent-first, capped at 10 (oldest dropped) so a long-lived deal's file can't grow unbounded.
 *
 * DESIGN NOTE — why this is a SIDECAR (`<field>_provenance`), not a replacement of the plain field:
 * PersonEntity.role/.account, AccountEntity.sector, and DealEntity.stage/.win_likelihood_band/.velocity
 * are read as plain strings/enums/objects by code this task must not touch — src/main/brain/context.ts
 * (buildBrainContext), src/shared/mars.ts, and src/renderer/src/components/BrainView.tsx all do direct
 * property access (e.g. `deal.velocity.signal`, `BAND_META[deal.win_likelihood_band]`, `[p.role,
 * p.account].join(...)`) and, for the renderer, render the value as a JSX child. Replacing those fields
 * with `ProvenantField<T>` in place would break the TypeScript build (direct sub-property access like
 * `.velocity.signal` has no equivalent on the wrapper) and crash the renderer at runtime (a ProvenantField
 * object is not a valid React child). Keeping the plain field authoritative for those readers, mirrored
 * from the provenance sidecar's `.value` on every merge, satisfies every one of those call sites
 * unmodified while still giving the merge/lint/correction-engine layers full per-field history.
 */
export const ProvenanceStateSchema = z.enum(['extracted', 'verified', 'edited', 'pinned'])
export type ProvenanceState = z.infer<typeof ProvenanceStateSchema>

/** MI-4 render-gate invariant, shared by every numeric surface that reads a provenant field's value
 *  (Mars's pipeline-value line, context.ts's formatDeal, BrainRecordPage's money card): a bare 'extracted'
 *  (LLM-only, never independently confirmed) value must NEVER render as a real figure, no matter how
 *  confident the extraction — only a human-verified/-pinned/-edited value may. */
export const RENDERABLE_PROVENANCE_STATES: ReadonlySet<ProvenanceState> = new Set(['verified', 'pinned', 'edited'])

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

export function provenantFieldSchema<V extends z.ZodTypeAny>(valueSchema: V) {
  return z.object({
    value: valueSchema,
    source_file: z.string().default(''),
    date: z.string().default(''),
    quote: z.string().optional(),
    confidence: ConfidenceSchema.default('EXTRACTED'),
    state: ProvenanceStateSchema.default('extracted'),
    // MI-4: `confidence` is optional so every superseded entry written before this field existed still
    // parses unchanged (read-time INFERRED-tier fallback in store.ts's `confOf`, not a migration) — see
    // store.ts's SupersededEntry doc comment for why the ordering key now needs it.
    superseded: z
      .array(
        z.object({
          value: valueSchema,
          date: z.string(),
          source_file: z.string(),
          confidence: ConfidenceSchema.optional()
        })
      )
      .max(10)
      .default([]),
    // Feature 001 (dismiss a field suggestion): values a reviewer dismissed for THIS field. An `extracted` value
    // listed here is neither pending nor shown, and a later extraction of it is ignored. Optional with no default
    // so files written before it existed stay byte-identical, and an older app version just strips the key.
    dismissed: z.array(valueSchema).max(DISMISSED_VALUES_MAX).optional()
  })
}
/** Hand-written mirror of `z.infer<ReturnType<typeof provenantFieldSchema<...>>>` — kept as a plain
 *  interface (rather than derived via a generic zod call) so merge code in ingest.ts can name the shape
 *  directly regardless of which concrete value type T is. */
export interface ProvenantField<T> {
  value: T
  source_file: string
  date: string
  quote?: string
  confidence: Confidence
  state: ProvenanceState
  superseded: Array<{ value: T; date: string; source_file: string; confidence?: Confidence }>
  /** Values a reviewer dismissed for this field (feature 001); see provenantFieldSchema. */
  dismissed?: T[]
}

/**
 * Correction journal (Task MI-2) — the on-disk shape of `.brain/corrections.json`, an append-only log
 * of every human correction (rename/merge/unmerge/field pin/commitment reject). Every entry is applied
 * through exactly one function in `src/main/brain/corrections.ts`; `brain:rebuildAll`'s replay calls
 * those SAME functions in `seq` order, never a parallel reimplementation — that single-mutation
 * invariant is what makes "rebuild + replay" reproduce the live-corrected state byte-for-byte.
 * `snapshot` carries whatever pre-mutation state its own kind needs for reversibility (e.g. a merge's
 * `entity_unmerge` restores from the merge entry's `snapshot`); kinds with nothing to restore omit it.
 */
export const EntityKindSchema = z.enum(['person', 'account', 'deal'])
export type EntityKind = z.infer<typeof EntityKindSchema>

const CorrectionRenamePayloadSchema = z.object({ kind: EntityKindSchema, id: z.string(), newName: z.string() })
const CorrectionMergePayloadSchema = z.object({ kind: EntityKindSchema, fromId: z.string(), intoId: z.string() })
const CorrectionUnmergePayloadSchema = z.object({ targetSeq: z.number().int().nonnegative() })
const CorrectionFieldUpdatePayloadSchema = z.object({
  kind: EntityKindSchema,
  id: z.string(),
  field: z.string(),
  // zod 4 no longer infers a missing `z.unknown()` key as optional; the payload type keeps `value` optional.
  value: z.unknown().optional()
})
// Feature 001: the reviewer dismissed `value` as the suggestion for this field. The value is kept so replay can
// re-apply the same dismissal; like field_update it never reaches audit or logs.
const CorrectionFieldDismissPayloadSchema = z.object({
  kind: EntityKindSchema,
  id: z.string(),
  field: z.string(),
  value: z.unknown().optional()
})
const CorrectionCommitmentRejectPayloadSchema = z.object({
  personSlug: z.string(),
  dealSlug: z.string().optional(),
  text: z.string()
})

export const CorrectionEntrySchema = z.discriminatedUnion('kind', [
  z.object({
    seq: z.number().int().nonnegative(),
    at: z.string(),
    kind: z.literal('entity_rename'),
    payload: CorrectionRenamePayloadSchema,
    snapshot: z.object({ oldName: z.string() }).optional()
  }),
  z.object({
    seq: z.number().int().nonnegative(),
    at: z.string(),
    kind: z.literal('entity_merge'),
    payload: CorrectionMergePayloadSchema,
    // Full pre-merge PersonEntity/AccountEntity/DealEntity for BOTH sides — validated against the
    // matching schema (by payload.kind) at unmerge time, never trusted blind from disk.
    snapshot: z.object({ fromEntity: z.unknown(), intoEntity: z.unknown() }).optional()
  }),
  z.object({
    seq: z.number().int().nonnegative(),
    at: z.string(),
    kind: z.literal('entity_unmerge'),
    payload: CorrectionUnmergePayloadSchema,
    snapshot: z.undefined().optional()
  }),
  z.object({
    seq: z.number().int().nonnegative(),
    at: z.string(),
    kind: z.literal('field_update'),
    payload: CorrectionFieldUpdatePayloadSchema,
    snapshot: z.object({ oldField: z.unknown() }).optional()
  }),
  z.object({
    seq: z.number().int().nonnegative(),
    at: z.string(),
    kind: z.literal('field_dismiss'),
    payload: CorrectionFieldDismissPayloadSchema,
    snapshot: z.undefined().optional()
  }),
  z.object({
    seq: z.number().int().nonnegative(),
    at: z.string(),
    kind: z.literal('commitment_reject'),
    payload: CorrectionCommitmentRejectPayloadSchema,
    snapshot: z.undefined().optional()
  })
])
export type CorrectionEntry = z.infer<typeof CorrectionEntrySchema>
// (The on-disk journal is read/validated per-entry in corrections.ts's parseJournalFile — tolerant of a
//  single forward-compat unknown-kind entry — so there is no whole-array schema; a z.array() gate here
//  would fail-closed on exactly the version-skew case that must be tolerated.)

export const PersonEntitySchema = z.object({
  schema_version: z.number().default(BRAIN_SCHEMA_VERSION),
  // The slug this entity is filed under — immutable (rename machinery is a later task). The join key
  // everywhere; `name` stays a plain, mutable display string.
  id: z.string().default(''),
  aliases: z.array(z.string()).default([]),
  name: z.string(),
  role: z.string().nullable().default(null),
  account: z.string().nullable().default(null),
  role_provenance: provenantFieldSchema(z.string()).optional(),
  // Provenance for `account` above — named "org" in the MI-1 plan (the person's organizational
  // affiliation), kept as `org_provenance` so its meaning is clear without renaming the plain field.
  org_provenance: provenantFieldSchema(z.string()).optional(),
  meetings: z.array(MeetingRefSchema).default([]),
  quotes: z.array(z.object({ quote: z.string(), meeting: z.string() })).default([]),
  stance_trail: z.array(z.object({ meeting: z.string(), kind: z.string(), statement: z.string() })).default([]),
  commitments: z.array(LedgerCommitmentSchema).default([])
})
export type PersonEntity = z.infer<typeof PersonEntitySchema>

export const AccountEntitySchema = z.object({
  schema_version: z.number().default(BRAIN_SCHEMA_VERSION),
  id: z.string().default(''),
  aliases: z.array(z.string()).default([]),
  name: z.string(),
  sector: SectorSchema.default('other'),
  sector_confidence: ConfidenceSchema.default('INFERRED'),
  sector_provenance: provenantFieldSchema(SectorSchema).optional(),
  strategic: z.boolean().default(false),
  people: z.array(z.string()).default([]),
  deals: z.array(z.string()).default([]),
  meetings: z.array(MeetingRefSchema).default([]),
  win_reasons: z
    .array(z.object({ statement: z.string(), quote: z.string().default(''), meeting: z.string() }))
    .default([]),
  loss_reasons: z
    .array(z.object({ statement: z.string(), quote: z.string().default(''), meeting: z.string() }))
    .default([])
})
export type AccountEntity = z.infer<typeof AccountEntitySchema>

/** DealEntity.amount's value shape — populated by mergeExtraction (Task MI-4), verification-gated via
 *  verifyExtraction/RENDERABLE_PROVENANCE_STATES (see the ProvenantField doc comment above). */
export const AmountValueSchema = z.object({ value: z.number(), currency: z.string() })

export const DealEntitySchema = z.object({
  schema_version: z.number().default(BRAIN_SCHEMA_VERSION),
  id: z.string().default(''),
  aliases: z.array(z.string()).default([]),
  name: z.string(),
  account: z.string().default(''),
  stage: z.string().default(''),
  stage_provenance: provenantFieldSchema(z.string()).optional(),
  // Outcome is only ever set by an explicit human action (or future CRM sync) — never by the LLM.
  outcome: z.enum(['open', 'won', 'lost']).default('open'),
  win_likelihood_band: BandSchema.nullable().default(null),
  band_evidence: z.string().default(''),
  win_likelihood_band_provenance: provenantFieldSchema(BandSchema.nullable()).optional(),
  velocity: VelocitySchema.default({ signal: 'no-hard-date-found', evidence: '' }),
  velocity_provenance: provenantFieldSchema(VelocitySchema).optional(),
  // Populated + verified since Task MI-4 (mergeExtraction writes it; verifyExtraction/the render-gate
  // control whether it's ever shown — see RENDERABLE_PROVENANCE_STATES and attention.ts's redaction).
  amount: provenantFieldSchema(AmountValueSchema).optional(),
  close_date: provenantFieldSchema(z.string()).optional(),
  meetings: z.array(MeetingRefSchema).default([]),
  signals: z.array(MeetingSignalSchema.extend({ meeting: z.string() })).default([]),
  missed_signals: z
    .array(
      z.object({
        statement: z.string(),
        why_it_matters: z.string().default(''),
        quote: z.string().default(''),
        confidence: ConfidenceSchema.default('INFERRED'),
        meeting: z.string()
      })
    )
    .default([]),
  commitments: z.array(LedgerCommitmentSchema).default([]),
  feedback: z
    .array(
      z.object({
        note: z.string(),
        quote: z.string().default(''),
        confidence: ConfidenceSchema.default('INFERRED'),
        meeting: z.string()
      })
    )
    .default([])
})
export type DealEntity = z.infer<typeof DealEntitySchema>

export const GraphNodeSchema = z.object({
  id: z.string(), // "<type>:<slug>"
  type: z.enum(['account', 'person', 'deal', 'sector', 'meeting']),
  label: z.string()
})
export const GraphEdgeSchema = z.object({
  from: z.string(),
  to: z.string(),
  rel: z.string(), // works-at | discussed-in | belongs-to | in-sector | attends
  confidence: ConfidenceSchema.default('EXTRACTED')
})
export const BrainGraphSchema = z.object({
  nodes: z.array(GraphNodeSchema).default([]),
  edges: z.array(GraphEdgeSchema).default([])
})
export type BrainGraph = z.infer<typeof BrainGraphSchema>

export const BrainIndexSchema = z.object({
  schema_version: z.number().default(BRAIN_SCHEMA_VERSION),
  // Ingest log keyed by source file basename — makes rebuilds/backfills resumable and idempotent.
  ingested: z
    .record(
      z.string(),
      z.object({
        at: z.number(),
        ok: z.boolean(),
        error: z.string().optional(),
        /** mtime/size snapshot of the source consumed by this record. Missing means a legacy record. */
        sourceVersion: z.string().optional(),
        /** Ingestion-bound SHA-256 of exact source bytes and canonical root identity; absent on legacy rows. */
        sourceDigest: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
        sourceRootId: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
        /** Consecutive failed extraction attempts for persisted retry pacing. */
        attempts: z.number().int().nonnegative().optional(),
        /** Earliest time an automatic background scan may retry this unchanged failed source. */
        retryAfter: z.number().optional(),
        /** True once `attempts` reaches MAX_INGEST_ATTEMPTS (infra/scheduler/policy.ts). Automatic triggers
         *  never requeue it; only an explicit user Retry revives it. */
        exhausted: z.boolean().optional(),
        /** Retention filter: the meeting was deliberately not stored (reason code), with its CallType. */
        skipped: RetentionSkipReasonSchema.optional(),
        callType: CallTypeSchema.optional(),
        needsClassification: z.boolean().optional(),
        /** Set when this device could not read the source (a cloud-only placeholder, a lock, a vanished or
         *  undecryptable file). Such a failure spends no attempt; automatic scans retry once the file's ctime
         *  differs from `changedAtMs`. Replaced by the next outcome. */
        unreadable: z.object({ changedAtMs: z.number().optional() }).optional()
      })
    )
    .default({}),
  // Lint findings (contradictions/staleness). Surfaced in the dashboard; never auto-resolved.
  warnings: z.array(z.string()).default([]),
  // True from "user asked for a backfill" until the queue fully drains — lets a quit/relaunch resume
  // the remaining transcripts automatically instead of stalling until someone re-clicks the button.
  backfillRequested: z.boolean().default(false),
  // MI-2.5 Fix E: true from "brain:rebuildAll started" until replayCorrections has actually completed —
  // survives a quit/crash mid-rebuild independently of backfillRequested (which can already be cleared by
  // the time the crash happens, if the re-extraction backfill itself finished before the replay step
  // did). resumeBackfillIfPending (ingest.ts) checks this on boot and runs the replay if it's still true,
  // so an interrupted rebuild always finishes with its corrections re-applied, never silently reverted.
  replayPending: z.boolean().default(false),
  // MI-2.5 review Fix 2: the last rebuild replay's failure reason, when it could not run (a corrupt/
  // blocked journal, or an exception mid-replay). Set by finishRebuildReplay on failure and cleared on a
  // clean replay; while set, `replayPending` is deliberately NOT cleared, so a rebuild that replayed zero
  // corrections never reports success — the failure is surfaced (also mirrored into `warnings`) instead
  // of the pre-fix behaviour of silently clearing the flag and reverting every human correction.
  replayError: z.string().optional(),
  /** Monotonic state revision. Dashboard status polling uses this to refresh same-count changes. */
  revision: z.number().int().nonnegative().default(0),
  /** A source edit/delete requires a clean derived-brain rebuild, not an incremental merge. */
  sourceRefreshRequested: z.boolean().default(false),
  // Daily cap on BULK background rescans (Mantu Intelligence dashboard open + the periodic OneDrive
  // reconciliation tick) — see ingest.ts's requestBackfill(). Deliberately does NOT gate a live meeting's
  // own save-time enqueueIngest(): that is the user's own new meeting and must always index immediately;
  // this only bounds how often the app goes looking for OLD/drifted work on its own. `dailyRunDate` is a
  // plain 'YYYY-MM-DD' (local calendar day); a mismatch against today resets `dailyRunCount` to 0.
  dailyRunDate: z.string().default(''),
  dailyRunCount: z.number().int().nonnegative().default(0)
})
export type BrainIndex = z.infer<typeof BrainIndexSchema>

/** Full assembled dataset returned by IPC brain:read — everything the Intelligence dashboard renders. */
export interface BrainRead {
  index: BrainIndex
  graph: BrainGraph
  people: PersonEntity[]
  accounts: AccountEntity[]
  deals: DealEntity[]
  /** Per-meeting extractions (title/sentiment/topics + ingest-stamped source_file/date) — feeds
   *  call-grade timelines and meeting feeds without the dashboard re-deriving them from entity refs. */
  meetings: MeetingExtraction[]
  /** Human deal decisions keyed by deal entity id (readBrainDashboard). Absent on an older host. */
  decisions?: Record<string, DealDecision>
  /** The decisions sidecar could not be read on this device (decisions is then empty). */
  decisionsUnavailable?: boolean
}

/** Renderer/dashboard-facing status summary. */
export interface BrainStatus {
  meetings: number
  /** Successful source filenames, used to detect a newly saved meeting even when totals match. */
  ingestedFiles: string[]
  people: number
  accounts: number
  deals: number
  nodes: number
  edges: number
  warnings: number
  /** Monotonic persisted state version, including same-count repairs and corrections. */
  revision: number
  /** `done` is every settled queue job; `failed`, when nonzero, identifies settled jobs that were not
   * successfully mapped and need a retry rather than being counted as completed intelligence. */
  backfill?: { total: number; done: number; failed?: number; preparing?: boolean; running: boolean }
  /** Newly saved/imported meetings map in the background independently of a historical Index batch. */
  live?: { pending: number; running: boolean }
  // MI-2.5 review round 3: true while the correction journal is durably locked after a genuine
  // corruption was detected + preserved. Computed fresh each poll from the on-disk sentinel (the lock
  // file is the source of truth), so BrainView can offer an in-app "Reset corrections lock" affordance
  // instead of the user having to hand-delete a hidden .brain file. A TRANSIENT unreadable/undecryptable
  // journal never sets this (it self-heals) — only the durable, human-resolvable case does.
  corruptionBlocked?: boolean
  /** MQA-230: true while entity files can still hold items attributed to an already-deleted meeting —
   *  the deferred source refresh that re-derives them needs a usable provider, so the wait can be long.
   *  Lets the UI say the cleanup is pending instead of silently claiming the delete was complete. */
  cleanupPending?: boolean
  /** Durable (index-derived) count of sources still being retried — computed fresh from idx.ingested
   *  every poll, unlike the ephemeral `backfill.failed` run counter above, which resets whenever a new
   *  backfill run starts. DISJOINT from `exhausted`: `failed + exhausted` is every currently-failing
   *  source, and stays nonzero (keeping the BrainView banner up) for as long as any of them do,
   *  regardless of whether a backfill happens to be running right now. */
  failed?: number
  /** Count of sources that hit MAX_INGEST_ATTEMPTS and stopped being retried automatically — a manual
   *  retry (Retry index) is required to clear it. Disjoint from `failed` above. */
  exhausted?: number
  /** The most common error string among current failures, only when at least 3 failing sources share it
   *  — lets the dashboard name the actual blocker ("Your AI provider is failing: <topError>") instead of
   *  a generic "some meetings failed" once a pattern (not a one-off) is evident. */
  topError?: string
  /** Failing (ok:false) source filenames — the failed-side counterpart to `ingestedFiles`, so a per-
   *  meeting indicator (indexed/pending/failed) can be derived without a second, heavier IPC round trip. */
  failedFiles?: string[]
  /** Per-file detail (file/error/exhausted) for up to 20 currently-failing sources — the file-and-reason
   *  counterpart to `failedFiles` above, deliberately bounded so a large ledger never ships whole over
   *  IPC. Powers the failed-row tooltip (RecallView) and the expandable failure detail (BrainView). */
  failedDetails?: { file: string; error: string; exhausted: boolean }[]
  /** True from "a backfill was requested" until the queue fully drains (see ingest.ts's `backfillRequested`
   *  index flag) — lets a per-meeting indicator distinguish "queued, not yet attempted" (pending) from a
   *  source with no ingest activity at all. */
  backfillRequested?: boolean
  /** Last successful solid Intelligence index (06:00 / 12:00 / 18:00 local time or a catch-up). */
  lastIndexedAt?: number
  /** Full scheduled/import/manual index pass, including recap writes and final publication. */
  intelligenceIndex?: { running: boolean; lastError?: string }
  /** requireAuth / provider failures must surface here instead of a silent null. */
  error?: string
  /** Set while index.json exists but cannot be used on this device (M2-0003). Indexing is paused and
   *  nothing was changed. */
  indexUnavailable?: IndexUnavailableCause
  /** What a read of the verified owner's partition found (G19): signed-out, locked, partition-empty, ... */
  recallStatus?: RecallStatus
}

/**
 * The extraction prompt (schema layer). Grounding rules mirror the app's existing discipline: cite or
 * stay silent, "null/empty" is a valid answer, absolutely no invented names, dates, or quotes.
 */
export const BRAIN_EXTRACTION_PROMPT = `You are the ingestion step of a meeting knowledge base. Read the meeting transcript and return ONLY a single JSON object (no markdown fences, no commentary) with exactly these fields:

{
  "title24": "2-4 words naming what was discussed",
  "topics": ["3-5 short topic tags"],
  "sentiment": "good" | "mixed" | "concerning",
  "account": {"name": "...", "sector": "retail|banking|insurance|pharma|healthcare|automotive|energy|telecom|technology|public-sector|manufacturing|logistics|media|aerospace-defense|consumer-goods|professional-services|other", "sector_confidence": "EXTRACTED|INFERRED|AMBIGUOUS", "confidence": "EXTRACTED|INFERRED|AMBIGUOUS"} or null,
  "people": [{"name": "...", "role": "..." or null, "org": "..." or null, "confidence": "EXTRACTED|INFERRED|AMBIGUOUS"}],
  "deal": {"name": "...", "stage": "...", "win_likelihood_band": "good|mixed|concerning" or null, "band_evidence": "...", "velocity": {"signal": "hard-calendar-gate|soft-organizational-gate|no-hard-date-found", "evidence": "..."}, "amount": {"value": 2400000, "currency": "EUR", "quote": "verbatim transcript line stating the amount"} (omit entirely unless explicitly stated), "close_date": {"value": "as stated (e.g. '2026-09-30' or 'Q3 2026')", "quote": "verbatim transcript line stating the date"} (omit entirely unless explicitly stated)} or null,
  "signals": [{"kind": "positive|objection|neutral", "statement": "...", "quote": "verbatim transcript line or empty string", "confidence": "EXTRACTED|INFERRED|AMBIGUOUS"}],
  "missed_signals": [{"statement": "an opening or risk the seller did not pursue", "why_it_matters": "...", "quote": "the verbatim moment showing the missed opening, or empty string", "confidence": "EXTRACTED|INFERRED|AMBIGUOUS"}],
  "commitments": [{"text": "what was promised, as a short actionable sentence", "by": "you" | "them" | "Person Name", "due_hint": "verbatim timing words ('by Friday', 'after the board') or empty string", "quote": "verbatim transcript line or empty string", "confidence": "EXTRACTED|INFERRED|AMBIGUOUS"}],
  "numeric_facts": [{"kind": "amount|percent|date|headcount", "value": 2400000, "unit": "EUR|%|null", "quote": "verbatim transcript line stating this exact number", "confidence": "EXTRACTED|INFERRED|AMBIGUOUS"}],
  "feedback": [{"note": "one short coaching note grounded in this call", "quote": "the verbatim moment the note is anchored to, or empty string", "confidence": "EXTRACTED|INFERRED|AMBIGUOUS"}]
}

Hard rules:
- Ground everything in the transcript. A "quote" must be a verbatim line from it; if you cannot quote, use "" and mark the item INFERRED.
- null / empty arrays are correct answers when the transcript doesn't support more. NEVER invent names, companies, dates, or numbers.
- Only name an account/deal when the transcript makes it reasonably clear; personal or internal chats get account=null, deal=null.
- sector: your best classification of the ACCOUNT's industry; INFERRED unless stated outright.
- win_likelihood_band is a qualitative judgement with band_evidence citing why — never output probabilities.
- velocity: "hard-calendar-gate" only for a concrete date/meeting commitment (quote it); vague intent is "soft-organizational-gate"; otherwise "no-hard-date-found".
- deal.amount / deal.close_date: only when explicitly stated with a verbatim quote; otherwise omit the field (never guess or carry one over).
- numeric_facts: only numbers ACTUALLY STATED (amounts, percentages, headcounts, dates), each with its own verbatim quote; value exactly as stated, never converted or computed. Omit it if you cannot quote it.
- commitments: only promises actually SPOKEN and owned ("I'll send the deck"). "you" = the app's user, "them" = the other side, or a name. Aspirations ("we should...") are not commitments.
- A "## Debrief (off the record)" section, when present, is the user's own post-meeting gut-read (what was NOT said aloud). Use it for signals, missed_signals, and sentiment — always tagged INFERRED, never quoted as if spoken, and never a source of commitments.
- feedback / missed_signals confidence: EXTRACTED only when you can quote the exact moment; a judgement without a quotable anchor is INFERRED; a stretch is AMBIGUOUS. Differentiate honestly — do not tag everything the same.
${BRAIN_RETENTION_RULES}
- Keep every string concise. Reply with the JSON object only.`

const ELIGIBLE_SOURCE_MODES = new Set([
  'general',
  'meeting',
  'sales',
  'negotiation',
  'presentation',
  'support',
  'cold-call'
])

/** Classifies configured built-in modes only. Transcript content never affects this result. */
export function classifyMeetingSourceUse(mode: string): SourceUse {
  if (mode === 'interview' || mode === 'recruiting') return 'employment'
  if (ELIGIBLE_SOURCE_MODES.has(mode)) return 'eligible'
  return 'unknown'
}
