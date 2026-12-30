import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { MonidMeetingPrepResult } from '@shared/monid-prep'
import { renderSecondBrainPrepNote, syncPrepToSecondBrain } from './second-brain'

const SAMPLE_PREP: MonidMeetingPrepResult = {
  ok: true,
  subject: 'Acme AI Transformation Discovery',
  generatedAtIso: '2026-12-12T18:00:00.000Z',
  estimatedCostUsd: 0.0152,
  company: {
    name: 'Acme Corp',
    domain: 'acme.com',
    industry: 'Software Development',
    tagline: 'Enterprise cloud',
    description: 'Cloud platform provider',
    headquarters: 'Paris, France',
    employeeCount: 2450,
    companySize: '1K-5K',
    followers: 42000,
    ticker: 'ACME',
    linkedinSlug: 'acme-corp',
    linkedinUrl: 'https://www.linkedin.com/company/acme-corp',
    techStack: ['sap', 'salesforce', 'azure'],
    specialties: ['Cloud', 'AI'],
    recentPosts: [
      {
        text: 'Announcing European AI center',
        url: 'https://www.linkedin.com/feed/update/1',
        publishedAt: '2026-12-01',
        reactions: 120
      }
    ],
    sources: ['hunterio/combined/find', 'litescrape/linkedin/company'],
    cached: false
  },
  people: [
    {
      name: 'Alice Martin',
      headline: 'VP Engineering at Acme Corp',
      title: 'VP Engineering',
      company: 'Acme Corp',
      seniority: 'VP',
      department: 'Engineering',
      location: 'Paris, France',
      summary: 'Leads platform engineering and AI rollout.',
      linkedinUrl: 'https://www.linkedin.com/in/alice-martin',
      followerCount: 5400,
      tenureStart: 'Jan 2023',
      pastRoles: [{ title: 'Director of Cloud', company: 'Beta Tech', period: '2019 to 2022' }],
      education: ['Ecole Polytechnique (MSc)'],
      recentPosts: [],
      sources: ['ploid/linkedin/profile'],
      cached: false
    }
  ]
}

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

describe('Monid Second Brain sync', () => {
  it('renders vault-compliant Markdown with frontmatter and zero em dashes', () => {
    const md = renderSecondBrainPrepNote(SAMPLE_PREP, '2026-12-12T18:00:00.000Z')
    expect(md).toContain('source: metis-monid')
    expect(md).toContain('type: meeting-prep')
    expect(md).toContain('Alice Martin')
    expect(md).toContain('sap, salesforce, azure')
    expect(md).not.toContain('\u2014')
  })

  it('writes to Metis Brain Foundation and Obsidian vault inbox without overwriting existing notes', async () => {
    const foundationRoot = await mkdtemp(join(tmpdir(), 'metis-monid-foundation-'))
    const vaultRoot = await mkdtemp(join(tmpdir(), 'metis-monid-vault-'))
    dirs.push(foundationRoot, vaultRoot)

    const first = await syncPrepToSecondBrain(SAMPLE_PREP, {
      foundationRoot,
      vaultRoot,
      nowIso: '2026-12-12T18:00:00.000Z'
    })
    expect(first.ok).toBe(true)
    expect(first.foundationPeoplePaths).toEqual(['people/alice-martin.md'])
    expect(first.vaultNotePath?.replace(/\\/g, '/')).toContain(
      '00_Inbox/from-metis/meeting-prep/2026-12-12-acme-corp.md'
    )

    const noteContent = await readFile(first.vaultNotePath!, 'utf8')
    expect(noteContent).toContain('# Meeting Prep: Acme AI Transformation Discovery')

    // Second write must create -v2 and never overwrite the first file.
    const second = await syncPrepToSecondBrain(SAMPLE_PREP, {
      foundationRoot,
      vaultRoot,
      nowIso: '2026-12-12T18:05:00.000Z'
    })
    expect(second.ok).toBe(true)
    expect(second.vaultNotePath?.replace(/\\/g, '/')).toContain('2026-12-12-acme-corp-v2.md')
  })

  it('carries the day it was for the person, also in the evening', async () => {
    const zone = process.env.TZ
    process.env.TZ = 'America/Toronto'
    try {
      const vaultRoot = await mkdtemp(join(tmpdir(), 'metis-monid-evening-'))
      dirs.push(vaultRoot)
      const res = await syncPrepToSecondBrain(SAMPLE_PREP, {
        foundationRoot: null,
        vaultRoot,
        nowIso: '2026-12-13T01:30:00.000Z'
      })
      expect(res.vaultNotePath?.replace(/\\/g, '/')).toContain('/meeting-prep/2026-12-12-acme-corp.md')
      expect(await readFile(res.vaultNotePath!, 'utf8')).toContain('Metis Monid 360 Prep · 2026-12-12')
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('omits unsafe post links, rejects relative vault paths, and gives non-Latin titles a plain file name of their own', async () => {
    const unsafePrep: MonidMeetingPrepResult = {
      ...SAMPLE_PREP,
      subject: '東京会議',
      company: {
        ...SAMPLE_PREP.company!,
        name: '株式会社',
        recentPosts: [
          {
            text: 'Product update',
            url: 'https://www.linkedin.com/feed/update/1) [bad](javascript:alert(1)',
            publishedAt: '2026-12-01',
            reactions: 10
          }
        ]
      }
    }
    const md = renderSecondBrainPrepNote(unsafePrep, '2026-12-12T18:00:00.000Z')
    expect(md).not.toContain('javascript:')
    expect(md).not.toContain('[link](')

    const relRes = await syncPrepToSecondBrain(unsafePrep, {
      foundationRoot: null,
      vaultRoot: 'relative/vault/path',
      nowIso: '2026-12-12T18:00:00.000Z'
    })
    expect(relRes.ok).toBe(false)
    expect(relRes.error).toContain('absolute')

    const vaultRoot = await mkdtemp(join(tmpdir(), 'metis-monid-nonlatin-'))
    dirs.push(vaultRoot)
    const fallbackRes = await syncPrepToSecondBrain(unsafePrep, {
      foundationRoot: null,
      vaultRoot,
      nowIso: '2026-12-12T18:00:00.000Z'
    })
    expect(fallbackRes.ok).toBe(true)
    // Letters of another script become a short mark, so two companies never share a name.
    expect(fallbackRes.vaultNotePath?.replace(/\\/g, '/')).toMatch(/\/meeting-prep\/2026-12-12-[0-9a-f]{8}\.md$/)

    const nameless = await syncPrepToSecondBrain(
      { ...unsafePrep, subject: '???', company: { ...unsafePrep.company!, name: '!!!' } },
      { foundationRoot: null, vaultRoot, nowIso: '2026-12-12T18:00:00.000Z' }
    )
    expect(nameless.vaultNotePath?.replace(/\\/g, '/')).toContain('2026-12-12-meeting-prep.md')
  })
})
