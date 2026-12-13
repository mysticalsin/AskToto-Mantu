import { describe, expect, it } from 'vitest'
import { BrainIndexSchema, DealEntitySchema, type BrainGraph, type BrainRead, type DealEntity } from '@shared/brain'
import { excludeConfidentialFromEntity } from './context-retention'
import { buildOntologyPayloadFromBrain } from './ontology-engine'

function makeDeal(overrides: Partial<DealEntity> = {}): DealEntity {
  return DealEntitySchema.parse({
    id: 'deal:secret-erp',
    name: 'Secret ERP',
    account: 'Acme Corp',
    stage: 'proposal',
    win_likelihood_band: 'good',
    band_evidence: 'CFO verbally approved 900k in confidential call',
    win_likelihood_band_provenance: {
      value: 'good',
      source_file: 'secret-call.md',
      date: '2026-12-01',
      confidence: 'EXTRACTED',
      state: 'extracted',
      superseded: [{ value: 'mixed', source_file: 'secret-call.md', date: '2026-11-28' }]
    },
    velocity: { signal: 'hard-calendar-gate', evidence: 'Board vote Dec 15' },
    velocity_provenance: {
      value: { signal: 'hard-calendar-gate', evidence: 'Board vote Dec 15' },
      source_file: 'secret-call.md',
      date: '2026-12-01',
      confidence: 'EXTRACTED',
      state: 'extracted',
      superseded: []
    },
    stage_provenance: {
      value: 'proposal',
      source_file: 'public-call.md',
      date: '2026-11-20',
      confidence: 'EXTRACTED',
      state: 'extracted',
      superseded: [{ value: 'discovery', source_file: 'secret-call.md', date: '2026-11-15' }]
    },
    meetings: [
      { file: 'public-call.md', date: '2026-11-20', title: 'Discovery call' },
      { file: 'secret-call.md', date: '2026-12-01', title: 'Confidential pricing' }
    ],
    commitments: [
      {
        text: 'Share public roadmap',
        by: 'Alice',
        due_hint: 'Friday',
        quote: 'I will share the public roadmap on Friday',
        confidence: 'EXTRACTED',
        meeting: 'public-call.md',
        date: '2026-11-20',
        status: 'open'
      },
      {
        text: 'Sign secret NDA',
        by: 'CFO',
        due_hint: 'Monday',
        quote: 'We will sign the confidential NDA Monday',
        confidence: 'EXTRACTED',
        meeting: 'secret-call.md',
        date: '2026-12-01',
        status: 'open'
      }
    ],
    ...overrides
  })
}

describe('overlord permanent invariants (confidentiality and ontology hygiene)', () => {
  it('never leaks win_likelihood_band, band_evidence, velocity, or superseded provenance from confidential meetings', () => {
    const deal = makeDeal()
    const sanitized = excludeConfidentialFromEntity(deal, new Set(['secret-call.md']))
    expect(sanitized).not.toBeNull()
    expect(sanitized?.win_likelihood_band).toBeUndefined()
    expect(sanitized?.band_evidence).toBeUndefined()
    expect(sanitized?.win_likelihood_band_provenance).toBeUndefined()
    expect(sanitized?.velocity).toBeUndefined()
    expect(sanitized?.velocity_provenance).toBeUndefined()
    expect(sanitized?.stage).toBe('proposal')
    expect(sanitized?.stage_provenance?.superseded ?? []).toHaveLength(0)
    expect(sanitized?.meetings.map((m) => m.file)).toEqual(['public-call.md'])
    expect(sanitized?.commitments.map((c) => c.text)).toEqual(['Share public roadmap'])
  })

  it('drops confidential-only entities completely across randomized multi-meeting sets', () => {
    for (let i = 1; i <= 25; i += 1) {
      const secretFiles = Array.from({ length: i }, (_, idx) => `secret-${i}-${idx}.md`)
      const deal = makeDeal({
        meetings: secretFiles.map((file, idx) => ({ file, date: `2026-12-0${(idx % 9) + 1}`, title: `Call ${idx}` }))
      })
      const sanitized = excludeConfidentialFromEntity(deal, new Set(secretFiles))
      expect(sanitized).toBeNull()
    }
  })

  it('drops confidential-only graph nodes and edges during ontology compilation', () => {
    const rawGraph: BrainGraph = {
      nodes: [
        { id: 'account:secret-co', type: 'account', label: 'Secret Co' },
        { id: 'person:secret-exec', type: 'person', label: 'Secret Exec' },
        { id: 'meeting:secret-call.md', type: 'meeting', label: 'Secret Call' }
      ],
      edges: [
        { from: 'person:secret-exec', to: 'account:secret-co', rel: 'works_at', confidence: 'EXTRACTED' },
        { from: 'meeting:secret-call.md', to: 'account:secret-co', rel: 'mentions', confidence: 'EXTRACTED' }
      ]
    }
    const brain: BrainRead = {
      index: BrainIndexSchema.parse({}),
      people: [],
      accounts: [],
      deals: [],
      meetings: [],
      graph: rawGraph
    }

    const payload = buildOntologyPayloadFromBrain(
      brain,
      new Set(['secret-call.md']),
      new Set(['account:secret-co', 'person:secret-exec', 'meeting:secret-call.md'])
    )
    expect(payload.nodes).toHaveLength(0)
    expect(payload.edges).toHaveLength(0)
  })
})
