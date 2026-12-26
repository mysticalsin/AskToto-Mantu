import type {
  DashboardData,
  Deal,
  DealAmount,
  Claim,
  GraphNode,
  GraphEdge,
  ScopeSummary,
  WinLikelihoodBand,
  Commitment,
  Account,
  Person,
  FieldState,
  FieldValue,
  MeetingFeedRow,
  IngestError,
  StatusCounts,
  DealDecisionView,
  DecisionResult,
  UnreadMeeting,
  CompanySuggestion
} from '../types/data'
import { buildGoingCold } from './goingCold.ts'
import { slug } from './slug.ts'
import { localDay } from '../../../src/shared/brain-decision-labels'
import { classifyExternalMeeting } from '../../../src/shared/mantu-domains'
import { adaptCalls } from './opportunity/adapt.ts'
import { categorize, groundingOf, toInsights } from './coachingInsights.ts'
import { evidenceForMeetings, meetingSignal } from './meetingContent.ts'
import type { BrainCallMetrics, BrainOpportunity } from './opportunity/types.ts'

/**
 * Adapter: AskToto's live brain (window.intelligence.getData(), IPC brain:read) → this dashboard's
 * display contract. The brain is the source of truth; this file only reshapes — it must never invent
 * facts. Where the brain genuinely lacks a field the old vault pipeline had (deal value, call grades),
 * the honest empty value is used, and the views already render those gaps gracefully.
 */

// ── Brain shapes (mirror src/shared/brain.ts in the host app; kept loose on purpose) ─────────────
// This is a workspace boundary (intelligence/ cannot import src/shared) so these are hand-mirrored,
// not imported. Source of truth + line numbers as of this writing, re-check on brain.ts schema changes:
//   ConfidenceSchema             brain.ts:15    MeetingSignalSchema   brain.ts:42-47
//   CommitmentSchema/Ledger      brain.ts:54-69 MeetingExtractionSchema brain.ts:72-132 (meetings feed)
//   PersonEntitySchema           brain.ts:142-151 (role/meetings/stance_trail/commitments)
//   AccountEntitySchema          brain.ts:153-164 (win_reasons/loss_reasons)
//   DealEntitySchema             brain.ts:166-200 (band_evidence/velocity/commitments)
//   GraphNodeSchema/GraphEdgeSchema/BrainGraphSchema brain.ts:202-217
//   BrainIndexSchema              brain.ts:219-229 (ingested/warnings)
//   BrainRead (assembled shape)   brain.ts:232-241
export type Conf = 'EXTRACTED' | 'INFERRED' | 'AMBIGUOUS'
interface BrainSignal { kind: 'positive' | 'objection' | 'neutral'; statement: string; quote: string; confidence: Conf; meeting: string }
interface BrainCommitment { text: string; by: string; status: string; due_hint?: string; quote?: string; confidence?: Conf; meeting?: string; date?: string }
// MI-2.5 Fix C: the dashboard needs a ProvenantField sidecar's `.state` (does the Accept affordance show), and for a
// pending one its raw `.value` (the value under review, sent back with a dismissal so the host can refuse a stale one)
// and the host's derived `.suppressed` marker (a dismissed suggestion is neither pending nor shown). The quote,
// source_file, superseded history and the dismissed fingerprints stay server-side.
interface BrainProvenance { state?: string; value?: unknown; suppressed?: boolean; source_file?: string }
// MI-4: amount/close_date have NO plain sibling field the way stage/velocity do — the provenant
// sidecar IS the only place the value lives (DealEntitySchema — brain.ts:436-437), so these mirrors
// need the full { value, quote, state } shape, not just BrainProvenance's bare .state.
interface BrainAmountField {
  value: { value: number; currency: string }
  quote?: string
  source_file?: string
  state?: string
  suppressed?: boolean
}
interface BrainCloseDateField { value: string; quote?: string; source_file?: string; state?: string; suppressed?: boolean }

/** Mirrors isDismissedSuggestion (src/shared/provenance-dismiss.ts): this bundle does not import @shared. An
 *  `extracted` value the host marked suppressed is neither a pending suggestion nor shown. */
export function isDismissedSuggestion(f: { state?: string; suppressed?: boolean } | undefined): boolean {
  return !!f && (f.state ?? 'extracted') === 'extracted' && f.suppressed === true
}
/** Mirrors DealDecision (src/shared/brain-decision.ts), the `.brain/deal-decisions.json` record. */
interface BrainDecision {
  result: DecisionResult
  decided_on: string
  opened_on?: string
  reason_category: string
  reason: string
  evidence?: string[]
}
export interface BrainDeal {
  /** The entity's stable id (the file slug, and the key of BrainRead.decisions). Absent on older reads. */
  id?: string
  aliases?: string[]
  name: string
  account: string
  stage: string
  outcome: 'open' | 'won' | 'lost'
  win_likelihood_band: WinLikelihoodBand | null
  band_evidence: string
  velocity: { signal: 'hard-calendar-gate' | 'soft-organizational-gate' | 'no-hard-date-found'; evidence: string }
  meetings: Array<{ file: string; date: string; title: string }>
  signals: BrainSignal[]
  missed_signals: Array<{ statement: string; why_it_matters: string; quote?: string; confidence?: Conf; meeting: string }>
  feedback: Array<{ note: string; quote?: string; confidence?: Conf; meeting: string }>
  commitments?: BrainCommitment[]
  stage_provenance?: BrainProvenance
  win_likelihood_band_provenance?: BrainProvenance
  velocity_provenance?: BrainProvenance
  amount?: BrainAmountField
  close_date?: BrainCloseDateField
}
interface BrainMeeting {
  source_file: string
  date: string
  title24: string
  sentiment: WinLikelihoodBand
  topics: string[]
  account: { name: string } | null
  people?: Array<{ name: string }>
  deal?: { name: string } | null
  signals?: Array<{ statement?: string; quote?: string }>
  commitments?: Array<{ text?: string; quote?: string }>
  feedback?: Array<{ note?: string }>
  // S3b: sales/delivery calls carry the focused-pass block and the deterministic metrics (absent on older meetings).
  call_type?: { category?: string; subtype?: string }
  opportunity?: BrainOpportunity
  call_metrics?: BrainCallMetrics
}
interface BrainAccount {
  id?: string
  aliases?: string[]
  name: string
  sector?: string
  strategic: boolean
  people: string[]
  deals: string[]
  meetings: Array<{ file: string; date: string; title: string }>
  win_reasons: Array<{ statement: string; quote: string; meeting: string }>
  loss_reasons: Array<{ statement: string; quote: string; meeting: string }>
  sector_provenance?: BrainProvenance
}
interface BrainPerson {
  id?: string
  own?: boolean // the user's own entry from an earlier version: promises only, not a person they met
  aliases?: string[]
  name: string
  role: string | null
  account: string | null
  meetings?: Array<{ file: string; date: string; title: string }>
  stance_trail?: Array<{ meeting: string; kind: string; statement: string }>
  commitments?: BrainCommitment[]
  role_provenance?: BrainProvenance
  org_provenance?: BrainProvenance
}

/** Builds a Deal/Account/Person's `field_state` map from its raw provenance sidecars — only the four
 *  ProvenanceState values are ever carried through (see FieldState's doc comment); anything else
 *  (absent sidecar, a schema-drifted/legacy value) is dropped rather than guessed at. Returns undefined
 *  (not `{}`) when nothing qualifies, so a view's `data.field_state?.stage` check stays a clean absence. */
// MI-4 render-gate invariant, mirrored from src/shared/brain.ts's RENDERABLE_PROVENANCE_STATES: a bare
// 'extracted' (LLM-only, never independently confirmed) amount/close_date must NEVER render as a real
// figure — only a human-verified/pinned/edited value may. See amountFrom()/closeDateFrom() below.
const RENDERABLE_STATES = new Set(['verified', 'pinned', 'edited'])

/** Split one amount provenance sidecar into the (confirmed, pending) pair Deal.amount/amount_pending
 *  carry — at most one is ever non-null. Absent sidecar (no amount ever extracted) → both null. */
function amountFrom(f: BrainAmountField | undefined): { amount: DealAmount | null; pending: DealAmount | null } {
  if (!f || isDismissedSuggestion(f)) return { amount: null, pending: null }
  const raw = f.value as { value?: unknown; currency?: unknown } | null | undefined
  if (!raw || typeof raw.value !== 'number' || !Number.isFinite(raw.value) || typeof raw.currency !== 'string' || !raw.currency.trim()) {
    return { amount: null, pending: null }
  }
  const value: DealAmount = { value: raw.value, currency: raw.currency, quote: f.quote ?? '' }
  return RENDERABLE_STATES.has(f.state ?? '') ? { amount: value, pending: null } : { amount: null, pending: value }
}

/** Same split for close_date — see amountFrom(). */
function closeDateFrom(
  f: BrainCloseDateField | undefined
): { close_date: string | null; pending: { value: string; quote: string } | null } {
  if (!f || isDismissedSuggestion(f)) return { close_date: null, pending: null }
  if (typeof f.value !== 'string' || !f.value.trim()) return { close_date: null, pending: null }
  const value = { value: f.value, quote: f.quote ?? '' }
  return RENDERABLE_STATES.has(f.state ?? '') ? { close_date: f.value, pending: null } : { close_date: null, pending: value }
}

/** The amount rule for win likelihood: a band nobody reviewed is a suggestion, never a fact. */
function bandFrom(d: BrainDeal): { band: WinLikelihoodBand | null; pending: WinLikelihoodBand | null; evidence: string } {
  const f = d.win_likelihood_band_provenance
  const value = d.win_likelihood_band ?? null
  if (!value || isDismissedSuggestion(f)) return { band: null, pending: null, evidence: '' }
  return RENDERABLE_STATES.has(f?.state ?? '')
    ? { band: value, pending: null, evidence: d.band_evidence ?? '' }
    : { band: null, pending: value, evidence: '' }
}

type FieldEntry = [string, BrainProvenance | undefined]
const dealFields = (d: BrainDeal): FieldEntry[] => [
  ['stage', d.stage_provenance],
  ['win_likelihood_band', d.win_likelihood_band_provenance],
  ['velocity', d.velocity_provenance],
  ['amount', d.amount],
  ['close_date', d.close_date]
]
const personFields = (p: BrainPerson): FieldEntry[] => [
  ['role', p.role_provenance],
  ['org', p.org_provenance]
]

function fieldState(entries: Array<[string, BrainProvenance | undefined]>): FieldState | undefined {
  type State = 'extracted' | 'verified' | 'edited' | 'pinned'
  const known: readonly State[] = ['extracted', 'verified', 'edited', 'pinned']
  const out: FieldState = {}
  for (const [field, p] of entries) {
    if (isDismissedSuggestion(p)) continue
    const match = known.find((k) => k === p?.state)
    if (match) out[field] = match
  }
  return Object.keys(out).length ? out : undefined
}
/** The raw value of each field that is a pending suggestion, keyed like field_state (sent back with a dismissal). */
function fieldValue(entries: Array<[string, BrainProvenance | undefined]>): FieldValue | undefined {
  const out: FieldValue = {}
  for (const [field, p] of entries) if (p?.state === 'extracted' && !isDismissedSuggestion(p)) out[field] = p.value
  return Object.keys(out).length ? out : undefined
}
export interface BrainRead {
  index: {
    warnings: string[]
    revision?: number
    ingested: Record<string, { at: number; ok: boolean; error?: string; sourceVersion?: string; attempts?: number; retryAfter?: number; exhausted?: boolean }>
  }
  graph: { nodes: Array<{ id: string; type: string; label: string }>; edges: Array<{ from: string; to: string; rel: string; confidence: Conf }> }
  people: BrainPerson[]
  accounts: BrainAccount[]
  deals: BrainDeal[]
  meetings?: BrainMeeting[]
  /** Past calendar meetings: who was invited, and the meeting file each one was recorded as. */
  agendaHistory?: Array<{ linkedMeetingFile?: string; attendees: Array<{ name?: string; email?: string }> }>
  /** Deal decisions keyed by deal slug. Absent on an older host. */
  decisions?: Record<string, BrainDecision>
  /** The decisions sidecar could not be read on this device (decisions is then empty). */
  decisionsUnavailable?: boolean
  /** Meetings no model has read yet, with only what is certain about them. */
  unread?: UnreadMeeting[]
  unread_total?: DashboardData['unread_total']
  /** False when no AI is set up to read them. */
  ai_ready?: boolean
  company_suggestions?: CompanySuggestion[]
}

declare global {
  interface Window {
    intelligence?: {
      getData: () => Promise<BrainRead>
      getStatus: () => Promise<unknown>
      backfill: () => Promise<{ queued: number; deferred?: string; preparing?: boolean; error?: string }>
      runPass?: () => Promise<{ queued: number; error?: string; upToDate?: boolean }>
      forceOrganize?: () => Promise<{
        ok: boolean
        ran: boolean
        skipped?: string
        receipt: {
          ok: boolean
          engine: 'js-fallback'
          date: string
          forced: boolean
          filesWritten: number
          filesPruned: number
          people: number
          organizations: number
          projects: number
          decisions: number
          meetings: number
          topics: number
          connections: number
          durationMs: number
          error?: string
        } | null
        error?: string
      }>
      getOkfStatus?: () => Promise<{
        lastRunDate: string | null
        lastRunAt: number | null
        lastSummary: {
          engine: 'js-fallback'
          date: string
          filesWritten: number
          filesPruned: number
          meetings: number
          connections: number
          durationMs: number
        } | null
      } | null>
      // Dashboard suggestion accept/dismiss (deferred CRM pattern 3) — see src/preload/intelligence.ts
      // in the host app for the real signature this mirrors.
      fieldDecision: (payload: {
        entityKind: 'person' | 'account' | 'deal'
        entityId: string
        field: string
        decision: 'accept' | 'dismiss'
        expectedValue?: unknown
      }) => Promise<{ ok: boolean; error?: string }>
      /** Open the meeting a line comes from in Métis, at those words when given. */
      openSource?: (file: string, passage?: string) => Promise<{ ok: boolean; error?: string }>
      companyMerge?: (fromId: string, intoId: string) => Promise<{ ok: boolean; error?: string; seq?: number }>
      companyKeepApart?: (fromId: string, intoId: string) => Promise<{ ok: boolean; error?: string }>
      companyUndo?: (seq: number) => Promise<{ ok: boolean; error?: string }>
    }
  }
}

const confidenceOf = (c: Conf): number => (c === 'EXTRACTED' ? 0.9 : c === 'INFERRED' ? 0.6 : 0.3)

/** Normalizes a brain commitment (ledger entry, loose `status: string`) into the display shape's strict
 *  status union.
 *
 *  Callers MUST drop `status === 'rejected'` rows before calling this. 'rejected' is a human override for
 *  a promise that was never actually made (LedgerCommitmentSchema, src/shared/brain.ts) — its schema
 *  comment says every `status === 'open'` filter excludes it for free, which is true of every surface
 *  that FILTERS on open and exactly false here, because this function MAPS anything unrecognized TO
 *  'open'. Left unfiltered, a promise the user struck out in Métis came back as a live obligation on the
 *  dashboard they make decisions from, counted in the open tile, the aging buckets and the attention
 *  score, while goingCold.ts (which does filter) disagreed about the same row.
 *
 *  With rejected rows excluded at both call sites, the fallback below only ever catches a genuinely
 *  legacy status with no value, mirroring LedgerCommitmentSchema's own default. */
function toCommitment(c: BrainCommitment): Commitment {
  return {
    text: c.text,
    by: c.by,
    status: c.status === 'kept' || c.status === 'broken' ? c.status : 'open',
    due_hint: c.due_hint ?? '',
    quote: c.quote ?? '',
    date: c.date ?? '',
    meeting: c.meeting ?? ''
  }
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/** The local day of a meeting: due dates count from it, so a UTC day would be one off in the evening. */
function meetingDay(value: string | undefined): string {
  const text = value ?? ''
  return text.length > 10 && Number.isFinite(Date.parse(text)) ? localDay(new Date(text)) : text.slice(0, 10)
}
const DAY_MS = 86_400_000

/** Whole days from one YYYY-MM-DD to another (UTC arithmetic, so DST never shifts it). */
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)

/** Resolve one sidecar record against its deal: opened date (override, else earliest meeting, else unknown) and
 *  whole days to decision. An inverted pair gives null days: bad data is reported as unknown, never clamped. */
function toDecision(r: BrainDecision, meetingDays: string[]): DealDecisionView {
  const openedOn = r.opened_on ?? meetingDays[0] ?? null
  const days = openedOn ? daysBetween(openedOn, r.decided_on) : null
  return {
    result: r.result,
    decidedOn: r.decided_on,
    openedOn,
    openedFrom: r.opened_on ? 'override' : openedOn ? 'first-meeting' : 'unknown',
    daysToDecision: days !== null && days >= 0 ? days : null,
    reasonCategory: r.reason_category,
    reason: r.reason,
    evidence: r.evidence ?? []
  }
}

const safeSector = (sector: string | null | undefined): string => (sector ?? '').trim() || 'other'

function indexEntities<T extends { id?: string; name: string; aliases?: string[] }>(items: readonly T[]): Map<string, T> {
  const map = new Map<string, T>()
  for (const item of items) {
    if (item.id) map.set(item.id, item)
    const nameSlug = slug(item.name)
    if (nameSlug && !map.has(nameSlug)) map.set(nameSlug, item)
  }
  for (const item of items) {
    for (const al of item.aliases ?? []) {
      const alSlug = slug(al)
      if (alSlug && !map.has(alSlug)) map.set(alSlug, item)
    }
  }
  return map
}

function toDeal(
  d: BrainDeal,
  accountBySlug: Map<string, BrainAccount>,
  meetingsByFile: Map<string, BrainMeeting>,
  decisions: Record<string, BrainDecision>,
  withOutsiders: ReadonlySet<string>
): Deal {
  // raised_by and was_deciding_factor are deliberately absent: the signal extraction schema has no
  // "who raised this" or "was this the deciding factor" field to ground either in, and the previous
  // code faked them ('meeting participant', false) — an honest adapter omits what it doesn't know.
  const dealId = d.id || slug(d.name)
  const claims: Claim[] = (d.signals ?? []).map((sig, i) => ({
    claim_id: `${dealId}-${i}`,
    statement: sig.statement,
    category: categorize(sig.statement + ' ' + sig.quote),
    stance: sig.kind === 'positive' ? 'positive-signal' : sig.kind === 'objection' ? 'objection' : 'neutral-observation',
    source: {
      file: sig.meeting,
      quote_or_paraphrase: sig.quote || sig.statement,
      quoted: !!sig.quote,
      grounding: sig.quote ? groundingOf(sig.confidence) : 'assumed'
    },
    confidence: confidenceOf(sig.confidence)
  }))
  // Per-call mood timeline: join the deal's meeting refs to their extractions' sentiment. `grade` holds
  // that mood and nothing else, and is labelled as a mood; meetings whose extraction hasn't landed yet
  // (backfill still running) simply don't appear rather than guessing.
  const dealMeetings = d.meetings ?? []
  const call_grades = dealMeetings
    .map((ref) => {
      const m = meetingsByFile.get(ref.file)
      if (!m) return null
      return {
        file: ref.file,
        date: meetingDay(m.date || ref.date),
        label: m.title24 || ref.title,
        grade: m.sentiment,
        note: (m.topics ?? []).slice(0, 3).join(' · '),
        is_client_facing: m.account && withOutsiders.has(ref.file) ? true : undefined
      }
    })
    .filter((g): g is NonNullable<typeof g> => g !== null)
    .sort((a, b) => a.date.localeCompare(b.date))

  const meetingDays = dealMeetings
    .map((ref) => meetingDay(ref.date))
    .filter((day) => ISO_DAY.test(day))
    .sort()
  // The sidecar is keyed by the entity's stable id (the file slug); an older read without ids falls back to
  // the slug of the display name, the same key brain:setDealDecision resolves a name to.
  // A decision only counts while it agrees with the deal's outcome: the plain open/won/lost control can still
  // reopen or flip a deal without touching the sidecar, and the outcome is the newer human word then.
  const candidate = (d.id ? decisions[d.id] : undefined) ?? decisions[slug(d.name)]
  const record =
    candidate && (candidate.result === 'won' ? 'won' : 'lost') === d.outcome ? candidate : undefined

  const { amount, pending: amountPending } = amountFrom(d.amount)
  const { close_date, pending: closeDatePending } = closeDateFrom(d.close_date)
  const likelihood = bandFrom(d)

  return {
    bid_id: dealId,
    account: d.account,
    sector: safeSector((d.account ? accountBySlug.get(slug(d.account)) : undefined)?.sector),
    display_name: d.name,
    outcome: d.outcome,
    win_likelihood_band: likelihood.band, // null stays "ungraded": never fabricate a band
    win_likelihood_band_pending: likelihood.pending,
    win_likelihood_band_pending_evidence: likelihood.pending ? (d.band_evidence ?? '') : '',
    amount,
    amount_pending: amountPending,
    amount_meeting: d.amount?.source_file,
    close_date_meeting: d.close_date?.source_file,
    close_date_quote: d.close_date?.quote,
    stage_meeting: d.stage_provenance?.source_file,
    band_meeting: d.win_likelihood_band_provenance?.source_file,
    close_date,
    close_date_pending: closeDatePending,
    stage: d.stage || 'Stage unknown',
    band_evidence: likelihood.evidence,
    velocity: d.velocity,
    claims,
    call_grades,
    commitments: (d.commitments ?? []).filter((c) => c.status !== 'rejected').map(toCommitment),
    meetings: dealMeetings,
    meetingDays,
    ...(record ? { decision: toDecision(record, meetingDays) } : {}),
    field_state: fieldState(dealFields(d)),
    field_value: fieldValue(dealFields(d))
  }
}

/**
 * Deterministic label propagation (Raghavan et al., asynchronous variant) for real graph-structural
 * clusters. Connected components (the previous approach) collapse an entire connected graph into ONE
 * community the moment any edge bridges two otherwise-separate clusters — exactly the case AskToto's
 * graph hits once a single cross-account edge exists. Label propagation instead lets each node adopt
 * its neighborhood's majority label, which respects locally dense sub-clusters (an account with its
 * people/deals/sector) even when a thin bridge connects them to the rest of the graph.
 *
 * Determinism, on purpose (no randomness anywhere):
 *   - Node processing order is always the input `nodes` array order (never shuffled).
 *   - Updates are asynchronous (a node sees neighbors already updated earlier in the SAME round) —
 *     standard practice to avoid oscillation, and reproducible here because the order is fixed.
 *   - Ties are broken by keeping the node's current label when it's among the winners, else by the
 *     first-encountered label in (fixed) neighbor order — never by comparing label strings/ids.
 *   - A small, fixed round count (4) intentionally stops short of full convergence: convergence is
 *     what collapses everything into one or two giant communities; a few rounds preserve the more
 *     useful, smaller local clusters.
 */
const LABEL_PROPAGATION_ROUNDS = 4

function communities(nodes: GraphNode[], edges: GraphEdge[]): void {
  const index = new Map(nodes.map((n, i) => [n.id, i]))
  const adjacency: string[][] = nodes.map(() => [])
  for (const e of edges) {
    const a = index.get(e.from)
    const b = index.get(e.to)
    if (a === undefined || b === undefined || a === b) continue
    adjacency[a].push(e.to)
    adjacency[b].push(e.from)
  }

  const label = new Map<string, string>(nodes.map((n) => [n.id, n.id]))
  for (let round = 0; round < LABEL_PROPAGATION_ROUNDS; round++) {
    let changed = false
    for (let i = 0; i < nodes.length; i++) {
      const neighbors = adjacency[i]
      if (neighbors.length === 0) continue
      const counts = new Map<string, number>()
      for (const nb of neighbors) {
        const l = label.get(nb)!
        counts.set(l, (counts.get(l) ?? 0) + 1)
      }
      const own = label.get(nodes[i].id)!
      let best = own
      let bestCount = counts.get(own) ?? 0
      for (const [candidate, count] of counts) {
        if (count > bestCount) {
          best = candidate
          bestCount = count
        }
      }
      if (best !== own) {
        label.set(nodes[i].id, best)
        changed = true
      }
    }
    if (!changed) break // stable early — no need to burn the remaining rounds
  }

  const communityIdOf = new Map<string, number>()
  const members = new Map<number, GraphNode[]>()
  for (const n of nodes) {
    const l = label.get(n.id)!
    if (!communityIdOf.has(l)) {
      let hash = 0
      for (let i = 0; i < l.length; i++) hash = (hash * 31 + l.charCodeAt(i)) | 0
      communityIdOf.set(l, hash >>> 0)
    }
    const cid = communityIdOf.get(l)!
    n.community_id = cid
    if (!members.has(cid)) members.set(cid, [])
    members.get(cid)!.push(n)
  }
  for (const [, ns] of members) {
    // Label by the dominant sector, else the account, else the first label — real groupings, no "Community N".
    const bySector = new Map<string, number>()
    for (const n of ns) if (n.sector) bySector.set(n.sector, (bySector.get(n.sector) ?? 0) + 1)
    const top = [...bySector.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
    const communityLabel = top ?? ns.find((n) => n.type === 'account')?.label ?? ns[0]?.label ?? 'group'
    for (const n of ns) n.community_label = communityLabel
  }
}

/** Latest dated ref from an entity's own meeting list — real, derived, never fabricated. Used to give
 *  the graph's info panel an actual source reference instead of just id+label+type (see GraphNode's
 *  ref/date/is_client_facing doc comment in types/data.ts). */
function latestMeetingRef(
  refs: Array<{ file: string; date: string; title: string }> | undefined
): { file: string; date: string } | null {
  const dated = (refs ?? []).filter((m) => m.date)
  if (!dated.length) return null
  const last = dated.reduce((a, b) => (a.date > b.date ? a : b))
  return { file: last.file, date: last.date }
}

export function brainToDashboard(b: BrainRead): DashboardData {
  const rawAccounts = b.accounts ?? []
  const rawDeals = b.deals ?? []
  const rawPeople = b.people ?? []
  const rawNodes = b.graph?.nodes ?? []
  const rawEdges = b.graph?.edges ?? []
  const rawIngested = b.index?.ingested ?? {}
  const rawWarnings = b.index?.warnings ?? []

  const accountByKey = indexEntities(rawAccounts)
  const personByKey = indexEntities(rawPeople)
  const dealByKey = indexEntities(rawDeals)

  // Raw extraction files can survive a crash before their entity merge/index success. They are a local
  // checkpoint, not visible Intelligence until index.json says the source completed successfully.
  const indexedMeetings = (b.meetings ?? []).filter((m) => rawIngested[m.source_file]?.ok)
  const meetingsByFile = new Map(indexedMeetings.map((m) => [m.source_file, m]))
  // A meeting about a client is not a meeting with one: somebody from outside has to have been invited.
  const withOutsiders = new Set(
    (b.agendaHistory ?? []).flatMap((r) =>
      r.linkedMeetingFile && classifyExternalMeeting(r.attendees).isExternal ? [r.linkedMeetingFile] : []
    )
  )
  const deals = rawDeals.map((d) => toDeal(d, accountByKey, meetingsByFile, b.decisions ?? {}, withOutsiders))
  const dealById = new Map(deals.map((d) => [d.bid_id, d]))
  const insights = toInsights(rawDeals)
  const dealByFile = new Map(
    rawDeals.flatMap((d) => (d.meetings ?? []).map((m) => [m.file, d.id || slug(d.name)] as const))
  )

  // Going-Cold layer: freshness per entity from its own dated meeting refs + structural risk
  // (single-threaded deals, unmapped accounts). Stamped once at adapt time.
  const cold = buildGoingCold(b, Date.now())

  const meetingBySlug = new Map(indexedMeetings.map((m) => [slug(m.source_file), m]))
  const accountByMeetingFile = new Map(rawAccounts.flatMap((a) => (a.meetings ?? []).map((m) => [m.file, a] as const)))
  const nodes: GraphNode[] = rawNodes
    .map((n) => {
      const bare = n.id.replace(/^[a-z_]+:/, '')
      const labelSlug = slug(n.label)
      const t = cold.touch.get(n.id) ?? (labelSlug ? cold.touch.get(`${n.type}:${labelSlug}`) : undefined)
      const ownMeeting = n.type === 'meeting' ? meetingBySlug.get(bare) : undefined
      const owner = ownMeeting ? accountByMeetingFile.get(ownMeeting.source_file) : undefined
      const matchedAccount = n.type === 'account' ? (accountByKey.get(bare) ?? accountByKey.get(labelSlug)) : undefined
      const matchedPerson = n.type === 'person' ? (personByKey.get(bare) ?? personByKey.get(labelSlug)) : undefined
      const matchedDeal = n.type === 'deal' ? (dealByKey.get(bare) ?? dealByKey.get(labelSlug)) : undefined
      const entityMeetings =
        n.type === 'account' ? matchedAccount?.meetings
        : n.type === 'person' ? matchedPerson?.meetings
        : n.type === 'deal' ? matchedDeal?.meetings
        : undefined
      const ref = ownMeeting ? { file: ownMeeting.source_file, date: ownMeeting.date } : latestMeetingRef(entityMeetings)
      return {
        id: n.id,
        label: n.label,
        type: n.type as GraphNode['type'],
        // A meeting answers to its own account/sector, so hiding an account or sector also hides the
        // notes that belong to it, instead of leaving them floating, unfiltered, on the canvas.
        account:
          n.type === 'person' ? matchedPerson?.account ?? undefined
          : n.type === 'account' ? (matchedAccount?.name ?? n.label)
          : n.type === 'meeting' ? owner?.name
          : undefined,
        sector:
          n.type === 'account' ? (matchedAccount ? safeSector(matchedAccount.sector) : undefined)
          : n.type === 'sector' ? n.label
          : n.type === 'meeting' ? (owner ? safeSector(owner.sector) : undefined)
          : undefined,
        win_likelihood_band:
          n.type === 'deal' && matchedDeal ? (bandFrom(matchedDeal).band ?? undefined) : undefined,
        bid_id: n.type === 'deal' ? (matchedDeal?.id || bare) : undefined,
        degree: 0,
        community_id: 0,
        community_label: '',
        ref: ref?.file,
        date: ref?.date,
        is_client_facing:
          ref && meetingsByFile.get(ref.file)?.account && withOutsiders.has(ref.file) ? true : undefined,
        last_touch: t?.lastTouch,
        days_quiet: t?.daysQuiet,
        freshness: t?.freshness,
        single_threaded: n.type === 'deal' ? cold.singleThreaded.has(n.id) : undefined,
        unmapped: n.type === 'account' ? cold.unmapped.has(n.id) : undefined
      }
    })
  // Map lookup, not nodes.find() per edge — this reruns on every 10s poll tick during an active
  // backfill, and a linear find() per endpoint made it O(edges × nodes) on what should be O(edges).
  const nodeById = new Map(nodes.map((n) => [n.id, n]))
  const edges: GraphEdge[] = rawEdges
    .filter((e) => nodeById.has(e.from) && nodeById.has(e.to))
    .map((e) => ({ from: e.from, to: e.to, relation: e.rel, confidence: e.confidence }))
  for (const e of edges) {
    nodeById.get(e.from)!.degree++
    nodeById.get(e.to)!.degree++
  }
  communities(nodes, edges)

  const band0 = (): Record<WinLikelihoodBand, number> => ({ good: 0, mixed: 0, concerning: 0 })
  // Sum only HUMAN-CONFIRMED amounts (deal.amount — amount_pending never counts toward a rollup a human
  // hasn't confirmed), grouped per currency: nothing in this pipeline does FX conversion, so a "$120,000"
  // total across a EUR deal and a USD deal would be a fabricated number, not a rollup.
  function sumAmounts(scoped: Deal[]): Array<{ currency: string; value: number }> {
    const byCurrency = new Map<string, number>()
    for (const d of scoped) {
      if (!d.amount) continue
      byCurrency.set(d.amount.currency, (byCurrency.get(d.amount.currency) ?? 0) + d.amount.value)
    }
    return [...byCurrency.entries()].map(([currency, value]) => ({ currency, value }))
  }
  const accountSummaries: ScopeSummary[] = rawAccounts.map((a) => {
    const accId = a.id || slug(a.name)
    const accKeys = new Set<string>([accId, slug(a.name), ...(a.aliases ?? []).map((al) => slug(al))].filter(Boolean))
    const accDeals = deals.filter((d) => {
      if (!d.account) return false
      const dAccSlug = slug(d.account)
      if (accKeys.has(dAccSlug)) return true
      const resolved = accountByKey.get(dAccSlug)
      return resolved !== undefined && (resolved.id || slug(resolved.name)) === accId
    })
    const accDealIds = new Set(accDeals.map((d) => d.bid_id))
    const counts = band0()
    // Ungraded deals (null band) are deliberately NOT counted into any band — no fabrication.
    for (const d of accDeals) if (d.win_likelihood_band) counts[d.win_likelihood_band]++
    return {
      key: accId,
      label: a.name,
      deal_count: accDeals.length,
      total_value: sumAmounts(accDeals),
      band_counts: counts,
      insight_ids: insights.filter((i) => i.deals.some((bd) => accDealIds.has(bd))).map((i) => i.insight_id)
    }
  })
  const sectors = [...new Set(rawAccounts.map((a) => safeSector(a.sector)))]
  const sectorSummaries: ScopeSummary[] = sectors.map((sec) => {
    const inSector = deals.filter((d) => d.sector === sec)
    const counts = band0()
    for (const d of inSector) if (d.win_likelihood_band) counts[d.win_likelihood_band]++
    return {
      key: slug(sec),
      label: sec,
      deal_count: inSector.length,
      total_value: sumAmounts(inSector),
      band_counts: counts,
      // Same rollup as the account summary above, keyed by sector instead of account name — this was
      // hardcoded to [] before, silently emptying every sector's coaching-insight panel.
      insight_ids: insights.filter((i) => i.deals.some((bd) => dealById.get(bd)?.sector === sec)).map((i) => i.insight_id)
    }
  })

  const accountsOut: Account[] = rawAccounts.map((a) => ({
    slug: a.id || slug(a.name),
    name: a.name,
    sector: safeSector(a.sector),
    strategic: a.strategic,
    win_reasons: a.win_reasons ?? [],
    loss_reasons: a.loss_reasons ?? [],
    meetings: a.meetings ?? [],
    field_state: fieldState([['sector', a.sector_provenance]]),
    field_value: fieldValue([['sector', a.sector_provenance]])
  }))

  const peopleOut: Person[] = rawPeople.map((p) => ({
    slug: p.id || slug(p.name),
    name: p.name,
    role: p.role,
    account: p.account,
    stance_trail: p.stance_trail ?? [],
    commitments: (p.commitments ?? []).filter((c) => c.status !== 'rejected').map(toCommitment),
    meetings: p.meetings ?? [],
    field_state: fieldState(personFields(p)),
    field_value: fieldValue(personFields(p))
  }))

  // Newest first — a feed reads top-down by recency, same convention as an inbox.
  // wordCount / note / hasTranscript are copied from fields the brain already stored. No estimate is invented here.
  const meetingEvidence = evidenceForMeetings({ deals: rawDeals, people: rawPeople, accounts: rawAccounts })
  const meetingsFeed: MeetingFeedRow[] = [...indexedMeetings]
    .sort((a, b2) => (b2.date || '').localeCompare(a.date || ''))
    .map((m) => {
      const row: MeetingFeedRow = {
        slug: slug(m.source_file),
        file: m.source_file,
        title24: m.title24,
        date: meetingDay(m.date),
        account: m.account?.name ?? null,
        sentiment: m.sentiment,
        topics: m.topics ?? []
      }
      return Object.assign(
        row,
        meetingSignal(m, meetingEvidence.notesFor(m.source_file), meetingEvidence.hasQuote(m.source_file))
      )
    })

  const ingestErrors: IngestError[] = Object.entries(rawIngested)
    // Pending deferred ingest (ok:false, no error, attempts:0) is waiting for consolidation — not a failure.
    .filter(([, v]) => !v.ok && !!(v.error || v.exhausted || (v.attempts ?? 0) > 0))
    .map(([file, v]) => ({ file, error: v.error ?? '' }))

  const status: StatusCounts = {
    meetings: indexedMeetings.length,
    // 'you' is the user's own promise ledger, not a person they met.
    people: rawPeople.filter((p) => p.id !== 'you' && !p.own).length,
    accounts: rawAccounts.length,
    deals: rawDeals.length,
    nodes: rawNodes.length,
    edges: rawEdges.length
  }

  return {
    meta: {
      is_placeholder: false,
      note: 'Live from your Mantu Intelligence brain, grounded in your meeting transcripts.',
      generated: new Date().toISOString(),
      n_deals: deals.length
    },
    deals,
    coaching_insights: insights,
    calls: adaptCalls(indexedMeetings, dealByFile),
    account_graph: { nodes, edges },
    account_summaries: accountSummaries,
    sector_summaries: sectorSummaries,
    going_cold: cold.rail,
    accounts: accountsOut,
    people: peopleOut,
    meetings_feed: meetingsFeed,
    unread_meetings: b.unread ?? [],
    unread_total: b.unread_total,
    ai_ready: b.ai_ready ?? true,
    company_suggestions: b.company_suggestions ?? [],
    warnings: rawWarnings,
    ingest_errors: ingestErrors,
    status,
    decisionsUnavailable: b.decisionsUnavailable === true
  }
}
