import { describe, expect, it } from 'vitest'
import { BRAIN_EXTRACTION_PROMPT, MeetingExtractionSchema, type MeetingExtraction } from './brain'
import { OpportunityBlockSchema, OpportunityPayloadSchema, type OpportunityBlock } from './brain-opportunity'
import { buildOpportunityPrompt, omittedGroups } from './brain-opportunity-prompt'
import { applyRetentionFilter } from './brain-retention-filter'
import { DEFAULT_BRAIN_RETENTION_POLICY } from './brain-retention-policy'

const policy = DEFAULT_BRAIN_RETENTION_POLICY
const line = (clock: string, label: string, text: string) => `**[${clock}] ${label}:** ${text}`

const TRANSCRIPT = [
  line('10:00:00', 'You', 'What is your current process for approving a tool like this?'),
  line(
    '10:00:20',
    'Them (Dana)',
    'The price is too high compared with Rivalsoft, and the CFO signs everything above fifty thousand.'
  ),
  line('10:00:40', 'You', 'Our platform has forty features, dashboards, workflows, connectors and an audit trail.'),
  line('10:01:10', 'Them (Dana)', 'My mother is in hospital with cancer so I am out next week.'),
  line('10:01:30', 'You', 'Great, I will send the proposal on Friday.'),
  line('10:01:40', 'Them (Dana)', 'Friday works, please book a follow-up for the 14th.')
].join('\n\n')

const base = (): OpportunityBlock =>
  OpportunityBlockSchema.parse({
    run: { status: 'complete', tier: 'full', windows_run: 1, windows_total: 1 },
    objections: [
      {
        objection: 'Price too high versus a rival',
        category: 'price',
        quote: 'The price is too high compared with Rivalsoft',
        response: 'Listed features instead of value',
        response_quote: 'Our platform has forty features, dashboards, workflows',
        resolved: 'resolved'
      },
      { objection: 'Invented concern', quote: 'We never said this sentence', resolved: 'open' }
    ],
    competitors: [{ name: 'Rivalsoft', context: 'price comparison', quote: 'compared with Rivalsoft' }],
    signals: [
      { kind: 'buying', statement: 'Wants a follow-up', quote: 'please book a follow-up for the 14th' },
      { kind: 'risk', statement: 'No quote at all', quote: '' }
    ],
    decision_process: {
      decision_makers: [
        { role: 'CFO', stance: 'economic_buyer', quote: 'the CFO signs everything above fifty thousand' }
      ],
      criteria: [{ statement: 'Price', quote: 'The price is too high' }],
      budget: {
        statement: 'Approval above 50k goes to the CFO',
        quote: 'the CFO signs everything above fifty thousand'
      },
      timeline: { statement: 'Made up timeline', quote: 'we will decide in March' }
    },
    next_steps: [
      { step: 'Send proposal', owner: 'you', date: 'Friday', agreed: true, quote: 'I will send the proposal on Friday' }
    ],
    do_differently: [
      {
        theme: 'objection_handling',
        moment: 'Feature dump on a price objection',
        what_happened: 'Listed features',
        better_alternative: 'Ask what the price is compared against, then anchor on value',
        why: 'Price objections are about value, not feature count',
        quote: 'Our platform has forty features, dashboards, workflows, connectors and an audit trail',
        context_quote: 'The price is too high compared with Rivalsoft'
      },
      {
        // the quote is the CUSTOMER's line: coaching must be about the user's own words
        theme: 'listening',
        moment: 'Customer line mistaken for user',
        what_happened: 'n/a',
        better_alternative: 'n/a',
        why: 'n/a',
        quote: 'The price is too high compared with Rivalsoft'
      }
    ]
  })

const extraction = (opportunity: OpportunityBlock | undefined): MeetingExtraction =>
  MeetingExtractionSchema.parse({ opportunity })

describe('opportunity schema', () => {
  it('tolerates unknown enums and missing groups instead of failing the pass', () => {
    const p = OpportunityPayloadSchema.parse({
      objections: [{ objection: 'x', category: 'weird', resolved: 'maybe', quote: 'q' }],
      competitors: [{ name: 'A', context: '', position: 'nope' }]
    })
    expect(p.objections[0]).toMatchObject({ category: 'other', resolved: 'unclear' })
    expect(p.competitors[0].position).toBe('unknown')
    expect(p.do_differently).toEqual([])
    expect(p.decision_process).toBeNull()
  })

  it('caps list sizes', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ objection: `o${i}`, quote: `q${i}` }))
    expect(OpportunityPayloadSchema.parse({ objections: many }).objections).toHaveLength(8)
  })

  it('rides on the meeting extraction; a malformed stored block is dropped, never fatal', () => {
    expect(extraction(base()).opportunity?.run.status).toBe('complete')
    const bad = MeetingExtractionSchema.parse({ opportunity: { run: { status: 'bogus' } } })
    expect(bad.opportunity).toBeUndefined()
  })

  it('has no field that could hold a score or ranking of a person (D5)', () => {
    const keys = new Set<string>()
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) return v.forEach(walk)
      if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
          keys.add(k)
          walk(x)
        }
      }
    }
    walk(base())
    expect([...keys].filter((k) => /score|rank|rating|grade|performance/i.test(k))).toEqual([])
    // the only `name` is the competitor company; stakeholders carry a role, never a name
    expect(base().competitors.map((c) => c.name)).toEqual(['Rivalsoft'])
    expect(base().decision_process?.decision_makers.every((d) => !('name' in d))).toBe(true)
  })
})

describe('opportunity prompt', () => {
  it('leaves the main extraction prompt untouched and stays small', () => {
    expect(BRAIN_EXTRACTION_PROMPT).not.toMatch(/do_differently|decision_process/)
    // The 4096-token local slot has about 170 characters of headroom: the main prompt must not grow.
    expect(BRAIN_EXTRACTION_PROMPT.length).toBeLessThanOrEqual(4925)
    expect(buildOpportunityPrompt('sales', 'full').length).toBeLessThan(5200)
    expect(buildOpportunityPrompt('sales', 'lean').length).toBeLessThan(3500)
  })

  it('lean asks for fewer groups than full, and delivery asks for delivery health', () => {
    const full = buildOpportunityPrompt('sales', 'full')
    const lean = buildOpportunityPrompt('sales', 'lean', 'negotiation')
    expect(full).toContain('"competitors"')
    expect(full).toContain('"decision_process"')
    expect(lean).not.toContain('"competitors"')
    expect(lean).not.toContain('"decision_process"')
    expect(lean).toContain('negotiation')
    expect(omittedGroups('sales', 'lean')).toEqual(['competitors', 'decision_process'])
    expect(omittedGroups('delivery', 'full')).toEqual([])
    expect(buildOpportunityPrompt('delivery', 'full')).toContain('"delivery_health"')
    expect(buildOpportunityPrompt('delivery', 'full')).not.toContain('"competitors"')
  })

  it('restricts coaching to the user and bans judging anyone else', () => {
    const p = buildOpportunityPrompt('sales', 'full')
    expect(p).toMatch(/ONLY about "You"/)
    expect(p).toMatch(/Never judge, score or rank anyone else/)
    expect(p).toMatch(/never a name/)
  })
})

describe('retention filter on the opportunity block', () => {
  const out = () => applyRetentionFilter(extraction(base()), TRANSCRIPT, 'sales', policy)

  it('drops items whose quote is not in the transcript or missing, and counts them', () => {
    const { extraction: x, report } = out()
    expect(x.opportunity?.objections.map((o) => o.objection)).toEqual(['Price too high versus a rival'])
    expect(x.opportunity?.signals.map((s) => s.statement)).toEqual(['Wants a follow-up'])
    expect(x.opportunity?.decision_process?.timeline).toBeNull()
    expect(x.opportunity?.decision_process?.budget?.statement).toMatch(/CFO/)
    expect(report.evidenceUnverifiable).toBeGreaterThanOrEqual(2)
    expect(report.evidenceMissing).toBeGreaterThanOrEqual(1)
  })

  it('keeps coaching only when it quotes the user, and never from the other side (D5)', () => {
    const { extraction: x, report } = out()
    expect(x.opportunity?.do_differently).toHaveLength(1)
    expect(x.opportunity?.do_differently[0].theme).toBe('objection_handling')
    expect(x.opportunity?.do_differently[0].context_quote).toMatch(/too high/)
    expect(report.outOfScope).toBe(1)
  })

  it('drops all coaching when no line is attributed to the user', () => {
    const noUser = TRANSCRIPT.replace(/\*\*\[(\d+:\d+:\d+)\] You:\*\*/g, '**[$1] Speaker:**')
    const { extraction: x } = applyRetentionFilter(extraction(base()), noUser, 'sales', policy)
    expect(x.opportunity?.do_differently).toEqual([])
  })

  it('downgrades "resolved" when the answer quote is not in the transcript', () => {
    const b = base()
    b.objections[0].response_quote = 'a line nobody spoke at all today'
    const { extraction: x } = applyRetentionFilter(extraction(b), TRANSCRIPT, 'sales', policy)
    expect(x.opportunity?.objections[0]).toMatchObject({ resolved: 'unclear', response_quote: '' })
  })

  it('drops sensitive personal-life content like any other item', () => {
    const b = base()
    b.signals.push({
      kind: 'risk',
      statement: 'Contact is away because her mother has cancer',
      strength: 'medium',
      quote: 'My mother is in hospital with cancer so I am out next week',
      confidence: 'INFERRED'
    })
    const { extraction: x, report } = applyRetentionFilter(extraction(b), TRANSCRIPT, 'sales', policy)
    expect(JSON.stringify(x.opportunity)).not.toMatch(/cancer|hospital/)
    expect(Object.values(report.categories).reduce((a, n) => a + (n ?? 0), 0)).toBeGreaterThan(0)
  })

  it('strips contact details from stored strings', () => {
    const b = base()
    b.next_steps[0].step = 'Email jane.doe@example.com the proposal'
    const { extraction: x } = applyRetentionFilter(extraction(b), TRANSCRIPT, 'sales', policy)
    expect(x.opportunity?.next_steps[0].step).not.toContain('jane.doe@example.com')
  })

  it('removes the block on recruiting and internal routes, and keeps it on delivery', () => {
    for (const route of ['recruiting', 'internal'] as const) {
      const { extraction: x } = applyRetentionFilter(extraction(base()), TRANSCRIPT, route, policy)
      expect(x.opportunity).toBeUndefined()
    }
    expect(
      applyRetentionFilter(extraction(base()), TRANSCRIPT, 'delivery', policy).extraction.opportunity
    ).toBeDefined()
  })

  it('is idempotent', () => {
    const once = out().extraction
    const twice = applyRetentionFilter(once, TRANSCRIPT, 'sales', policy).extraction
    expect(twice.opportunity).toEqual(once.opportunity)
  })
})
