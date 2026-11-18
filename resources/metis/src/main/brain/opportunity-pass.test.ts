import { describe, expect, it, vi } from 'vitest'
import { MeetingExtractionSchema, type MeetingExtraction } from '@shared/brain'
import { mergePayloads, parseOpportunityReply, runOpportunityPass, type OpportunityPort } from './opportunity-pass'

const md = (mode: string) => `---\nmode: "${mode}"\ndate: 2026-02-01\n---\n\n**[10:00:00] You:** hello`
const x = (callType?: Record<string, unknown>): MeetingExtraction =>
  MeetingExtractionSchema.parse(callType ? { call_type: callType } : {})

const reply = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    objections: [{ objection: 'Too expensive', category: 'price', quote: 'too expensive', resolved: 'open' }],
    next_steps: [{ step: 'Send quote', owner: 'you', date: 'Friday', agreed: true, quote: 'send the quote Friday' }],
    ...over
  })

const port = (replies: Array<string | Error>, local = false): OpportunityPort & { calls: string[] } => {
  const calls: string[] = []
  let i = 0
  return {
    local,
    calls,
    complete: vi.fn(async (system: string) => {
      calls.push(system)
      const r = replies[Math.min(i++, replies.length - 1)]
      if (r instanceof Error) throw r
      return { text: r, provider: local ? 'local' : 'anthropic' }
    })
  }
}

describe('runOpportunityPass', () => {
  it('runs for a sales call and stores the parsed block with a complete run record', async () => {
    const p = port([reply()])
    const out = await runOpportunityPass(p, x(), md('sales'), ['window one'])
    expect(p.complete).toHaveBeenCalledTimes(1)
    expect(out.opportunity?.run).toMatchObject({
      status: 'complete',
      tier: 'full',
      windows_run: 1,
      windows_total: 1,
      omitted: []
    })
    expect(out.opportunity?.objections[0].objection).toBe('Too expensive')
    expect(p.calls[0]).toContain('"competitors"')
  })

  it('runs for delivery calls with the delivery prompt', async () => {
    const p = port([reply({ delivery_health: [{ kind: 'escalation', statement: 's', quote: 'q' }] })])
    const out = await runOpportunityPass(p, x(), md('support'), ['w'])
    expect(out.opportunity?.delivery_health).toHaveLength(1)
    expect(p.calls[0]).toContain('"delivery_health"')
  })

  it.each([
    ['recruiting', md('interview')],
    ['personal', md('general')]
  ])('does not call the model for a %s call', async (_n, doc) => {
    const p = port([reply()])
    const out = await runOpportunityPass(
      p,
      x(_n === 'personal' ? { category: 'personal', source: 'model', confidence: 0.9 } : undefined),
      doc,
      ['w']
    )
    expect(p.complete).not.toHaveBeenCalled()
    expect(out.opportunity).toBeUndefined()
  })

  it('does not call the model for internal calls or an already skipped extraction', async () => {
    const p = port([reply()])
    const internal = await runOpportunityPass(
      p,
      x({ category: 'internal', source: 'user', confidence: 1 }),
      md('general'),
      ['w']
    )
    expect(internal.opportunity).toBeUndefined()
    const skipped = MeetingExtractionSchema.parse({ retention_skipped: 'confidential' })
    expect(await runOpportunityPass(p, skipped, md('sales'), ['w'])).toBe(skipped)
    expect(p.complete).not.toHaveBeenCalled()
  })

  it('local model: lean prompt, fewer groups, status lean with the omitted groups named', async () => {
    const p = port([reply()], true)
    const out = await runOpportunityPass(p, x(), md('sales'), ['w'])
    expect(p.calls[0]).not.toContain('"competitors"')
    expect(p.calls[0]).not.toContain('"decision_process"')
    expect(out.opportunity?.run).toMatchObject({
      status: 'lean',
      tier: 'lean',
      omitted: ['competitors', 'decision_process']
    })
  })

  it('local model: caps the windows and says the result is partial', async () => {
    const p = port([reply()], true)
    const out = await runOpportunityPass(
      p,
      x(),
      md('sales'),
      Array.from({ length: 9 }, (_, i) => `w${i}`)
    )
    expect(p.complete).toHaveBeenCalledTimes(6)
    expect(out.opportunity?.run).toMatchObject({ status: 'partial', windows_run: 6, windows_total: 9 })
  })

  it('retries once on malformed JSON, then succeeds', async () => {
    const p = port(['not json at all', reply()])
    const out = await runOpportunityPass(p, x(), md('sales'), ['w'])
    expect(p.complete).toHaveBeenCalledTimes(2)
    expect(p.calls[1]).toContain('REMINDER')
    expect(out.opportunity?.run.status).toBe('complete')
  })

  it('records failed after two malformed replies and never throws', async () => {
    const p = port(['nope', 'still nope'])
    const out = await runOpportunityPass(p, x(), md('sales'), ['w'])
    expect(out.opportunity?.run.status).toBe('failed')
    expect(out.opportunity?.objections).toEqual([])
  })

  it.each([
    ['not set up for the seat', 'Company AI is not set up for this seat. Ask your administrator.'],
    ['offline', 'Company AI is offline. Your transcript and notes are saved; try again when you are back online.']
  ])('records skipped_no_provider when the company AI is unavailable (%s)', async (_name, message) => {
    const p = port([new Error(message)])
    const out = await runOpportunityPass(p, x(), md('sales'), ['w'])
    expect(out.opportunity?.run.status).toBe('skipped_no_provider')
    expect(p.complete).toHaveBeenCalledTimes(1)
  })

  it('records skipped_not_fit when the local context overflows', async () => {
    const p = port([new Error('request (5000 tokens) exceeds the available context size (4096 tokens)')], true)
    const out = await runOpportunityPass(p, x(), md('sales'), ['w'])
    expect(out.opportunity?.run.status).toBe('skipped_not_fit')
  })

  it('a window that fails among good ones makes the run partial and keeps the good items', async () => {
    const p = port([reply(), 'bad', 'bad'])
    const out = await runOpportunityPass(p, x(), md('sales'), ['a', 'b'])
    expect(out.opportunity?.run).toMatchObject({ status: 'partial', windows_run: 1, windows_total: 2 })
    expect(out.opportunity?.objections).toHaveLength(1)
  })

  it('does not change the main extraction fields', async () => {
    const base = MeetingExtractionSchema.parse({ title24: 'Pricing call', topics: ['pricing'] })
    const out = await runOpportunityPass(port([reply()]), base, md('sales'), ['w'])
    expect({ ...out, opportunity: undefined }).toEqual({ ...base, opportunity: undefined })
  })
})

describe('mergePayloads / parseOpportunityReply', () => {
  const p = (j: Record<string, unknown>) => parseOpportunityReply(JSON.stringify(j))

  it('de-duplicates windows that overlap on the same quote', () => {
    const a = p({ objections: [{ objection: 'Price', quote: 'Too expensive!' }] })
    const b = p({
      objections: [
        { objection: 'Price again', quote: 'too expensive' },
        { objection: 'Timing', quote: 'not this year' }
      ]
    })
    expect(mergePayloads([a, b]).objections.map((o) => o.objection)).toEqual(['Price', 'Timing'])
  })

  it('merges the decision process: lists unioned, single facts first-wins', () => {
    const a = p({
      decision_process: { decision_makers: [{ role: 'CFO', quote: 'q1' }], budget: { statement: 'b1', quote: 'q' } }
    })
    const b = p({
      decision_process: {
        decision_makers: [
          { role: 'cfo', quote: 'q2' },
          { role: 'CTO', quote: 'q3' }
        ],
        budget: { statement: 'b2', quote: 'q' },
        timeline: { statement: 't', quote: 'q' }
      }
    })
    const m = mergePayloads([a, b]).decision_process
    expect(m?.decision_makers.map((d) => d.role)).toEqual(['CFO', 'CTO'])
    expect(m?.budget?.statement).toBe('b1')
    expect(m?.timeline?.statement).toBe('t')
  })

  it('rejects text that is not a JSON object', () => {
    expect(() => parseOpportunityReply('Sorry, I cannot')).toThrow()
  })
})
