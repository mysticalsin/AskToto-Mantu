import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BUILT_IN_RECAP_TEMPLATES,
  createRecapTemplateStore,
  matchRecapTemplate
} from './recap-templates'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('recap-templates', () => {
  it('provides the 5 built-in templates and matches calendar titles accurately', () => {
    expect(BUILT_IN_RECAP_TEMPLATES.map((t) => t.name)).toEqual([
      'Topics',
      '1:1',
      'SteerCo',
      'RFP / Bid',
      'Discovery'
    ])

    expect(matchRecapTemplate('Weekly 1:1 Tony / Sarah').id).toBe('one-on-one')
    expect(matchRecapTemplate('Q4 Cloud SteerCo').id).toBe('steerco')
    expect(matchRecapTemplate('BNP Paribas RFP Pricing Review').id).toBe('rfp-bid')
    expect(matchRecapTemplate('Acme Corp Discovery Call').id).toBe('discovery')
    expect(matchRecapTemplate('Random Coffee Chat').id).toBe('topics')
  })

  it('persists custom templates asynchronously and lets custom keywords override built-ins', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'metis-recap-tpl-'))
    tempDirs.push(dir)
    const store = createRecapTemplateStore(join(dir, 'templates.json'))

    const initial = await store.list()
    expect(initial).toHaveLength(5)

    const created = await store.save({
      name: 'Arch Review',
      description: 'Client architecture review',
      sections: ['Context', 'Trade-Offs', 'Recommendation'],
      matchKeywords: ['architecture review', 'discovery']
    })
    expect(created.builtIn).toBe(false)

    // Custom template overrides equal-length keyword match over built-in Discovery
    const matched = await store.match('Cloud Discovery Session')
    expect(matched.id).toBe(created.id)

    // Cannot delete or overwrite built-ins
    expect(await store.remove('steerco')).toBe(false)
    await expect(
      store.save({
        id: 'topics',
        name: 'Override',
        description: '',
        sections: ['One'],
        matchKeywords: []
      })
    ).rejects.toThrow()

    // Reload from disk with a new store instance
    const reloaded = createRecapTemplateStore(join(dir, 'templates.json'))
    expect((await reloaded.list()).map((t) => t.name)).toContain('Arch Review')

    // Delete custom template cleanly
    expect(await reloaded.remove(created.id)).toBe(true)
    expect(await reloaded.list()).toHaveLength(5)
  })
})
