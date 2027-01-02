// What the pre-call brief is built from for the account, person or deal that was picked. An account or
// person without an open deal still gets a brief from their own calls and promises.
import type { Commitment, DashboardData, Deal } from '../types/data'
import type { CallInsight } from './opportunity/types'
import { slug } from './slug.ts'
import { lastMet, type Target } from './today.ts'

export interface BriefInput {
  deal: Pick<Deal, 'bid_id' | 'display_name' | 'account' | 'commitments'>
  calls: CallInsight[]
  contacts: Array<{ name: string; role: string | null }>
  /** The account's other open deals, to switch between. */
  choices: Array<{ bid: string; name: string }>
}

export function briefInput(data: DashboardData, target: Target): BriefInput | null {
  const open = data.deals.filter((d) => d.outcome === 'open')
  const calls = data.calls ?? []
  const contactsOf = (account: string): BriefInput['contacts'] =>
    data.people.filter((p) => p.account && slug(p.account) === slug(account)).map((p) => ({ name: p.name, role: p.role }))
  const ofAccount = (account: string): Deal[] =>
    open.filter((d) => slug(d.account) === slug(account)).sort((a, b) => lastMet(b).localeCompare(lastMet(a)))
  const forDeal = (deal: Deal): BriefInput => ({
    deal,
    calls: calls.filter((c) => c.dealBid === deal.bid_id),
    contacts: contactsOf(deal.account),
    choices: ofAccount(deal.account).map((d) => ({ bid: d.bid_id, name: d.display_name }))
  })

  if (target.kind === 'deal') {
    const deal = data.deals.find((d) => d.bid_id === target.id)
    return deal ? forDeal(deal) : null
  }
  const person = target.kind === 'person' ? data.people.find((p) => p.slug === target.id) : undefined
  const account = target.kind === 'account' ? data.accounts.find((a) => a.slug === target.id)?.name : person?.account
  if (target.kind === 'account' ? !account : !person) return null
  const deal = account ? ofAccount(account)[0] : undefined
  if (deal) return forDeal(deal)
  const commitments: Commitment[] = person
    ? person.commitments
    : data.people.filter((p) => p.account && slug(p.account) === slug(account!)).flatMap((p) => p.commitments)
  return {
    deal: { bid_id: '', display_name: target.label, account: account ?? '', commitments },
    calls: account ? calls.filter((c) => c.account && slug(c.account) === slug(account)) : [],
    contacts: account ? contactsOf(account) : [],
    choices: []
  }
}
