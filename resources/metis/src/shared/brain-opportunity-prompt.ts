/**
 * Prompt of the second extraction pass (S3b). Deliberately small and assembled per route and tier, so the main
 * extraction prompt stays untouched. `lean` is what the on-device model gets: fewer field groups, fewer items.
 */
import type { CallRoute } from './call-type'

export type OpportunityTier = 'full' | 'lean'
export type OpportunityPassRoute = Extract<CallRoute, 'sales' | 'delivery'>

type Group =
  | 'objections'
  | 'competitors'
  | 'signals'
  | 'decision_process'
  | 'next_steps'
  | 'do_differently'
  | 'delivery_health'

const GROUPS: Record<OpportunityPassRoute, Record<OpportunityTier, readonly Group[]>> = {
  sales: {
    full: ['objections', 'competitors', 'signals', 'decision_process', 'next_steps', 'do_differently'],
    lean: ['objections', 'signals', 'next_steps', 'do_differently']
  },
  delivery: {
    full: ['delivery_health', 'signals', 'next_steps', 'do_differently'],
    lean: ['delivery_health', 'next_steps', 'do_differently']
  }
}

/** Field groups the route/tier does not ask for (stored as `run.omitted`). */
export function omittedGroups(route: OpportunityPassRoute, tier: OpportunityTier): string[] {
  const asked = GROUPS[route][tier]
  return GROUPS[route].full.filter((g) => !asked.includes(g))
}

export function askedGroups(route: OpportunityPassRoute, tier: OpportunityTier): readonly Group[] {
  return GROUPS[route][tier]
}

const SPEC: Record<Group, string> = {
  objections:
    '"objections": [{"objection": "what the other side pushed back on", "category": "price|timing|technical|competitor|authority|trust|process|other", "quote": "verbatim line", "response": "how YOU handled it, or empty", "response_quote": "verbatim line of your answer or empty", "resolved": "resolved|partly|open|unclear"}]',
  competitors:
    '"competitors": [{"name": "company or product named", "context": "why it came up", "position": "incumbent|evaluating|preferred|dismissed|unknown", "quote": "verbatim line"}]',
  signals:
    '"signals": [{"kind": "buying|risk", "statement": "...", "strength": "high|medium|low", "quote": "verbatim line"}]',
  decision_process:
    '"decision_process": {"decision_makers": [{"role": "job role only, never a name", "stance": "economic_buyer|champion|influencer|blocker|user|unknown", "quote": "verbatim line"}], "criteria": [{"statement": "a stated decision criterion", "quote": "verbatim line"}], "timeline": {"statement": "...", "quote": "..."} or null, "budget": {"statement": "...", "quote": "..."} or null, "pain": {"statement": "...", "quote": "..."} or null, "metrics": {"statement": "a quantified outcome they want", "quote": "..."} or null}',
  next_steps:
    '"next_steps": [{"step": "...", "owner": "you|them|both|unclear", "date": "date or timing as spoken, or empty", "agreed": true only if both sides acknowledged it, "quote": "verbatim line"}]',
  do_differently:
    '"do_differently": [{"theme": "discovery|objection_handling|next_step|listening|pricing|closing|stakeholders|other", "moment": "short label", "what_happened": "what YOU said or did", "better_alternative": "what to say or do next time", "why": "why it is better", "quote": "YOUR OWN verbatim words from a You line", "context_quote": "verbatim line from the other side that set it up, or empty"}]',
  delivery_health:
    '"delivery_health": [{"kind": "escalation|satisfaction|scope_change|risk|praise", "direction": "positive|negative|neutral", "statement": "...", "quote": "verbatim line"}]'
}

const GUIDE: Partial<Record<Group, string>> = {
  do_differently:
    '- do_differently is ONLY about "You" (the user): a missed discovery question, a feature-dump answer to an objection, no ask for a next step, talking over the other side. Never judge, score or rank anyone else. Its quote must be your own words from a "You:" line. At most 3.',
  decision_process:
    '- decision_process: roles and facts stated aloud. Never infer a budget, date or buyer that nobody said.',
  objections:
    '- objections: only real pushback or concerns. Say whether the user answered and whether the concern was resolved.',
  next_steps: '- next_steps: "agreed" is true only when both sides acknowledged it. Keep the date exactly as spoken.'
}

export const OPPORTUNITY_RULES = `Hard rules:
- Ground everything in the transcript. Every item needs a verbatim "quote" copied from one transcript line; an item you cannot quote is omitted.
- Empty arrays and null are correct answers. NEVER invent names, dates, prices or quotes.
- Describe other people by role only. No personal-life, health or other sensitive detail.
- Keep every string short. Reply with the JSON object only.`

/** The system prompt (without the injection guard, which the caller prepends). */
export function buildOpportunityPrompt(route: OpportunityPassRoute, tier: OpportunityTier, subtype?: string): string {
  const groups = GROUPS[route][tier]
  const spec = groups.map((g) => `  ${SPEC[g]}`).join(',\n')
  const guide = groups.map((g) => GUIDE[g]).filter(Boolean)
  const kind =
    route === 'sales' ? `sales call${subtype ? ` (${subtype.replace(/_/g, ' ')})` : ''}` : 'customer delivery call'
  const max = tier === 'lean' ? 'At most 3 items per list.' : 'At most 6 items per list.'
  return `You analyse one ${kind} transcript. "You" in the transcript is the user. Return ONLY one JSON object (no fences, no commentary) with exactly these fields:

{
${spec}
}

${OPPORTUNITY_RULES}
${guide.join('\n')}
- ${max}`
}
