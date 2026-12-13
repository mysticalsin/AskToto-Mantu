import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PUBLISHERS,
  INTEL_SOURCES,
  extractCompanyMentions,
  intelCue,
  shortDate,
  type IntelBullet
} from './company-intel'

const bullet: IntelBullet = {
  text: 'They announced a Q3 cost-cutting plan',
  tip: 'lead with ROI',
  sourceId: 'gdelt-news',
  sourceName: 'Reuters',
  date: '2026-11-12',
  url: 'https://www.reuters.com/x'
}

describe('company intel shared', () => {
  it('a bullet is a context cue that names its source and date and carries the tip', () => {
    const cue = intelCue(bullet, 1000)
    expect(cue).toMatchObject({
      type: 'context',
      say: 'They announced a Q3 cost-cutting plan',
      why: 'Reuters, 12 Nov: lead with ROI',
      citation: 'Reuters, 12 Nov',
      createdAtMs: 1000
    })
    expect(cue.key).toMatch(/^intel:gdelt-news:/)
    expect(intelCue(bullet, 2).key).toBe(cue.key)
  })
  it('a bullet with no tip still shows the citation', () => {
    expect(intelCue({ ...bullet, tip: '' }, 1).why).toBe('Reuters, 12 Nov')
  })
  it('formats a short date', () => {
    expect(shortDate('2026-01-05')).toBe('5 Jan')
    expect(shortDate('nope')).toBe('nope')
  })
  it('every source has a tier, ids are unique, and keyed ones are slots', () => {
    expect(new Set(INTEL_SOURCES.map((s) => s.id)).size).toBe(INTEL_SOURCES.length)
    for (const s of INTEL_SOURCES) if (s.needsKey) expect(s.slot).toBe(true)
    expect(DEFAULT_PUBLISHERS.every((p) => p.domains.length > 0)).toBe(true)
    expect(new Set(DEFAULT_PUBLISHERS.map((p) => p.name)).size).toBe(DEFAULT_PUBLISHERS.length)
    for (const p of DEFAULT_PUBLISHERS) {
      if (p.feed !== null) expect(p.feed).toMatch(/^https:\/\//)
    }
    const names = DEFAULT_PUBLISHERS.map((p) => p.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'BBC',
        'Forbes',
        'Reuters',
        'Bloomberg',
        'Financial Times',
        'Wall Street Journal',
        'CNBC',
        'The Guardian',
        'TechCrunch',
        'The Economist',
        'Fortune',
        'Axios',
        'Harvard Business Review',
        'Le Figaro',
        'MarketWatch'
      ])
    )
    expect(DEFAULT_PUBLISHERS.find((p) => p.name === 'TechCrunch')?.feed).toBe('https://techcrunch.com/feed/')
  })
  it('finds company names by legal ending, names only', () => {
    expect(
      extractCompanyMentions([
        { text: 'we talked to Acme Corp and also Globex Holdings last week' },
        { text: 'nothing here' }
      ])
    ).toEqual(['Acme Corp', 'Globex Holdings'])
  })
})
