// Synthetic builders shared by the opportunity tests. Never real data.
import type { Commitment, Deal } from '../../types/data'
import type { BrainCallMetrics, CallInsight } from './types'

export const metrics = (over: Partial<BrainCallMetrics> = {}): BrainCallMetrics => ({
  talk_ratio_you: 0.5,
  words_you: 300,
  words_others: 300,
  unattributed_share: 0,
  questions_you: 6,
  open_questions_you: 3,
  longest_monologue_you_words: 80,
  longest_monologue_you_seconds: 40,
  interruptions_by_you: 0,
  interruptions_of_you: 0,
  next_step_agreed: true,
  next_step_dated: true,
  next_step_source: 'pass',
  ...over
})

export const call = (file: string, date: string, over: Partial<CallInsight> = {}): CallInsight => ({
  file,
  date,
  title: file.replace('.md', ''),
  account: 'Acme',
  dealBid: 'acme-core',
  category: 'sales',
  status: 'complete',
  tier: 'full',
  omitted: [],
  objections: [],
  competitors: [],
  signals: [],
  decision: null,
  nextSteps: [],
  moments: [],
  delivery: [],
  metrics: metrics(),
  ...over
})

export const objection = (category: string, resolved: 'resolved' | 'partly' | 'open' | 'unclear', quote = `quote about ${category}`) => ({
  objection: `${category} concern`,
  category,
  quote,
  response: resolved === 'resolved' ? `answered ${category}` : '',
  response_quote: resolved === 'resolved' ? `reply on ${category}` : '',
  resolved
})

export const moment = (theme: string, quote: string) => ({
  theme,
  moment: `${theme} moment`,
  what_happened: 'what happened',
  better_alternative: `better ${theme}`,
  why: 'because',
  quote,
  context_quote: ''
})

export const dealStub = (over: Partial<Deal> = {}): Pick<Deal, 'bid_id' | 'display_name' | 'account' | 'outcome' | 'win_likelihood_band' | 'commitments' | 'meetings'> => ({
  bid_id: 'acme-core',
  display_name: 'Acme Core',
  account: 'Acme',
  outcome: 'open',
  win_likelihood_band: null,
  commitments: [],
  meetings: [],
  ...over
})

export const commitment = (over: Partial<Commitment> = {}): Commitment => ({
  text: 'Send the deck',
  by: 'you',
  status: 'open',
  due_hint: '',
  quote: 'I will send the deck',
  date: '2026-02-01',
  meeting: 'a.md',
  ...over
})
