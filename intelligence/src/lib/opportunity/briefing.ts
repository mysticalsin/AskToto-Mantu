import type { Commitment, Deal } from '../../types/data'
import { evidenceOf } from './adapt'
import { decisionPicture, type StakeholderRole } from './picture'
import { chronological, isAnalysed, type CallInsight, type Evidence } from './types'

export interface OpenObjection {
  category: string
  objection: string
  status: 'open' | 'partly'
  evidence: Evidence
}

export interface SuggestedQuestion {
  question: string
  /** Why this question: the gap or open item behind it. */
  because: string
  evidence: Evidence | null
}

export type { StakeholderRole }

export interface PreCallBrief {
  bid: string
  dealName: string
  account: string
  lastCall: { file: string; date: string; title: string } | null
  analysedCalls: number
  totalCalls: number
  openObjections: OpenObjection[]
  yourCommitments: Commitment[]
  theirCommitments: Commitment[]
  roles: StakeholderRole[]
  /** Contacts already mapped to the account (name and role only, no judgement of any person). */
  contacts: Array<{ name: string; role: string | null }>
  competitors: Array<{ name: string; position: string; evidence: Evidence }>
  /** Whether the focused pass looked for the decision process (it is omitted when only the local model ran). */
  pictureAttempted: boolean
  questions: SuggestedQuestion[]
}

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const MAX_QUESTIONS = 8

/** A pre-call brief for one deal, built from its analysed calls, its ledger and its mapped contacts. */
export function buildBrief(
  deal: Pick<Deal, 'bid_id' | 'display_name' | 'account' | 'commitments'>,
  dealCalls: readonly CallInsight[],
  contacts: ReadonlyArray<{ name: string; role: string | null }>
): PreCallBrief {
  const calls = chronological(dealCalls.filter((c) => c.category === 'sales'))
  const analysed = calls.filter(isAnalysed)
  const last = calls[calls.length - 1]
  const latestAnalysed = analysed[analysed.length - 1]

  // One thread per objection category: the latest call that mentions it decides whether it is still open.
  const byCategory = new Map<string, { call: CallInsight; o: CallInsight['objections'][number] }>()
  for (const call of analysed) for (const o of call.objections) byCategory.set(o.category, { call, o })
  const openObjections: OpenObjection[] = [...byCategory.values()]
    .filter(({ o }) => o.resolved === 'open' || o.resolved === 'partly')
    .map(({ call, o }) => ({
      category: o.category,
      objection: o.objection,
      status: o.resolved as 'open' | 'partly',
      evidence: evidenceOf(call, o.quote)
    }))

  const picture = decisionPicture(calls)

  const rivals = new Map<string, { name: string; position: string; evidence: Evidence }>()
  for (const call of analysed) {
    for (const k of call.competitors) {
      if (k.position !== 'dismissed') rivals.set(norm(k.name), { name: k.name, position: k.position, evidence: evidenceOf(call, k.quote) })
    }
  }

  const open = (deal.commitments ?? []).filter((c) => c.status === 'open')
  const mine = (c: Commitment): boolean => /^(you|me)$/i.test(c.by.trim())
  const pictureAttempted = picture.attempted

  const questions: SuggestedQuestion[] = []
  for (const x of openObjections) {
    questions.push({
      question: `Last time ${x.category} came up: "${x.objection}". Has anything changed since?`,
      because: x.status === 'open' ? 'This objection was still open at the end of the last call that raised it.' : 'This objection was only partly resolved.',
      evidence: x.evidence
    })
  }
  if (pictureAttempted) {
    const gap = (because: string, question: string): void => void questions.push({ question, because, evidence: null })
    if (!picture.roles.some((r) => r.stance === 'economic_buyer')) gap('No call names who holds the budget decision.', 'Who signs off on this, and how do they usually decide?')
    if (!picture.timeline) gap('No decision date has been stated.', 'By when do you need this decided, and what happens if it slips?')
    if (!picture.budget) gap('No budget signal has been stated.', 'How would this be funded: is a budget in place or still to be agreed?')
    if (picture.criteria.length === 0) gap('No decision criteria have been stated.', 'What will you use to compare the options?')
    if (!picture.pain && !picture.metrics) gap('Neither the pain nor a target outcome has been stated.', 'What does this problem cost you today, and what would success look like?')
  }
  for (const r of rivals.values()) {
    questions.push({ question: `You mentioned ${r.name}. What do you like about it, and where does it fall short?`, because: `${r.name} came up as ${r.position === 'unknown' ? 'a competitor' : `the ${r.position} option`}.`, evidence: r.evidence })
  }
  if (latestAnalysed && !latestAnalysed.nextSteps.some((s) => s.agreed && s.date.trim() !== '')) {
    questions.push({ question: 'Can we put the next meeting in the calendar now?', because: 'The last analysed call ended without a dated next step.', evidence: null })
  }
  for (const c of open.filter((c) => !mine(c)).slice(0, 2)) {
    questions.push({ question: `Last time ${c.by} was to: ${c.text}. Where does that stand?`, because: 'An open commitment from the other side.', evidence: { meeting: c.meeting, date: c.date, title: '', quote: c.quote || c.text } })
  }

  return {
    bid: deal.bid_id,
    dealName: deal.display_name,
    account: deal.account,
    lastCall: last ? { file: last.file, date: last.date, title: last.title } : null,
    analysedCalls: analysed.length,
    totalCalls: calls.length,
    openObjections,
    yourCommitments: open.filter(mine),
    theirCommitments: open.filter((c) => !mine(c)),
    roles: picture.roles,
    contacts: [...contacts],
    competitors: [...rivals.values()],
    pictureAttempted,
    questions: questions.slice(0, MAX_QUESTIONS)
  }
}
