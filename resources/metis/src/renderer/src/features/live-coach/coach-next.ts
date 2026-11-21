export type CoachScenarioName = 'sales' | 'recruitment' | 'proposal'

export type CoachNext =
  | { scenario: CoachScenarioName; text: string }
  | { fallback: 'new-account'; text: string }
  | null

/** Next comes from a past meeting, a Spotlight Ref win, or the new-account sector note. */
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
  const proof = current
    ? `From this meeting: ${current}`
    : prior
      ? `From a past meeting: ${prior}`
      : spotlight && !/^none$/i.test(spotlight)
        ? `From Spotlight Ref: ${spotlight}`
        : ''
  if (scenario && proof) return { scenario, text: proof }
  if (scenario) return { fallback: 'new-account', text: `No past meeting for this ${scenario} account. Ask about their sector.` }
  if (proof) return { fallback: 'new-account', text: proof }
  const company = (input.company ?? '').trim()
  if (company) return { fallback: 'new-account', text: `No past meeting for ${company}. Ask about their sector.` }
  const mode = (input.mode ?? '').trim()
  if (mode) return { fallback: 'new-account', text: `No past meeting for this ${mode} yet. Ask what they need to know.` }
  return null
}
