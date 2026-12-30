import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IntelBriefSchema, type IntelBrief } from '@shared/live-coach/company-intel'
import { buildDeterministicDossier, enrichBriefWithPrepDossier } from './prep-dossier'

const BANNED_WORDS_RE =
  /\b(delve|landscape|pivotal|crucial|leverage|streamline|empower|foster|robust|cutting-edge|holistic|synergy|paradigm)\b/i

const AIRBUS_BRIEF: IntelBrief = {
  company: 'Airbus',
  generatedAtMs: Date.parse('2026-12-08T10:00:00Z'),
  bullets: [
    {
      text: 'Airbus wins 40-jet order across European carriers',
      tip: 'Ask about delivery capacity',
      sourceId: 'gdelt-news',
      sourceName: 'Reuters',
      date: '2026-12-06',
      url: 'https://www.reuters.com/business/aerospace-defense/airbus-order'
    },
    {
      text: 'Airbus expands Toulouse hydrogen propulsion lab',
      tip: '',
      sourceId: 'publisher-feeds',
      sourceName: 'BBC',
      date: '2026-12-05',
      url: 'https://www.bbc.com/news/articles/airbus-lab'
    },
    {
      text: 'Airbus names new procurement lead in Munich',
      tip: '',
      sourceId: 'gdelt-news',
      sourceName: 'Forbes',
      date: '2026-12-02',
      url: 'https://www.forbes.com/sites/airbus-lead'
    }
  ]
}

const tempDirs: string[] = []

async function makeTempMeetingsDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'metis-prep-dossier-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('enrichBriefWithPrepDossier', () => {
  it('combines verified major-media news with matching past meetings and Second Brain notes', async () => {
    const dir = await makeTempMeetingsDir()
    await writeFile(
      join(dir, '2026-11-28_140000-airbus-q4-review.md'),
      [
        '---',
        'title: "Airbus Q4 Architecture Review"',
        'date: "2026-11-28T14:00:00Z"',
        'type: meeting-transcript',
        '---',
        '# Airbus Q4 Architecture Review',
        '## Overview',
        'Reviewed hydrogen telemetry architecture and vendor capacity for Toulouse.',
        '## Action items',
        '- [ ] Send phased pilot staffing plan to Claire Laurent by Friday.',
        '## Full transcript',
        'Speaker 1: Let us align on Airbus Q4 priorities.'
      ].join('\n'),
      'utf8'
    )
    await mkdir(join(dir, 'brain', 'entities', 'account'), { recursive: true })
    await writeFile(
      join(dir, 'brain', 'entities', 'account', 'airbus.json'),
      JSON.stringify({
        name: 'Airbus',
        sector: 'Aerospace',
        meetings: [{ title: 'Airbus Executive Sponsor Sync', date: '2026-11-20', file: '2026-11-20-sync.md' }],
        commitments: [{ status: 'open', by: 'Tony', text: 'Share engineering ramp options' }]
      }),
      'utf8'
    )

    const enriched = await enrichBriefWithPrepDossier({
      company: 'Airbus',
      brief: AIRBUS_BRIEF,
      meetingsRoot: dir,
      brainSearch: async () => [
        {
          text: 'Claire Laurent (VP Engineering, Airbus) requested fixed-price milestones for Q1.',
          source: 'Airbus Q4 Kickoff',
          date: '2026-11-25'
        }
      ]
    })

    expect(enriched).not.toBeNull()
    expect(IntelBriefSchema.safeParse(enriched).success).toBe(true)
    const dossier = enriched!.dossier!
    expect(dossier.newsRecap).toHaveLength(3)
    expect(dossier.newsRecap[0]).toContain('Reuters')
    expect(dossier.newsRecap[1]).toContain('BBC')

    expect(dossier.memoryContext.length).toBeGreaterThanOrEqual(2)
    expect(
      dossier.memoryContext.some((m) => m.title === 'Airbus Q4 Architecture Review' && m.source === 'meeting')
    ).toBe(true)
    expect(dossier.memoryContext.some((m) => m.source === 'second-brain')).toBe(true)
    expect(dossier.memoryContext.find((m) => m.title === 'Airbus Q4 Architecture Review')?.summary).toContain(
      'Claire Laurent'
    )

    expect(dossier.howToWorkWithThem).toHaveLength(3)
    expect(dossier.howToWorkWithThem[0]).toContain('Airbus Q4 Architecture Review')
    expect(dossier.callGamePlan).toHaveLength(4)
    expect(dossier.callGamePlan[0]).toContain('Reuters')
    expect(dossier.callGamePlan[0]).toContain('Airbus Q4 Architecture Review')

    const allCopy = [
      ...dossier.newsRecap,
      ...dossier.memoryContext.map((m) => `${m.title} ${m.summary}`),
      ...dossier.howToWorkWithThem,
      ...dossier.callGamePlan
    ].join('\n')
    expect(allCopy).not.toContain('\u2014')
    expect(allCopy).not.toMatch(BANNED_WORDS_RE)
  })

  it('handles cold accounts with zero past meetings cleanly and gives sharp news-backed strategy', async () => {
    const dir = await makeTempMeetingsDir()
    await writeFile(
      join(dir, '2026-11-30_090000-internal-sync.md'),
      '---\ntitle: "Internal Weekly Sync"\ndate: "2026-11-30"\n---\n# Internal Weekly Sync\nNothing about aerospace.',
      'utf8'
    )

    const enriched = await enrichBriefWithPrepDossier({
      company: 'Airbus',
      brief: AIRBUS_BRIEF,
      meetingsRoot: dir,
      brainSearch: async () => []
    })

    expect(enriched).not.toBeNull()
    const dossier = enriched!.dossier!
    expect(dossier.memoryContext).toEqual([])
    expect(dossier.newsRecap).toHaveLength(3)
    expect(dossier.howToWorkWithThem).toHaveLength(3)
    expect(dossier.howToWorkWithThem.some((line) => line.includes('Reuters') || line.includes('BBC'))).toBe(true)
    expect(dossier.callGamePlan).toHaveLength(4)
    expect(dossier.callGamePlan[0]).toContain('Opening hook:')
    expect(dossier.callGamePlan[0]).toContain('Reuters')
    expect(dossier.callGamePlan.some((line) => line.includes('Watch-out:'))).toBe(true)
  })

  it('builds a Second Brain dossier even when verified news is empty (private/internal client)', async () => {
    const dir = await makeTempMeetingsDir()
    await writeFile(
      join(dir, '2026-12-01_100000-northwind-steering.md'),
      [
        '---',
        'title: "Northwind Steering Committee"',
        'date: "2026-12-01"',
        '---',
        '# Northwind Steering Committee',
        '## Next steps',
        '- Confirm phase-2 cloud migration budget before Dec 15.'
      ].join('\n'),
      'utf8'
    )

    const enriched = await enrichBriefWithPrepDossier({
      company: 'Northwind',
      brief: null,
      meetingsRoot: dir,
      now: () => Date.parse('2026-12-08T12:00:00Z')
    })

    expect(enriched).not.toBeNull()
    expect(IntelBriefSchema.safeParse(enriched).success).toBe(true)
    expect(enriched!.bullets).toEqual([])
    expect(enriched!.dossier!.newsRecap).toEqual([])
    expect(enriched!.dossier!.memoryContext).toHaveLength(1)
    expect(enriched!.dossier!.memoryContext[0]!.title).toBe('Northwind Steering Committee')
    expect(enriched!.dossier!.howToWorkWithThem.length).toBeGreaterThanOrEqual(2)
    expect(enriched!.dossier!.callGamePlan[0]).toContain('Northwind Steering Committee')
  })

  it('returns null when both verified news and Second Brain memory are empty', async () => {
    const dir = await makeTempMeetingsDir()
    const enriched = await enrichBriefWithPrepDossier({
      company: 'UnknownCo',
      brief: null,
      meetingsRoot: dir,
      brainSearch: async () => []
    })
    expect(enriched).toBeNull()
  })

  it('excludes confidential and encrypted meeting files from local memory lookup', async () => {
    const dir = await makeTempMeetingsDir()
    await writeFile(
      join(dir, '2026-12-02_110000-airbus-confidential.md'),
      '---\ntitle: "Airbus M&A Confidential"\ndate: "2026-12-02"\nconfidential: true\n---\nSecret pricing discussion for Airbus.',
      'utf8'
    )
    await writeFile(join(dir, '2026-12-03_110000-airbus-encrypted.md'), 'ATKENC2\n{"v":2,"iv":"abc"} Airbus', 'utf8')

    const enriched = await enrichBriefWithPrepDossier({
      company: 'Airbus',
      brief: AIRBUS_BRIEF,
      meetingsRoot: dir
    })

    expect(enriched!.dossier!.memoryContext).toEqual([])
  })

  it('applies grounded LLM refinement and rejects ungrounded numbers, while falling back cleanly on timeout or error', async () => {
    const refined = await enrichBriefWithPrepDossier({
      company: 'Airbus',
      brief: AIRBUS_BRIEF,
      askFastLlm: async () =>
        JSON.stringify({
          howToWorkWithThem: [
            'Support Toulouse hydrogen propulsion lab scaling reported by BBC with embedded systems specialists.',
            'Help European delivery teams absorb the 40-jet order reported by Reuters.',
            'Fabricated 99999 million dollar contract angle that must be dropped.'
          ],
          callGamePlan: [
            'Opening hook: Congratulate them on the 40-jet order reported by Reuters and connect to engineering capacity.',
            'Discovery angle: Ask how the Toulouse hydrogen propulsion lab expansion affects Q1 staffing.',
            'Watch-out: New Munich procurement lead noted by Forbes may tighten vendor selection criteria.',
            'Next step: Propose a focused technical scoping session for Toulouse before month end.'
          ]
        })
    })

    expect(refined!.dossier!.howToWorkWithThem).toHaveLength(2)
    expect(refined!.dossier!.howToWorkWithThem.join(' ')).not.toContain('99999')
    expect(refined!.dossier!.callGamePlan[0]).toContain('40-jet order')

    // Timeout fallback: must not throw and must return deterministic dossier promptly.
    const slowLlm = vi.fn(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
    )
    const t0 = Date.now()
    const afterTimeout = await enrichBriefWithPrepDossier({
      company: 'Airbus',
      brief: AIRBUS_BRIEF,
      askFastLlm: slowLlm,
      llmTimeoutMs: 30
    })
    expect(Date.now() - t0).toBeLessThan(300)
    expect(slowLlm).toHaveBeenCalledTimes(1)
    expect(afterTimeout!.dossier!.howToWorkWithThem).toHaveLength(3)
    expect(afterTimeout!.dossier!.callGamePlan).toHaveLength(4)

    // Throwing LLM fallback: must not throw.
    const afterError = await enrichBriefWithPrepDossier({
      company: 'Airbus',
      brief: AIRBUS_BRIEF,
      askFastLlm: async () => {
        throw new Error('provider offline')
      }
    })
    expect(afterError!.dossier!.howToWorkWithThem).toHaveLength(3)
    expect(afterError!.dossier!.callGamePlan).toHaveLength(4)
  })

  it('does not starve Second Brain entity files behind 80+ recent dated meetings', async () => {
    const dir = await makeTempMeetingsDir()
    // Create 85 recent dated meeting files unrelated to Airbus.
    await Promise.all(
      Array.from({ length: 85 }, (_, i) => {
        const day = String(1 + (i % 28)).padStart(2, '0')
        const idx = String(i).padStart(3, '0')
        return writeFile(
          join(dir, `2026-12-${day}_100${idx}-internal-standup-${idx}.md`),
          `---\ntitle: "Internal Standup ${idx}"\ndate: "2026-12-${day}"\n---\nRoutine internal sync.`,
          'utf8'
        )
      })
    )
    await mkdir(join(dir, 'brain', 'entities', 'account'), { recursive: true })
    await writeFile(
      join(dir, 'brain', 'entities', 'account', 'airbus.json'),
      JSON.stringify({
        name: 'Airbus',
        sector: 'Aerospace',
        commitments: [{ status: 'open', by: 'Tony', text: 'Send Toulouse architecture proposal' }]
      }),
      'utf8'
    )

    const enriched = await enrichBriefWithPrepDossier({
      company: 'Airbus',
      brief: null,
      meetingsRoot: dir
    })

    expect(enriched).not.toBeNull()
    expect(enriched!.dossier!.memoryContext).toHaveLength(1)
    expect(enriched!.dossier!.memoryContext[0]?.source).toBe('second-brain')
    expect(enriched!.dossier!.memoryContext[0]?.summary).toContain('Toulouse architecture proposal')
  })

  it('surfaces all MantuCompass highlights (up to 4) alongside local Second Brain context and skips extra LLM calls', async () => {
    const askFastLlm = vi.fn(async () => '{"howToWorkWithThem":[],"callGamePlan":[]}')
    const enriched = await enrichBriefWithPrepDossier({
      company: 'Airbus',
      brief: AIRBUS_BRIEF,
      mantuCompassLookup: async () => ({
        memory: {
          title: 'MantuCompass (Dust): Airbus Q1 Brief',
          date: '2026-12-07',
          summary: 'A320neo output target rising to 75 per month across Toulouse and Hamburg.',
          source: 'second-brain'
        },
        highlights: [
          'A320neo output target rising to 75 per month across Toulouse and Hamburg.',
          'Avionics software verification backlog creates immediate specialist demand.',
          'Hydrogen ZEROe program entering supplier selection for flight controls.',
          'Procurement consolidating Tier-1 engineering partners under multi-year frame agreements.',
          'Fifth highlight should be capped by the 4-highlight budget.'
        ]
      }),
      brainSearch: async () => [
        {
          text: 'Previous steering note with Claire Laurent on Toulouse staffing.',
          source: 'Steering Note',
          date: '2026-12-05'
        }
      ],
      askFastLlm
    })

    expect(enriched).not.toBeNull()
    expect(IntelBriefSchema.safeParse(enriched).success).toBe(true)
    expect(askFastLlm).not.toHaveBeenCalled()
    const summaries = enriched!.dossier!.memoryContext.map((m) => m.summary)
    expect(summaries.some((s) => s.includes('A320neo'))).toBe(true)
    expect(summaries.some((s) => s.includes('Avionics software verification'))).toBe(true)
    expect(summaries.some((s) => s.includes('Hydrogen ZEROe'))).toBe(true)
    expect(summaries.some((s) => s.includes('Tier-1 engineering partners'))).toBe(true)
    expect(summaries.some((s) => s.includes('Fifth highlight'))).toBe(false)
    expect(summaries.some((s) => s.includes('Claire Laurent'))).toBe(true)
  })
})

describe('what counts as a past conversation', () => {
  it('leaves the app log out and dates each entry by the local day', async () => {
    const zone = process.env.TZ
    process.env.TZ = 'America/Toronto'
    try {
      const dir = await makeTempMeetingsDir()
      await mkdir(join(dir, 'brain'), { recursive: true })
      await writeFile(join(dir, 'brain', 'log.md'), '- ingested meetings/contoso-review.md about Contoso\n', 'utf8')
      await writeFile(
        join(dir, 'contoso-review.md'),
        '---\ntitle: "Contoso Review"\ndate: "2026-12-30T03:00:00.000Z"\n---\nContoso asked for a staffing plan.',
        'utf8'
      )
      const undated = join(dir, 'contoso-notes.md')
      await writeFile(undated, '# Contoso Notes\nContoso wants a short follow-up.', 'utf8')
      await utimes(undated, new Date('2026-12-28T02:00:00Z'), new Date('2026-12-28T02:00:00Z'))

      const enriched = await enrichBriefWithPrepDossier({ company: 'Contoso', brief: null, meetingsRoot: dir })

      expect(enriched!.dossier!.memoryContext.map((m) => [m.title, m.date])).toEqual([
        ['Contoso Review', '2026-12-29'],
        ['Contoso Notes', '2026-12-27']
      ])
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('shows a timestamp written inside a note as its local day', async () => {
    const zone = process.env.TZ
    process.env.TZ = 'America/Toronto'
    try {
      const enriched = await enrichBriefWithPrepDossier({
        company: 'Contoso',
        brief: null,
        brainSearch: async () => [
          { source: 'Contoso', text: '- Contoso: 1 meeting, most recent "Demo" (2026-12-30T03:00:00.000Z).' }
        ]
      })
      expect(enriched!.dossier!.memoryContext[0]!.summary).toBe(
        '- Contoso: 1 meeting, most recent "Demo" (2026-12-29).'
      )
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })
})

describe('research is not history', () => {
  it('never continues a thread or picks up a conversation from research', () => {
    const dossier = buildDeterministicDossier({
      company: 'Contoso',
      bullets: [],
      memoryContext: [{ title: 'Agent research', summary: 'Contoso is opening a plant.', source: 'research' }]
    })
    const said = [...dossier.howToWorkWithThem, ...dossier.callGamePlan].join('\n')
    expect(said).not.toMatch(/Continue the thread|Pick up directly|Agent research/)
    expect(said).toContain('No prior Mantu Intelligence history on Contoso')
    expect(dossier.memoryContext).toHaveLength(1)
  })
})
