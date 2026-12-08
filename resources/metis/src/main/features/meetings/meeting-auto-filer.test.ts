import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AutoFilingRule } from '@shared/meeting-workflows'
import { createAutoFilingRuleStore, resolveAutoFiling } from './meeting-auto-filer'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('meeting-auto-filer', () => {
  it('enforces strict person > company > series > title precedence', () => {
    const rules: AutoFilingRule[] = [
      {
        id: 'r-title',
        matchType: 'title',
        pattern: 'steerco',
        targetFolder: 'Governance/SteerCo',
        tags: ['steerco'],
        enabled: true
      },
      {
        id: 'r-series',
        matchType: 'series',
        pattern: 'weekly sync',
        targetFolder: 'Series/Weekly',
        tags: ['weekly'],
        enabled: true
      },
      {
        id: 'r-company',
        matchType: 'company',
        pattern: 'acme.com',
        targetFolder: 'Clients/Acme',
        tags: ['client', 'acme'],
        enabled: true
      },
      {
        id: 'r-person',
        matchType: 'person',
        pattern: 'claire.dupont@acme.com',
        targetFolder: 'Exec/Claire',
        tags: ['exec'],
        enabled: true
      }
    ]

    const ctx = {
      title: 'Acme SteerCo',
      attendees: ['claire.dupont@acme.com', 'tony@amaris.com'],
      companies: ['Acme Corp'],
      seriesName: 'Acme Weekly Sync'
    }

    // Person wins when all four match
    expect(resolveAutoFiling(ctx, rules)).toMatchObject({
      matched: true,
      targetFolder: 'Exec/Claire',
      tags: ['exec']
    })

    // Company wins when person rule is disabled
    const noPerson = rules.map((r) => (r.id === 'r-person' ? { ...r, enabled: false } : r))
    expect(resolveAutoFiling(ctx, noPerson)).toMatchObject({
      matched: true,
      targetFolder: 'Clients/Acme',
      tags: ['client', 'acme']
    })

    // Series wins when person & company are absent
    const seriesAndTitle = rules.filter((r) => r.matchType === 'series' || r.matchType === 'title')
    expect(resolveAutoFiling(ctx, seriesAndTitle)).toMatchObject({
      matched: true,
      targetFolder: 'Series/Weekly'
    })

    // Title wins when only title rule matches
    expect(resolveAutoFiling(ctx, [rules[0]])).toMatchObject({
      matched: true,
      targetFolder: 'Governance/SteerCo'
    })
  })

  it('persists rules asynchronously via fs/promises', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'metis-autofiler-'))
    tempDirs.push(dir)
    const store = createAutoFilingRuleStore(join(dir, 'rules.json'))

    const saved = await store.save({
      matchType: 'company',
      pattern: 'mantu.com',
      targetFolder: 'Internal/Mantu',
      tags: ['internal'],
      enabled: true
    })

    const resolved = await store.resolve({
      title: 'AI Guild',
      attendees: ['alex@mantu.com'],
      companies: []
    })
    expect(resolved.matched).toBe(true)
    expect(resolved.targetFolder).toBe('Internal/Mantu')

    expect(await store.remove(saved.id)).toBe(true)
    expect(await store.list()).toEqual([])
  })
})
