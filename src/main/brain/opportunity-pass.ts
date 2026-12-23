/**
 * Opportunity + coaching pass (enterprise plan S3b): the second, focused model call that follows the main brain
 * extraction. It runs only for sales and delivery calls (routeFor), through the SAME provider routing and fleet
 * model policy as the main extraction (the caller hands in the extraction's own completion function, which walks
 * pickProviderCandidates and narrowAllowedForCapability), with its own small prompt and schema.
 *
 * Local-model behaviour: when the on-device model is the first candidate the pass asks for the lean field set
 * (fewer groups, fewer items) and at most MAX_LOCAL_WINDOWS windows; a meeting that does not fit is skipped with a
 * clear status instead of failing. The pass NEVER fails the main extraction: every error ends as a stored status.
 * The retention filter (applyRetentionFilter) runs on this output afterwards, with evidence required.
 */
import type { MeetingExtraction } from '@shared/brain'
import {
  OpportunityBlockSchema,
  OpportunityPayloadSchema,
  type OpportunityBlock,
  type OpportunityPayload,
  type OpportunityRun
} from '@shared/brain-opportunity'
import {
  buildOpportunityPrompt,
  omittedGroups,
  type OpportunityPassRoute,
  type OpportunityTier
} from '@shared/brain-opportunity-prompt'
import { resolveCallType, routeFor } from '@shared/call-type'
import { INJECTION_GUARD } from '@shared/prompts'
import { extractJsonObject } from './extraction-normalization'
import { classifyMeetingDeterministic } from './retention-stage'

/** What the caller (ingest) provides: the extraction's own provider-routed completion. */
export interface OpportunityPort {
  /** True when the first eligible provider is the on-device model. */
  local: boolean
  /** false (policy: opportunity analysis off): the pass does not run and no opportunity block is written. */
  enabled?: boolean
  complete: (system: string, user: string, id: string) => Promise<{ text: string; provider: string }>
}

const MAX_LOCAL_WINDOWS = 6
const MAX_CLOUD_WINDOWS = 12
const REMINDER = '\n\nREMINDER: your ENTIRE reply must be one valid JSON object. No fences, no prose.'

const isOverflow = (e: unknown): boolean =>
  /exceeds the available context size/i.test(String((e as Error)?.message ?? e))
const isNoProvider = (e: unknown): boolean => /No configured AI provider/i.test(String((e as Error)?.message ?? e))

const norm = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

function uniqueBy<T>(items: T[], key: (t: T) => string): T[] {
  const seen = new Set<string>()
  return items.filter((i) => {
    const k = key(i)
    if (!k || seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/** Combine the per-window payloads: lists concatenated and de-duplicated by quote. Budget and timeline take the
 *  value said later (it corrects the earlier one); other single facts first-wins. */
export function mergePayloads(payloads: readonly OpportunityPayload[]): OpportunityPayload {
  const q = (t: { quote: string }): string => norm(t.quote)
  const dps = payloads.map((p) => p.decision_process).filter((d): d is NonNullable<typeof d> => !!d)
  const first = <K extends 'pain' | 'metrics'>(k: K) => dps.map((d) => d[k]).find((v) => v) ?? null
  const latest = <K extends 'timeline' | 'budget'>(k: K) =>
    dps
      .map((d) => d[k])
      .filter((v) => v)
      .at(-1) ?? null
  return {
    objections: uniqueBy(
      payloads.flatMap((p) => p.objections),
      q
    ),
    competitors: uniqueBy(
      payloads.flatMap((p) => p.competitors),
      (c) => norm(c.name)
    ),
    signals: uniqueBy(
      payloads.flatMap((p) => p.signals),
      q
    ),
    decision_process: dps.length
      ? {
          decision_makers: uniqueBy(
            dps.flatMap((d) => d.decision_makers),
            (d) => norm(d.role)
          ),
          criteria: uniqueBy(
            dps.flatMap((d) => d.criteria),
            q
          ),
          timeline: latest('timeline'),
          budget: latest('budget'),
          pain: first('pain'),
          metrics: first('metrics')
        }
      : null,
    next_steps: uniqueBy(
      payloads.flatMap((p) => p.next_steps),
      q
    ),
    do_differently: uniqueBy(
      payloads.flatMap((p) => p.do_differently),
      q
    ),
    delivery_health: uniqueBy(
      payloads.flatMap((p) => p.delivery_health),
      q
    )
  }
}

/** Parse one model reply. Throws when it is not a JSON object matching the payload schema. */
export function parseOpportunityReply(text: string): OpportunityPayload {
  return OpportunityPayloadSchema.parse(JSON.parse(extractJsonObject(text)))
}

type WindowOutcome = { ok: OpportunityPayload } | { skip: 'skipped_no_provider' | 'skipped_not_fit' } | { failed: true }

async function runWindow(port: OpportunityPort, system: string, window: string): Promise<WindowOutcome> {
  const user = `Meeting transcript:\n\n"""\n${window}\n"""`
  const id = `brain-opp-${Date.now()}`
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { text } = await port.complete(attempt === 0 ? system : system + REMINDER, user, id)
      return { ok: parseOpportunityReply(text) }
    } catch (e) {
      if (isNoProvider(e)) return { skip: 'skipped_no_provider' }
      if (isOverflow(e)) return { skip: 'skipped_not_fit' }
      if (attempt === 1) return { failed: true }
    }
  }
  return { failed: true }
}

/**
 * Run the pass for one extraction. Returns `x` unchanged for any route other than sales / delivery; otherwise `x`
 * with `opportunity` set (items, or only a run record saying why there are none).
 */
export async function runOpportunityPass(
  port: OpportunityPort,
  x: MeetingExtraction,
  md: string,
  windows: readonly string[]
): Promise<MeetingExtraction> {
  if (x.retention_skipped || port.enabled === false) return x
  const callType = resolveCallType(classifyMeetingDeterministic(md), x.call_type)
  const route = routeFor(callType)
  if (route !== 'sales' && route !== 'delivery') return x
  const passRoute: OpportunityPassRoute = route
  const tier: OpportunityTier = port.local ? 'lean' : 'full'
  const system = `${INJECTION_GUARD.trimStart()}\n\n${buildOpportunityPrompt(passRoute, tier, callType.subtype)}`
  const cap = port.local ? MAX_LOCAL_WINDOWS : MAX_CLOUD_WINDOWS
  const todo = windows.slice(0, cap)

  const payloads: OpportunityPayload[] = []
  let skip: 'skipped_no_provider' | 'skipped_not_fit' | undefined
  let failures = 0
  for (const w of todo) {
    const out = await runWindow(port, system, w)
    if ('ok' in out) payloads.push(out.ok)
    else if ('skip' in out) {
      skip = out.skip
      break
    } else failures++
  }

  const run = (status: OpportunityRun['status']): OpportunityRun => ({
    status,
    tier,
    windows_run: payloads.length,
    windows_total: windows.length,
    omitted: omittedGroups(passRoute, tier)
  })
  const block = (status: OpportunityRun['status'], p?: OpportunityPayload): OpportunityBlock =>
    OpportunityBlockSchema.parse({ run: run(status), ...(p ?? {}) })

  if (payloads.length === 0) {
    return { ...x, opportunity: block(skip ?? 'failed') }
  }
  const complete = !skip && failures === 0 && todo.length === windows.length
  const status = complete ? (tier === 'lean' ? 'lean' : 'complete') : 'partial'
  return { ...x, opportunity: block(status, mergePayloads(payloads)) }
}
