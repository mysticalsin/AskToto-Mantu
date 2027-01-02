import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrainRead } from '@shared/brain'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import {
  buildOkfPayloadFromBrain,
  localCalendarDay,
  readOkfState,
  runOkfDailyOrganize,
  shouldRunDailyOkf
} from './okf-daily-organizer'

function makeSampleBrain(): BrainRead {
  return {
    index: {
      schema_version: 2,
      ingested: {},
      warnings: [],
      backfillRequested: false,
      replayPending: false,
      revision: 1,
      sourceRefreshRequested: false,
      dailyRunDate: '',
      dailyRunCount: 0
    },
    graph: { nodes: [], edges: [] },
    people: [
      {
        schema_version: 2,
        id: 'alice-martin',
        aliases: [],
        name: 'Alice Martin',
        role: 'VP Engineering',
        account: 'acme-corp',
        meetings: [
          { file: 'm1.md', date: '2026-11-28', title: 'Acme Kickoff' },
          { file: 'm2.md', date: '2026-11-30', title: 'Acme Architecture Review' }
        ],
        quotes: [],
        stance_trail: [],
        commitments: []
      }
    ],
    accounts: [
      {
        schema_version: 2,
        id: 'acme-corp',
        aliases: [],
        name: 'Acme Corp',
        sector: 'technology',
        sector_confidence: 'EXTRACTED',
        strategic: true,
        people: ['alice-martin'],
        deals: ['cloud-migration'],
        meetings: [],
        win_reasons: [],
        loss_reasons: []
      }
    ],
    deals: [
      {
        schema_version: 2,
        id: 'cloud-migration',
        aliases: [],
        name: 'Cloud Migration',
        account: 'acme-corp',
        stage: 'Proposal',
        outcome: 'open',
        win_likelihood_band: 'good',
        band_evidence: '',
        velocity: { signal: 'no-hard-date-found', evidence: '' },
        amount: {
          value: { value: 450000, currency: 'EUR' },
          source_file: 'm1.md',
          date: '2026-11-28',
          confidence: 'EXTRACTED',
          state: 'verified',
          superseded: []
        },
        meetings: [],
        signals: [],
        missed_signals: [],
        commitments: [
          {
            text: 'Rejected promise should never publish',
            by: 'Alice Martin',
            due_hint: '',
            quote: '',
            confidence: 'EXTRACTED',
            meeting: 'm1.md',
            date: '2026-11-28',
            status: 'rejected'
          }
        ],
        feedback: []
      }
    ],
    meetings: [
      {
        schema_version: 2,
        source_file: 'm1.md',
        source_team: '',
        source_mode: 'sales',
        source_use: 'eligible',
        title24: 'Acme Kickoff',
        date: '2026-11-28',
        sentiment: 'good',
        account: { name: 'Acme Corp', sector: 'technology', sector_confidence: 'EXTRACTED', confidence: 'EXTRACTED' },
        deal: {
          name: 'Cloud Migration',
          stage: 'Proposal',
          win_likelihood_band: 'good',
          band_evidence: '',
          velocity: { signal: 'no-hard-date-found', evidence: '' }
        },
        people: [{ name: 'Alice Martin', role: 'VP Engineering', org: 'Acme Corp', confidence: 'EXTRACTED' }],
        topics: ['Kubernetes', 'Security'],
        signals: [{ kind: 'positive', statement: 'Agreed on Q1 kickoff timeline', quote: '', confidence: 'EXTRACTED' }],
        missed_signals: [],
        commitments: [
          {
            text: 'Send security checklist',
            by: 'Alice Martin',
            due_hint: 'Friday',
            quote: '',
            confidence: 'EXTRACTED'
          }
        ],
        numeric_facts: [],
        feedback: []
      },
      {
        schema_version: 2,
        source_file: 'm2.md',
        source_team: '',
        source_mode: 'sales',
        source_use: 'eligible',
        title24: 'Acme Architecture Review',
        date: '2026-11-30',
        sentiment: 'good',
        account: { name: 'Acme Corp', sector: 'technology', sector_confidence: 'EXTRACTED', confidence: 'EXTRACTED' },
        deal: {
          name: 'Cloud Migration',
          stage: 'Proposal',
          win_likelihood_band: 'good',
          band_evidence: '',
          velocity: { signal: 'no-hard-date-found', evidence: '' }
        },
        people: [{ name: 'Alice Martin', role: 'VP Engineering', org: 'Acme Corp', confidence: 'EXTRACTED' }],
        topics: ['Kubernetes', 'Cost Optimization'],
        signals: [{ kind: 'positive', statement: 'Reviewed node sizing', quote: '', confidence: 'EXTRACTED' }],
        missed_signals: [],
        commitments: [],
        numeric_facts: [],
        feedback: []
      }
    ]
  }
}

describe('OKF Daily Self-Cleaning Rust Organizer', () => {
  it('runs once per local calendar day, skips repeat same-day runs, honors Force Run, prunes stale managed files, and preserves human notes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-okf-test-'))
    const brainDir = join(dir, '.brain')
    mkdirSync(brainDir, { recursive: true })
    useStorageForTests() // every file counts as on this device; the real probe needs the platform helper
    try {
      const brain = makeSampleBrain()
      const payload = buildOkfPayloadFromBrain(brain)
      expect(payload.meetings[0].relatedMeetings).toContain('Acme Architecture Review')
      expect(payload.projects[0].value).toBe('450000 EUR')
      expect(payload.decisions.some((d) => d.title.includes('Rejected promise'))).toBe(false)

      // Seed a stale managed file (must be pruned) and a human-authored note (must be preserved)
      const peopleDir = join(brainDir, 'Second-Brain', 'people')
      mkdirSync(peopleDir, { recursive: true })
      const staleManaged = join(peopleDir, 'obsolete-contact.md')
      const humanNote = join(peopleDir, 'my-personal-note.md')
      writeFileSync(staleManaged, '---\nmanaged_by: metis-okf\n---\n# Old\n', 'utf8')
      writeFileSync(humanNote, '# My custom hand-written note\nDo not delete.\n', 'utf8')

      const day1 = new Date('2026-11-30T09:15:00').getTime()
      const r1 = await runOkfDailyOrganize({ brainDir, brain, nowMs: day1 })
      expect(r1.ran).toBe(true)
      expect(r1.receipt?.ok).toBe(true)
      expect(r1.receipt?.engine).toBe('js-fallback')
      expect(r1.receipt?.filesPruned).toBeGreaterThanOrEqual(1)
      expect(existsSync(staleManaged)).toBe(false)
      expect(existsSync(humanNote)).toBe(true)
      // A promise keeps its own type and heading; the folder keeps its name so earlier pages stay where they were.
      const promises = join(brainDir, 'Second-Brain', 'decisions')
      const promisePages = readdirSync(promises).filter((f) => f !== 'index.md')
      expect(promisePages.length).toBeGreaterThan(0)
      for (const page of promisePages) {
        const text = readFileSync(join(promises, page), 'utf8')
        expect(text).toContain('type: commitment\n')
        expect(text).not.toContain('type: decision')
      }
      expect(readFileSync(join(promises, 'index.md'), 'utf8')).toContain('# Commitments\n')
      expect(readFileSync(join(brainDir, 'Second-Brain', 'index.md'), 'utf8')).toContain(
        '- [Commitments](./decisions/index.md)'
      )
      expect(existsSync(join(brainDir, 'Second-Brain', 'index.md'))).toBe(true)
      expect(existsSync(join(brainDir, 'Second-Brain', 'meetings', 'acme-kickoff.md'))).toBe(true)
      expect(readFileSync(join(brainDir, 'Second-Brain', 'meetings', 'acme-kickoff.md'), 'utf8')).toContain(
        '## Connected Meetings\n\n- [Acme Architecture Review](./acme-architecture-review.md)'
      )

      // Same calendar day later -> skipped automatically (once per calendar day when device is open)
      const sameDayLater = new Date('2026-11-30T17:45:00').getTime()
      expect(shouldRunDailyOkf(readOkfState(brainDir), sameDayLater)).toBe(false)
      const r2 = await runOkfDailyOrganize({ brainDir, brain, nowMs: sameDayLater })
      expect(r2.ran).toBe(false)
      expect(r2.skipped).toBe('already-ran-today')

      // Force Run overrides daily skip
      const r3 = await runOkfDailyOrganize({ brainDir, brain, force: true, nowMs: sameDayLater })
      expect(r3.ran).toBe(true)
      expect(r3.receipt?.forced).toBe(true)

      // Next calendar day -> eligible again whenever device opens
      const nextDay = new Date('2026-12-01T08:05:00').getTime()
      expect(shouldRunDailyOkf(readOkfState(brainDir), nextDay)).toBe(true)
      expect(localCalendarDay(nextDay)).toBe('2026-12-01')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
