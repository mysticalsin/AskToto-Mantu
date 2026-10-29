import { describe, expect, it } from 'vitest'
import type { ConnectorConfirmCard } from '@shared/connector-confirm'
import { createApprovalLedger } from '../features/connectors/approval-ledger'
import { createConnectorConfirmBroker } from '../features/connectors/connector-confirm-broker'
import { createActionGuardWriteGate } from '../features/connectors/connector-executor'
import { computerPlanDigest, createComputerPlanApprovalStore, type PlanStepDraft } from './plan-approvals'
import { confirmComputerPlan } from './plan-confirm'

const GRANT = { bundleId: 'com.example.mail', pid: 77 }
const OWNER = 4
const STEPS: PlanStepDraft[] = [
  { action: 'set-value', value: 'Hello', target: { role: 'AXTextField', labelEquals: 'Subject' } }
]

function setup() {
  let clock = 1_000
  const ledger = createApprovalLedger({ now: () => clock })
  const cards: ConnectorConfirmCard[] = []
  const broker = createConnectorConfirmBroker({
    send: (_id, state) => {
      if (state.proposalId !== null) cards.push(state)
    },
    catalogRevision: () => 1,
    now: () => clock,
    schedule: () => () => undefined,
    ledger
  })
  const approvals = createComputerPlanApprovalStore({ now: () => clock })
  const deps = { broker, catalogRevision: () => 1, approvals, gate: createActionGuardWriteGate(ledger) }
  const decide = (confirm: boolean) => {
    const card = cards.at(-1) as ConnectorConfirmCard
    clock += 400
    return broker.decide({ ...card, confirm, webContentsId: OWNER })
  }
  return { deps, approvals, cards, decide }
}

describe('computer plan confirmation (G97, S-01)', () => {
  it('the owner confirms the exact plan on the card; only then is a single-use approval minted', async () => {
    const t = setup()
    const pending = confirmComputerPlan(t.deps, {
      ownerWebContentsId: OWNER,
      grant: GRANT,
      appLabel: 'Mail',
      steps: STEPS,
      destructive: true
    })
    const card = t.cards[0] as ConnectorConfirmCard
    expect(card).toMatchObject({ effectClass: 'irreversible_write', connectorLabel: 'Computer control' })
    expect(card.details?.map((d) => d.label)).toEqual(['Destructive', 'Step 1'])
    expect(card.argsHash).toBe(computerPlanDigest(GRANT, STEPS))
    expect(t.decide(true)).toEqual({ ok: true })
    const result = await pending
    if (!result.ok) throw new Error('expected a confirmed plan')
    expect(t.approvals.consume(result.proposalId, computerPlanDigest(GRANT, STEPS))).toEqual({ destructive: true })
    expect(t.approvals.consume(result.proposalId, computerPlanDigest(GRANT, STEPS))).toBeNull()
  })

  it('a declined card mints nothing', async () => {
    const t = setup()
    const pending = confirmComputerPlan(t.deps, {
      ownerWebContentsId: OWNER,
      grant: GRANT,
      appLabel: 'Mail',
      steps: STEPS,
      destructive: false
    })
    const card = t.cards[0] as ConnectorConfirmCard
    t.decide(false)
    expect(await pending).toEqual({ ok: false, reason: 'not_confirmed' })
    expect(t.approvals.consume(card.proposalId, computerPlanDigest(GRANT, STEPS))).toBeNull()
  })

  it('an empty plan never reaches the card', async () => {
    const t = setup()
    expect(
      await confirmComputerPlan(t.deps, {
        ownerWebContentsId: OWNER,
        grant: GRANT,
        appLabel: 'Mail',
        steps: [],
        destructive: false
      })
    ).toEqual({ ok: false, reason: 'not_confirmed' })
    expect(t.cards).toHaveLength(0)
  })
})
