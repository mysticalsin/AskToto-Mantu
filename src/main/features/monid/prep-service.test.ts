import { describe, expect, it, vi } from 'vitest'
import type { MonidClient } from './client'
import { createMonidPrepService } from './prep-service'

function makeMockClient(): MonidClient {
  return {
    checkWallet: vi.fn(async () => ({ ok: true, workspaceName: 'Test', balanceUsd: 1, heldUsd: 0 })),
    run: vi.fn(async (provider: string, endpoint: string) => {
      if (provider === 'hunterio' && endpoint === '/combined/find') {
        return {
          ok: true,
          status: 200,
          costUsd: 0.0049,
          output: {
            data: {
              person: {
                name: { fullName: 'Alice Martin' },
                employment: { title: 'VP Engineering', seniority: 'executive', role: 'engineering' },
                linkedin: { handle: null }
              },
              company: {
                name: 'Acme Corp',
                domain: 'acme.com',
                description: 'Enterprise cloud platform',
                location: 'Paris, France',
                ticker: 'ACME',
                linkedin: { handle: 'company/acme-corp' },
                metrics: { employeesCount: 2400, employees: '1K-5K' },
                tech: ['sap', 'salesforce', 'kubernetes', 'openai'],
                tags: ['cloud', 'ai']
              }
            }
          }
        }
      }
      if (provider === 'ploid' && endpoint === '/linkedin/search') {
        return {
          ok: true,
          status: 200,
          costUsd: 0.01,
          output: { data: { items: [{ profileUrl: 'https://www.linkedin.com/in/alice-martin' }] } }
        }
      }
      if (provider === 'ploid' && endpoint === '/linkedin/profile') {
        return {
          ok: true,
          status: 200,
          costUsd: 0.01,
          output: {
            data: {
              fullName: 'Alice Martin',
              headline: 'VP Engineering at Acme Corp | Cloud & AI',
              location: 'Paris, France',
              profileUrl: 'https://www.linkedin.com/in/alice-martin',
              followerCount: 5400,
              currentPosition: {
                title: 'VP Engineering',
                companyName: 'Acme Corp',
                seniority: 'VP',
                department: 'Engineering',
                startsAt: 'Jan 2023',
                current: true
              },
              positions: [
                { title: 'VP Engineering', companyName: 'Acme Corp', current: true },
                {
                  title: 'Director of Cloud',
                  companyName: 'Beta Tech',
                  startsAt: '2019',
                  endsAt: '2022',
                  current: false
                }
              ],
              education: [{ school: 'Ecole Polytechnique', degree: 'MSc' }]
            }
          }
        }
      }
      if (provider === 'litescrape' && endpoint === '/linkedin/company') {
        return {
          ok: true,
          status: 200,
          costUsd: 0.00015,
          output: {
            name: 'Acme Corp',
            industry: 'Software Development',
            tagline: 'Cloud built for scale',
            employee_count: 2450,
            followers: 42000,
            headquarters: 'Paris, France',
            url: 'https://www.linkedin.com/company/acme-corp',
            specialties: ['Cloud', 'Data']
          }
        }
      }
      if (provider === 'litescrape' && endpoint === '/linkedin/company-posts') {
        return {
          ok: true,
          status: 200,
          costUsd: 0.00015,
          output: {
            posts: [
              {
                text: 'Launching our new European AI governance center in Q4.',
                url: 'https://www.linkedin.com/feed/update/1',
                published_at: '2026-12-01',
                reactions: 184
              }
            ]
          }
        }
      }
      return { ok: false, status: 404, output: null, costUsd: 0 }
    }) as MonidClient['run']
  }
}

describe('createMonidPrepService', () => {
  it('cascades Hunter -> Ploid search -> Ploid profile + Litescrape company and caches repeats at $0', async () => {
    const client = makeMockClient()
    let now = 1_700_000_000_000
    const service = createMonidPrepService({ client, now: () => now })

    const first = await service.enrichMeeting({
      subject: 'Acme Discovery Call',
      attendees: [{ name: 'Alice Martin', email: 'alice@acme.com' }],
      includePosts: false
    })

    expect(first.ok).toBe(true)
    expect(first.people).toHaveLength(1)
    expect(first.people[0]?.headline).toBe('VP Engineering at Acme Corp | Cloud & AI')
    expect(first.people[0]?.linkedinUrl).toBe('https://www.linkedin.com/in/alice-martin')
    expect(first.people[0]?.pastRoles[0]).toEqual({
      title: 'Director of Cloud',
      company: 'Beta Tech',
      period: '2019 to 2022'
    })
    expect(first.company?.name).toBe('Acme Corp')
    expect(first.company?.techStack).toEqual(['sap', 'salesforce', 'kubernetes', 'openai'])
    expect(first.company?.recentPosts[0]?.text).toContain('European AI governance center')
    expect(first.estimatedCostUsd).toBeCloseTo(0.0252, 4)

    // Repeat call within 24h hits cache and costs $0.
    now += 60_000
    const second = await service.enrichMeeting({
      subject: 'Acme Follow-up',
      attendees: [{ name: 'Alice Martin', email: 'alice@acme.com' }],
      includePosts: false
    })
    expect(second.ok).toBe(true)
    expect(second.estimatedCostUsd).toBe(0)
    expect(second.people[0]?.cached).toBe(true)
  })

  it('caps attendee enrichment to 3 people per meeting to bound spend', async () => {
    const client = makeMockClient()
    const service = createMonidPrepService({ client })
    const res = await service.enrichMeeting({
      subject: 'Large SteerCo',
      attendees: [
        { name: 'One', linkedinUrl: 'https://www.linkedin.com/in/one' },
        { name: 'Two', linkedinUrl: 'https://www.linkedin.com/in/two' },
        { name: 'Three', linkedinUrl: 'https://www.linkedin.com/in/three' },
        { name: 'Four', linkedinUrl: 'https://www.linkedin.com/in/four' }
      ],
      includePosts: false
    })
    expect(res.people).toHaveLength(3)
  })
})
