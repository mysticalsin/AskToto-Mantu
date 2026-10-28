import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MeetingExtractionSchema } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { withoutCoaching } from '@shared/brain-coaching-gate'
import { BrainFilterEventSchemaForTests } from './__fixtures__/filter-event-schema'
import { brainPolicyOverride, DEFAULT_BRAIN_POLICY_BODY, SAFEST_BRAIN_POLICY_BODY } from '@shared/brain-policy'

const audit = vi.hoisted(() => vi.fn())
vi.mock('../logger', () => ({
  auditLog: audit,
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
// No erased people here; forget-suppress.test.ts covers the suppression list (and its disk read) itself.
vi.mock('./forget-suppress', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./forget-suppress')>()),
  suppressForgotten: (_s: unknown, extraction: unknown) => ({ extraction, changed: 0 })
}))

import { setBrainFilterSink } from './brain-filter-sink'
import { runGatedOpportunityPass } from './opportunity-gate'
import {
  policySkipMarker,
  readBrainRetentionPolicy,
  recordRetentionSkip,
  retainExtraction,
  retentionGate,
  setAdminBrainPolicyProvider,
  setAdminBrainRetentionPolicy
} from './retention-stage'

const s = {} as Settings
const fm = (fields: Record<string, string>, body = '') =>
  `---\n${Object.entries(fields)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')}\n---\n\n${body}`
const BODY =
  'Claire: Our renewal is planned for Q3.\nClaire: My daughter has cancer, so I am out.\nYou: I will send the deck.'
const BODY2 = [
  '**[10:00:00] Them (Claire):** Our renewal is planned for Q3.',
  '**[10:00:20] You:** I will send the deck.'
].join('\n\n')
const q = (quote: string) => ({ quote, confidence: 'EXTRACTED' as const })

const withOpportunity = () =>
  MeetingExtractionSchema.parse({
    account: { name: 'Acme', sector: 'other', sector_confidence: 'INFERRED', confidence: 'EXTRACTED' },
    commitments: [{ text: 'Send the deck', by: 'you', due_hint: '', ...q('I will send the deck') }],
    opportunity: {
      run: { status: 'complete', tier: 'full', windows_run: 1, windows_total: 1, omitted: [] },
      objections: [
        { objection: 'Timing', category: 'timing', quote: 'Our renewal is planned for Q3', resolved: 'open' }
      ],
      do_differently: [
        {
          theme: 'objection_handling',
          moment: 'Deck promise',
          what_happened: 'Promised a deck',
          better_alternative: 'Agree a date',
          why: 'Dates close deals',
          quote: 'I will send the deck'
        }
      ]
    }
  })

beforeEach(() => {
  audit.mockClear()
  setAdminBrainRetentionPolicy(undefined)
  setAdminBrainPolicyProvider(null)
  setBrainFilterSink(null)
})
afterEach(() => {
  setAdminBrainPolicyProvider(null)
  setBrainFilterSink(null)
})

const useAdmin = (over: Record<string, unknown> | undefined) => setAdminBrainPolicyProvider(() => over)

describe('brain enabled', () => {
  it('a paused brain skips every meeting before extraction, with a reason the sweep can re-evaluate', () => {
    useAdmin(brainPolicyOverride({ ...DEFAULT_BRAIN_POLICY_BODY, enabled: false }))
    expect(retentionGate(s, fm({ mode: '"sales"' }, BODY))?.retention_skipped).toBe('brain_disabled')
    expect(retentionGate(s, fm({ mode: '"sales"', confidential: 'true' }, BODY))?.retention_skipped).toBe(
      'brain_disabled'
    )
  })

  it('the fail-closed policy pauses ingest but never asks for a retraction', () => {
    useAdmin(brainPolicyOverride(SAFEST_BRAIN_POLICY_BODY))
    expect(retentionGate(s, fm({ mode: '"sales"' }, BODY))?.retention_skipped).toBe('brain_disabled')
    expect(readBrainRetentionPolicy(s)).toMatchObject({
      employment: 'exclude',
      opportunityPass: false,
      coaching: false
    })
  })

  it('a provider that throws is treated as the safe stance, not as unrestricted', () => {
    setAdminBrainPolicyProvider(() => {
      throw new Error('boom')
    })
    expect(readBrainRetentionPolicy(s)).toMatchObject({ enabled: false, coaching: false, opportunityPass: false })
  })

  it('with no provider and no override the plan defaults apply', () => {
    expect(readBrainRetentionPolicy(s)).toMatchObject({
      enabled: true,
      opportunityPass: true,
      coaching: true,
      brainRetentionMonths: 24
    })
    expect(retentionGate(s, fm({ mode: '"sales"' }, BODY))).toBeNull()
  })
})

describe('coaching switch', () => {
  const md = fm({ mode: '"sales"', date: '2026-10-01' }, BODY2)

  it('on: do-differently moments and call metrics are stored', () => {
    const out = retainExtraction(s, withOpportunity(), BODY2, md)
    expect(out.opportunity?.do_differently.length).toBe(1)
    expect(out.call_metrics).toBeDefined()
  })

  it('off: neither is stored, the rest of the opportunity block is', () => {
    useAdmin(brainPolicyOverride({ ...DEFAULT_BRAIN_POLICY_BODY, coaching: false }))
    const out = retainExtraction(s, withOpportunity(), BODY2, md)
    expect(out.opportunity?.do_differently).toEqual([])
    expect(out.opportunity?.objections.length).toBe(1)
    expect(out.call_metrics).toBeUndefined()
  })

  it('a reader never sees coaching content from an earlier index once it is off', () => {
    const stored = retainExtraction(s, withOpportunity(), BODY2, md)
    const read = withoutCoaching(stored)
    expect(read.call_metrics).toBeUndefined()
    expect(read.opportunity?.do_differently).toEqual([])
    expect(read.opportunity?.objections.length).toBe(1)
    expect(stored.opportunity?.do_differently.length).toBe(1) // pure: the stored value is untouched
  })
})

describe('opportunity pass switch', () => {
  const port = (complete = vi.fn()) => ({ local: false, complete })

  it('off: the pass does not run, no model call is made and no opportunity block is written', async () => {
    useAdmin(brainPolicyOverride({ ...DEFAULT_BRAIN_POLICY_BODY, opportunityPass: false }))
    const complete = vi.fn()
    const x = MeetingExtractionSchema.parse({ account: { name: 'Acme', sector: 'other' } })
    const out = await runGatedOpportunityPass(s, port(complete), x, fm({ mode: '"sales"' }, BODY), [BODY])
    expect(complete).not.toHaveBeenCalled()
    expect(out.opportunity).toBeUndefined()
  })

  it('a local setting can switch it off too', async () => {
    const local = { brainRetention: { opportunityPass: false } } as unknown as Settings
    const complete = vi.fn()
    const out = await runGatedOpportunityPass(
      local,
      port(complete),
      MeetingExtractionSchema.parse({}),
      fm({ mode: '"sales"' }, BODY),
      [BODY]
    )
    expect(complete).not.toHaveBeenCalled()
    expect(out.opportunity).toBeUndefined()
  })

  it('on: the pass runs for a sales call', async () => {
    const complete = vi.fn(async () => ({ text: '{}', provider: 'test' }))
    const out = await runGatedOpportunityPass(
      s,
      port(complete),
      MeetingExtractionSchema.parse({}),
      fm({ mode: '"sales"' }, BODY),
      [BODY]
    )
    expect(complete).toHaveBeenCalled()
    expect(out.opportunity).toBeDefined()
  })
})

describe('content-free filter reporting (D8)', () => {
  it('emits only counts for a filtered meeting, and only a reason for a skipped one', async () => {
    const events: unknown[] = []
    setBrainFilterSink((e) => void events.push(e))
    retainExtraction(
      s,
      MeetingExtractionSchema.parse({
        people: [{ name: 'Claire', role: 'CIO', org: 'Acme', confidence: 'EXTRACTED' }],
        account: { name: 'Acme', sector: 'other', sector_confidence: 'INFERRED', confidence: 'EXTRACTED' },
        signals: [
          { kind: 'positive', statement: 'Renewal in Q3', ...q('Our renewal is planned for Q3') },
          { kind: 'neutral', statement: 'Out for family illness', ...q('My daughter has cancer, so I am out') }
        ]
      }),
      BODY,
      fm({ mode: '"sales"', date: '2026-10-01' }, BODY)
    )
    await recordRetentionSkip(policySkipMarker('confidential'), 'a.md', 'v1', [undefined, undefined], async () => {})
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({ kind: 'filtered' })
    expect((events[0] as { counts: Record<string, number> }).counts.special).toBeGreaterThan(0)
    expect(events[1]).toEqual({ kind: 'skipped', reason: 'confidential' })
    const text = JSON.stringify(events)
    expect(text).not.toMatch(/Claire|cancer|daughter|Acme|renewal|a\.md/i)
    expect(BrainFilterEventSchemaForTests.safeParse(events[0]).success).toBe(true)
  })

  it('a sink that throws or rejects never affects the brain', async () => {
    setBrainFilterSink(() => {
      throw new Error('down')
    })
    expect(() =>
      retainExtraction(s, MeetingExtractionSchema.parse({}), BODY, fm({ mode: '"sales"' }, BODY))
    ).not.toThrow()
    setBrainFilterSink(async () => Promise.reject(new Error('down')))
    await expect(
      recordRetentionSkip(policySkipMarker('personal'), 'a.md', 'v1', [undefined, undefined], async () => {})
    ).resolves.toBeUndefined()
  })
})
