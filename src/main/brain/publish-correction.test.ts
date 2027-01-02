import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { AccountEntitySchema, DealEntitySchema, MeetingExtractionSchema, PersonEntitySchema } from '@shared/brain'
import { setDealOutcome, slugify, writeAccount, writeDeal, writeMeetingExtraction, writePerson } from './store'
import { mergeEntities, rejectCommitment, renameEntity, unmergeEntities } from './corrections'
import { settleCommitment } from './human-marks-apply'
import { publishAll, wikiDir } from './publish'
import { publishRecords, publishRenamed } from './publish-correction'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'

vi.mock('electron')

const MEETINGS = [
  { file: 'a.md', date: '2026-02-01', title: 'First call' },
  { file: 'b.md', date: '2026-02-02', title: 'Second call' }
]
const PROMISES = ['send the plan', 'book the room', 'share the deck']

describe('published pages follow a correction', () => {
  let folder: string
  let s: Settings

  const page = (rel: string): string => readFileSync(join(wikiDir(s), rel), 'utf8')
  const pages = (): string[] => [
    'index.md',
    ...['people', 'accounts', 'deals', 'meetings'].flatMap((dir) =>
      readdirSync(join(wikiDir(s), dir)).map((name) => `${dir}/${name}`)
    )
  ]
  const brokenLinks = (): string[] =>
    pages().flatMap((rel) =>
      [...page(rel).matchAll(/\]\(([^)]+\.md)\)/g)]
        .filter((m) => !existsSync(join(wikiDir(s), rel, '..', m[1])))
        .map((m) => `${rel} -> ${m[1]}`)
    )
  /** Pages holding the name anywhere but the alias line of a record's own page. */
  const pagesNaming = (name: string): string[] =>
    pages().filter((rel) =>
      page(rel)
        .split('\n')
        .some((line) => !line.startsWith('aliases:') && line.includes(name))
    )

  async function world(): Promise<void> {
    for (const m of MEETINGS) {
      writeFileSync(
        join(folder, m.file),
        ['---', 'type: meeting-transcript', `date: ${m.date}`, `title: "${m.title}"`, '---', ''].join('\n') +
          '\n## Notes & follow-ups\n\n## Overview\n\nTalked.\n\n## Full transcript\n\nMe: hello\n'
      )
    }
    const commitments = PROMISES.map((text) => ({ text, by: 'Quentin Vale', meeting: 'a.md', date: '2026-02-01' }))
    await writePerson(
      s,
      'quentin-vale',
      PersonEntitySchema.parse({ id: 'quentin-vale', name: 'Quentin Vale', meetings: [MEETINGS[0]], commitments })
    )
    await writePerson(s, 'q-vale', PersonEntitySchema.parse({ id: 'q-vale', name: 'Q Vale', meetings: [MEETINGS[1]] }))
    await writeAccount(s, 'acme', AccountEntitySchema.parse({ id: 'acme', name: 'Acme', meetings: MEETINGS }))
    await writeDeal(
      s,
      'acme-rollout',
      DealEntitySchema.parse({
        id: 'acme-rollout',
        name: 'Acme Rollout',
        account: 'Acme',
        meetings: MEETINGS,
        commitments
      })
    )
    for (const [m, person] of [
      [MEETINGS[0], 'Quentin Vale'],
      [MEETINGS[1], 'Q Vale']
    ] as const) {
      await writeMeetingExtraction(
        s,
        slugify(m.file),
        MeetingExtractionSchema.parse({
          title24: m.title,
          source_file: m.file,
          date: m.date,
          people: [{ name: person }],
          account: { name: 'Acme' },
          deal: { name: 'Acme Rollout' }
        })
      )
    }
    await publishAll(s)
  }

  beforeEach(async () => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-publish-correction-test-'))
    s = { meetingsFolder: folder, encryptTranscripts: false, publishBrainPages: true } as Settings
    await world()
  })
  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('leaves the old name on no page but as an alias, after a person and an account are renamed', async () => {
    expect((await renameEntity(s, { kind: 'person', id: 'quentin-vale', newName: 'Marlow Penn' })).ok).toBe(true)
    await publishRenamed(s, 'person', ['quentin-vale'])
    expect((await renameEntity(s, { kind: 'account', id: 'acme', newName: 'Borealis' })).ok).toBe(true)
    await publishRenamed(s, 'account', ['acme'])

    expect(pagesNaming('Quentin Vale')).toEqual([])
    expect(pagesNaming('[Acme](')).toEqual([])
    expect(page('meetings/a-md.md')).toContain('[Marlow Penn](../people/quentin-vale.md)')
    expect(page('meetings/a-md.md')).toContain('[Borealis](../accounts/acme.md)')
    expect(page('deals/acme-rollout.md')).toContain('Marlow Penn owes: send the plan')
    expect(page('index.md')).toContain('[Marlow Penn](people/quentin-vale.md)')
  })

  it('follows a renamed account to a person who belongs to it but never met it', async () => {
    const org = { value: 'Acme', source_file: 'c.md', date: '2026-02-03', state: 'extracted' }
    await writePerson(
      s,
      'ada-able',
      PersonEntitySchema.parse({
        id: 'ada-able',
        name: 'Ada Able',
        account: 'Acme',
        org_provenance: org,
        meetings: [{ file: 'c.md', date: '2026-02-03', title: 'Third call' }]
      })
    )
    await publishAll(s)
    expect(page('people/ada-able.md')).toContain('Acme')

    expect((await renameEntity(s, { kind: 'account', id: 'acme', newName: 'Borealis' })).ok).toBe(true)
    await publishRenamed(s, 'account', ['acme'])

    expect(page('people/ada-able.md')).toContain('Borealis')
    expect(page('people/ada-able.md')).not.toContain('Acme')
  })

  it('leaves no broken link after a merge, nor after its unmerge', async () => {
    const merged = await mergeEntities(s, { kind: 'person', fromId: 'q-vale', intoId: 'quentin-vale' })
    expect(merged.ok).toBe(true)
    await publishRenamed(s, 'person', ['quentin-vale', 'q-vale'])

    expect(existsSync(join(wikiDir(s), 'people', 'q-vale.md'))).toBe(false)
    expect(brokenLinks()).toEqual([])
    expect(page('meetings/b-md.md')).toContain('[Quentin Vale](../people/quentin-vale.md)')

    expect((await unmergeEntities(s, { targetSeq: merged.seq! })).ok).toBe(true)
    await publishRenamed(s, 'person', ['q-vale', 'quentin-vale'])

    expect(brokenLinks()).toEqual([])
    expect(page('meetings/b-md.md')).toContain('[Q Vale](../people/q-vale.md)')
  })

  it('lists a record once on a card when two said names lead to it', async () => {
    await mergeEntities(s, { kind: 'person', fromId: 'q-vale', intoId: 'quentin-vale' })
    await writeMeetingExtraction(
      s,
      'a-md',
      MeetingExtractionSchema.parse({
        title24: 'First call',
        source_file: 'a.md',
        date: '2026-02-01',
        people: [{ name: 'Quentin Vale' }, { name: 'Q Vale' }]
      })
    )
    await publishRenamed(s, 'person', ['quentin-vale'])

    expect(page('meetings/a-md.md').split('- [Quentin Vale](../people/quentin-vale.md)')).toHaveLength(2)
  })

  it('says so on the deal and person pages once promises are settled or rejected and the deal is won', async () => {
    expect((await settleCommitment(s, 'acme-rollout', 'send the plan', 'kept')).people).toEqual(['quentin-vale'])
    await settleCommitment(s, 'acme-rollout', 'book the room', 'broken')
    await rejectCommitment(s, { personSlug: 'quentin-vale', dealSlug: 'acme-rollout', text: 'share the deck' })
    await setDealOutcome(s, 'acme-rollout', 'won')
    await publishRecords(s, [
      ['deal', 'acme-rollout'],
      ['person', 'quentin-vale']
    ])

    for (const rel of ['deals/acme-rollout.md', 'people/quentin-vale.md']) {
      for (const text of PROMISES) expect(page(rel)).not.toContain(text)
    }
    expect(page('deals/acme-rollout.md')).toContain('| Outcome | won |')
  })
})
