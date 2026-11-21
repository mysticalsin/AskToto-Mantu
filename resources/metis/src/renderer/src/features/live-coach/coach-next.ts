export type CoachScenarioName = 'sales' | 'recruitment' | 'proposal'
export type CoachSource = 'this-meeting' | 'past-meeting' | 'spotlight' | 'new-account'

export interface CoachCard {
  role: 'ask' | 'know'
  text: string
  source: CoachSource
}

export type CoachNext = {
  scenario?: CoachScenarioName
  fallback?: 'new-account'
  text: string
  cards: CoachCard[]
} | null

const SPOKEN: Record<string, { ask: string; know: string }> = {
  general: {
    ask: 'Ask what they need from this pilot.',
    know: 'No past meetings with this account yet.'
  },
  sales: {
    ask: 'Ask what they need from this conversation.',
    know: 'No past meetings with this account yet.'
  },
  recruiting: {
    ask: 'Ask what they want from the role.',
    know: 'No past meetings with this person yet.'
  },
  recruitment: {
    ask: 'Ask what they want from the role.',
    know: 'No past meetings with this person yet.'
  },
  interview: {
    ask: 'Ask what they want from the role.',
    know: 'No past meetings with this person yet.'
  },
  proposal: {
    ask: 'Ask which requirement is firm.',
    know: 'No past meetings on this bid yet.'
  },
  'cold-call': {
    ask: 'Ask what they need from a first conversation.',
    know: 'No past meetings with this account yet.'
  },
  negotiation: {
    ask: 'Ask what they need to decide.',
    know: 'No past meetings with this account yet.'
  },
  presentation: {
    ask: 'Ask what they need to see.',
    know: 'No past meetings with this account yet.'
  },
  support: {
    ask: 'Ask what they need help with.',
    know: 'No past meetings with this account yet.'
  }
}

function spokenFor(key: string): { ask: string; know: string } {
  return (
    SPOKEN[key] ?? {
      ask: 'Ask what they need from this pilot.',
      know: 'No past meetings with this account yet.'
    }
  )
}

function stack(source: CoachSource, ask: string, know: string): CoachCard[] {
  return [
    { role: 'ask', text: ask, source },
    { role: 'know', text: know, source },
    { role: 'ask', text: 'Ask who else should hear this.', source },
    { role: 'know', text: 'A short note is enough until a reference story exists.', source }
  ]
}

export function sourceChipLabel(source: CoachSource): string {
  if (source === 'this-meeting') return 'This meeting'
  if (source === 'past-meeting') return 'Past meeting'
  if (source === 'spotlight') return 'Spotlight Ref'
  return 'New account'
}

/** Questions and facts. Copy never includes a raw mode id. */
export function coachNextFrom(input: {
  mode?: string
  prior?: string
  current?: string
  spotlight?: string
  company?: string
}): CoachNext {
  const blob = `${input.mode ?? ''} ${input.company ?? ''}`.toLowerCase()
  const scenario: CoachScenarioName | null = /\b(proposal|bid|rfp)\b/.test(blob)
    ? 'proposal'
    : /\b(recruit|hiring|candidate|interview)\b/.test(blob)
      ? 'recruitment'
      : /\b(sales|prospect|discovery|negotiation|cold-call)\b/.test(blob)
        ? 'sales'
        : null
  const current = (input.current ?? '').trim()
  const prior = (input.prior ?? '').trim()
  const spotlight = (input.spotlight ?? '').trim()
  const source: CoachSource = current
    ? 'this-meeting'
    : prior
      ? 'past-meeting'
      : spotlight && !/^none$/i.test(spotlight)
        ? 'spotlight'
        : 'new-account'
  const proof = current
    ? `From this meeting: ${current}`
    : prior
      ? `From a past meeting: ${prior}`
      : spotlight && !/^none$/i.test(spotlight)
        ? `From Spotlight Ref: ${spotlight}`
        : ''
  const spoken = spokenFor(scenario ?? (input.mode ?? '').trim())
  const know = proof || spoken.know
  const cards = stack(source, spoken.ask, know)
  const text = `${know} ${spoken.ask}`
  if (scenario) return { scenario, text, cards }
  return { fallback: 'new-account', text, cards }
}
