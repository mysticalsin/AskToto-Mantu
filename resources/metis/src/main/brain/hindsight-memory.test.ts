import { afterAll, describe, expect, it } from 'vitest'
import type { BrainRead } from '@shared/brain'
import {
  clearOntologyCache,
  compileBrainOntology,
  getBrainMentalModels,
  recallBrainHindsight,
  retainBrainHindsightFact,
  shutdownOntologyEngine
} from './ontology-engine'

function buildSampleBrain(): BrainRead {
  return {
    index: {
      schema_version: 2,
      revision: 7,
      ingested: {
        '2026-06-12-globalbank-steerco.md': { at: 1, ok: true },
        '2026-08-19-globalbank-pricing.md': { at: 2, ok: true },
        '2026-09-24-globalbank-security.md': { at: 3, ok: true },
        '2026-10-15-globalbank-exec.md': { at: 4, ok: true },
        '2026-09-10-nordic-renewal.md': { at: 5, ok: true },
        '2026-10-20-secret-board.md': { at: 6, ok: true }
      }
    },
    graph: {
      nodes: [
        { id: 'person:claire-dubois', type: 'person', label: 'Claire Dubois' },
        { id: 'person:jean-luc-moreau', type: 'person', label: 'Jean-Luc Moreau' },
        { id: 'account:globalbank', type: 'account', label: 'GlobalBank SA' },
        { id: 'deal:globalbank-cloud', type: 'deal', label: 'GlobalBank Core Cloud Migration' }
      ],
      edges: [
        { from: 'person:claire-dubois', to: 'account:globalbank', rel: 'works-at', confidence: 'EXTRACTED' },
        { from: 'person:jean-luc-moreau', to: 'account:globalbank', rel: 'works-at', confidence: 'EXTRACTED' },
        { from: 'deal:globalbank-cloud', to: 'account:globalbank', rel: 'belongs-to', confidence: 'EXTRACTED' }
      ]
    },
    people: [
      {
        schema_version: 2,
        id: 'person:jean-luc-moreau',
        aliases: ['Jean-Luc', 'JL Moreau'],
        name: 'Jean-Luc Moreau',
        role: 'CISO',
        account: 'account:globalbank',
        role_provenance: {
          value: 'CISO',
          source_file: '2026-09-24-globalbank-security.md',
          date: '2026-09-24',
          quote: 'Jean-Luc Moreau leads cybersecurity and ISO27001 governance',
          confidence: 'EXTRACTED',
          state: 'verified',
          superseded: []
        },
        meetings: [
          { file: '2026-09-24-globalbank-security.md', date: '2026-09-24', title: 'GlobalBank Security Audit' }
        ],
        quotes: [],
        stance_trail: [
          {
            meeting: '2026-09-24-globalbank-security.md',
            kind: 'risk',
            statement: 'Blocked sign-off pending ISO27001 EU data residency proof'
          }
        ],
        commitments: [
          {
            text: 'Deliver SOC2 Type II security compliance addendum',
            by: 'Tony',
            due_hint: '2026-10-05',
            status: 'open',
            meeting: '2026-09-24-globalbank-security.md',
            date: '2026-09-24',
            confidence: 'EXTRACTED',
            source_file: '2026-09-24-globalbank-security.md'
          }
        ]
      }
    ],
    accounts: [
      {
        schema_version: 2,
        id: 'account:globalbank',
        aliases: ['GlobalBank', 'GB'],
        name: 'GlobalBank SA',
        sector: 'finance',
        sector_confidence: 'EXTRACTED',
        strategic: true,
        people: ['person:jean-luc-moreau'],
        deals: ['deal:globalbank-cloud'],
        meetings: [
          { file: '2026-06-12-globalbank-steerco.md', date: '2026-06-12', title: 'GlobalBank Q2 SteerCo' },
          { file: '2026-10-15-globalbank-exec.md', date: '2026-10-15', title: 'GlobalBank Exec Alignment' }
        ],
        win_reasons: [
          {
            statement: 'Strong Amaris cloud architecture track record endorsed by Claire Dubois',
            quote: 'Claire praised Amaris architecture delivery',
            meeting: '2026-10-15-globalbank-exec.md'
          }
        ],
        loss_reasons: [
          {
            statement: 'Procurement pushed back on offshore rate card pricing',
            quote: 'Procurement objected to offshore pricing rates',
            meeting: '2026-08-19-globalbank-pricing.md'
          },
          {
            statement: 'Confidential M&A takeover codename Project Phoenix',
            quote: 'Top secret M&A detail',
            meeting: '2026-10-20-secret-board.md'
          }
        ]
      }
    ],
    deals: [
      {
        schema_version: 2,
        id: 'deal:globalbank-cloud',
        aliases: ['GlobalBank Cloud'],
        name: 'GlobalBank Core Cloud Migration',
        account: 'account:globalbank',
        stage: 'negotiation',
        outcome: 'open',
        win_likelihood_band: 'high',
        band_evidence: 'Executive alignment achieved',
        velocity: { signal: 'slipped', evidence: 'Slipped from Q3 to Q4 due to ISO27001 review' },
        amount: {
          value: { value: 2400000, currency: 'EUR' },
          source_file: '2026-10-15-globalbank-exec.md',
          date: '2026-10-15',
          quote: 'Expanded contract to 2.4M EUR including FinOps',
          confidence: 'EXTRACTED',
          state: 'verified',
          superseded: [
            {
              value: { value: 1200000, currency: 'EUR' },
              date: '2026-06-12',
              source_file: '2026-06-12-globalbank-steerco.md',
              confidence: 'EXTRACTED'
            }
          ]
        },
        close_date: {
          value: '2026-11-30',
          source_file: '2026-09-24-globalbank-security.md',
          date: '2026-09-24',
          quote: 'Slipped to Nov 30 due to ISO27001 security review',
          confidence: 'EXTRACTED',
          state: 'verified',
          superseded: [
            {
              value: '2026-09-30',
              date: '2026-06-12',
              source_file: '2026-06-12-globalbank-steerco.md',
              confidence: 'EXTRACTED'
            }
          ]
        },
        meetings: [
          { file: '2026-06-12-globalbank-steerco.md', date: '2026-06-12', title: 'GlobalBank Q2 SteerCo' },
          { file: '2026-09-24-globalbank-security.md', date: '2026-09-24', title: 'GlobalBank Security Audit' },
          { file: '2026-10-15-globalbank-exec.md', date: '2026-10-15', title: 'GlobalBank Exec Alignment' }
        ],
        signals: [
          {
            kind: 'risk',
            statement: 'ISO27001 data residency blocker raised by Jean-Luc Moreau',
            quote: 'CISO blocked sign-off pending EU data residency',
            confidence: 'EXTRACTED',
            meeting: '2026-09-24-globalbank-security.md'
          }
        ],
        missed_signals: [],
        commitments: [],
        feedback: []
      }
    ],
    meetings: [
      {
        schema_version: 2,
        title24: 'GlobalBank Security Audit',
        topics: ['ISO27001', 'SOC2', 'EU data residency'],
        sentiment: 'mixed',
        account: null,
        deal: null,
        signals: [],
        missed_signals: [],
        commitments: [],
        numeric_facts: [],
        coaching: [],
        people: [],
        source_file: '2026-09-24-globalbank-security.md',
        date: '2026-09-24'
      } as unknown as BrainRead['meetings'][number]
    ],
    decisions: {}
  } as unknown as BrainRead
}

describe('Hindsight biomimetic memory engine (Rust + TS parity)', () => {
  afterAll(() => {
    clearOntologyCache()
    shutdownOntologyEngine()
  })

  it('compiles 4 biomimetic networks and answers indirect, multilingual, typo, temporal, and causal queries', async () => {
    const partition = 'test-hindsight-main'
    const confidential = new Set(['2026-10-20-secret-board.md'])
    const brain = buildSampleBrain()

    const compiled = await compileBrainOntology(partition, brain, { writeGen: 42, confidential })
    expect(compiled.ok).toBe(true)

    // 1. Indirect accountability query (no entity slug in prompt!)
    const commitRes = await recallBrainHindsight(partition, 'Who owes deliverables on security compliance?', {
      expectedWriteGen: 42,
      confidential,
      referenceDate: '2026-11-01'
    })
    expect(commitRes?.ok).toBe(true)
    expect(commitRes?.contextBlock).toContain('SOC2')
    expect(commitRes?.contextBlock).toContain('Tony')

    // 2. French + Typo fuzzy query ("GlobleBank")
    const fuzzyRes = await recallBrainHindsight(
      partition,
      'Quels sont les risques et blocages securite chez GlobleBank?',
      { expectedWriteGen: 42, confidential, referenceDate: '2026-11-01' }
    )
    expect(fuzzyRes?.ok).toBe(true)
    expect(fuzzyRes?.contextBlock).toContain('ISO27001')

    // 3. Temporal window extraction (Q3 2026)
    const temporalRes = await recallBrainHindsight(partition, 'What happened in Q3 2026?', {
      expectedWriteGen: 42,
      confidential,
      referenceDate: '2026-11-01'
    })
    expect(temporalRes?.ok).toBe(true)
    expect(temporalRes?.temporalWindow).toBe('Q3 2026')
    expect(temporalRes?.strategyBoosts).toContain('temporal:high')

    // 4. Pre-compiled standing Mental Models
    const models = await getBrainMentalModels(partition, { expectedWriteGen: 42, confidential })
    expect(models?.ok).toBe(true)
    expect((models?.count ?? 0) >= 3).toBe(true)
    expect(models?.mentalModels.some((m) => m.subjectLabel === 'GlobalBank Core Cloud Migration')).toBe(true)

    // 5. D3 Confidential exclusion: secret board meeting NEVER leaks into recall
    const leakCheck = await recallBrainHindsight(partition, 'Project Phoenix M&A takeover', {
      expectedWriteGen: 42,
      confidential,
      referenceDate: '2026-11-01'
    })
    expect(leakCheck?.contextBlock ?? '').not.toContain('Project Phoenix')

    // 6. G19 Isolation: stale writeGen or changed confidential set returns null
    const stale = await recallBrainHindsight(partition, 'GlobalBank', { expectedWriteGen: 99, confidential })
    expect(stale).toBeNull()

    // 7. Incremental runtime retain + Memory Defense secret redaction
    const retained = await retainBrainHindsightFact(partition, {
      network: 'experience',
      subjectId: 'deal:globalbank-cloud',
      subjectLabel: 'GlobalBank Core Cloud Migration',
      attributeKey: 'decision',
      text: 'Approved HSM key vault with token sk-1234567890abcdefghij1234 on 2026-11-18',
      date: '2026-11-18',
      sourceFile: '2026-11-18-hsm.md'
    })
    expect(retained.ok).toBe(true)
    const afterRetain = await recallBrainHindsight(partition, 'HSM key vault', {
      expectedWriteGen: 42,
      confidential,
      referenceDate: '2026-11-20'
    })
    expect(afterRetain?.contextBlock).toContain('HSM key vault')
    expect(afterRetain?.contextBlock).not.toContain('sk-1234567890')
  })
})
