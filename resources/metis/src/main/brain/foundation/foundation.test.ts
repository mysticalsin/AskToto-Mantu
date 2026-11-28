import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import type { Settings } from '@shared/ipc'
import { healthStatusLine } from '@shared/brain-structure'
import { buildBrainContext } from '../context'
import { legacyConceptKind } from './legacy-map'
import { decisionFileName, meetingFileName, slugifyConcept } from './slug'
import { writeMeeting, writePerson } from './writer'
import { queryBrain } from './reader'
import { migrateBrain, planMigration, restoreBrain } from './migrate'
import { checkBrainHealth } from './health'
import { createCompanyBrain, previewCompanyShare, shareToCompanyBrain } from './company'
import { runBrainStructureCli } from './cli'
import { runListenFoundationHook, setListenFoundationHook } from './listen-hook'

vi.mock('electron')

const roots: string[] = []

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'brain-structure-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  setListenFoundationHook(null)
  await Promise.all(
    roots.splice(0).map(async (root) => {
      const base = root.split('/').pop() ?? ''
      const parent = join(root, '..')
      const names = await readdir(parent).catch(() => [] as string[])
      await Promise.all(
        names
          .filter((name) => name.startsWith(`${base}.backup-`))
          .map((name) => rm(join(parent, name), { recursive: true, force: true }))
      )
      await rm(root, { recursive: true, force: true })
    })
  )
})

const text = (root: string, rel: string) => readFile(join(root, rel), 'utf8')

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

describe('slug rules and legacy mapping', () => {
  it('slugifies names and date prefixes', () => {
    expect(slugifyConcept('Ada Quarry')).toBe('ada-quarry')
    expect(slugifyConcept('Adèle')).toBe('adele')
    expect(slugifyConcept('  Hello---World!! ')).toBe('hello-world')
    expect(meetingFileName('2026-04-02', 'Harbor Sync')).toBe('2026-04-02-harbor-sync.md')
    expect(decisionFileName('2026-04-02', 'Send the recap')).toBe('2026-04-send-the-recap.md')
    expect(meetingFileName('2026-04-02', 'Harbor Sync')).not.toMatch(/[A-Z ]/)
  })

  it('maps every current brain file kind onto a foundation type', () => {
    expect(legacyConceptKind('entities/person/ada-quarry.json').type).toBe('person')
    expect(legacyConceptKind('entities/account/example-harbor.json').type).toBe('organization')
    expect(legacyConceptKind('entities/deal/harbor-bid.json').type).toBe('project')
    expect(legacyConceptKind('meetings/harbor-sync.json').type).toBe('meeting')
    expect(legacyConceptKind('index.json').type).toBe('engine')
    expect(legacyConceptKind('graph.json').type).toBe('engine')
    expect(legacyConceptKind('corrections.json').type).toBe('engine')
    expect(legacyConceptKind('forgotten.json').type).toBe('engine')
    expect(legacyConceptKind('human-marks.json').type).toBe('engine')
    expect(legacyConceptKind('deal-decisions.json').type).toBe('engine')
    expect(legacyConceptKind('second-pass.json').type).toBe('engine')
    expect(legacyConceptKind('consolidate-state.json').type).toBe('engine')
    expect(legacyConceptKind('keep.bin').type).toBe('unknown')
    expect(legacyConceptKind('people/ada-quarry.md').type).toBe('person')
    expect(legacyConceptKind('accounts/example-harbor.md').folder).toBe('organizations')
    expect(legacyConceptKind('deals/harbor-bid.md').folder).toBe('projects')
  })
})

describe('new writes', () => {
  it('writes a meeting page, links, backlinks, indexes and the log', async () => {
    const root = await tempRoot()
    const wrote = await writeMeeting(root, {
      title: 'Harbor sync',
      date: '2026-04-02',
      summary: 'Agreed to send the recap.',
      people: [{ name: 'Ada Quarry' }],
      organization: { name: 'Example Harbor' },
      project: { name: 'Harbor Bid' },
      decisions: [{ title: 'Send the recap', date: '2026-04-02', who: 'Ada Quarry', why: 'The room asked' }],
      now: '2026-04-02T15:00:00.000Z'
    })
    expect(wrote.ok).toBe(true)
    const meeting = await text(root, 'meetings/2026-04-02-harbor-sync.md')
    expect(meeting).toMatch(/type:\s*"meeting"/)
    expect(meeting).toContain('../people/ada-quarry.md')
    expect(meeting).toContain('../organizations/example-harbor.md')
    expect(meeting).toContain('../projects/harbor-bid.md')
    expect(meeting).toContain('../decisions/2026-04-send-the-recap.md')
    expect(meeting).not.toContain('\\')
    const person = await text(root, 'people/ada-quarry.md')
    expect(person).toMatch(/type:\s*"person"/)
    expect(person).toContain('../meetings/2026-04-02-harbor-sync.md')
    expect(person).toContain('../decisions/2026-04-send-the-recap.md')
    expect(person).toContain('## Meetings')
    expect(person).toContain('## Decisions')
    const peopleIndex = await text(root, 'people/index.md')
    expect(peopleIndex).toContain('Ada Quarry')
    const rootIndex = await text(root, 'index.md')
    expect(rootIndex).toContain('People')
    expect(rootIndex).toMatch(/1/)
    const log = await text(root, 'log.md')
    expect(log).toContain('2026-04-02T15:00:00.000Z')
    expect(log).toContain('meetings/2026-04-02-harbor-sync.md')
    await writeMeeting(root, {
      title: 'Harbor sync',
      date: '2026-04-02',
      summary: 'Agreed to send the recap.',
      people: [{ name: 'Ada Quarry' }],
      now: '2026-04-02T15:01:00.000Z'
    })
    const again = await text(root, 'people/ada-quarry.md')
    expect(again.split('../meetings/2026-04-02-harbor-sync.md').length - 1).toBe(1)
  })

  it('flags confidential notes as reference only unless the user stores them', async () => {
    const root = await tempRoot()
    const secret = 'SENTINEL-BOARD-FIGURE'
    const flagged = await writeMeeting(root, {
      title: 'Board review',
      date: '2026-04-02',
      summary: `The board noted ${secret}.`,
      people: [{ name: 'Ada Quarry' }],
      now: '2026-04-02T15:00:00.000Z'
    })
    expect(flagged.ok).toBe(true)
    const md = await text(root, 'meetings/2026-04-02-board-review.md')
    expect(md).toMatch(/confidential:\s*"true"/)
    expect(md).not.toContain(secret)
    expect(await text(root, 'log.md')).not.toContain(secret)
    expect(await text(root, 'index.md')).not.toContain(secret)
    const stored = await writeMeeting(root, {
      title: 'Board review stored',
      date: '2026-04-03',
      summary: `The board noted ${secret}.`,
      people: [{ name: 'Ada Quarry' }],
      confidential: true,
      storeConfidential: true,
      now: '2026-04-03T15:00:00.000Z'
    })
    expect(stored.ok).toBe(true)
    expect(await text(root, 'meetings/2026-04-03-board-review-stored.md')).toContain(secret)
  })

  it('refuses health, private life and third-party opinions', async () => {
    const root = await tempRoot()
    for (const summary of [
      'Notes about their private life at home.',
      'A diagnosis was mentioned in passing.',
      'An opinion about Ada: they are difficult.'
    ]) {
      const result = await writeMeeting(root, {
        title: 'Skipped',
        date: '2026-04-02',
        summary,
        people: [{ name: 'Ada Quarry' }],
        now: '2026-04-02T15:00:00.000Z'
      })
      expect(result.ok).toBe(false)
    }
    expect(await exists(join(root, 'meetings'))).toBe(false)
  })

  it('rejects an empty title and a bad date', async () => {
    const root = await tempRoot()
    expect((await writeMeeting(root, { title: '   ', date: '2026-04-02', summary: 'x', people: [] })).ok).toBe(false)
    expect(
      (await writeMeeting(root, { title: 'Sync', date: 'April', summary: 'x', people: [{ name: 'Ada Quarry' }] })).ok
    ).toBe(false)
  })

  it('sorts indexes and keeps only the last ten log lines on the root index', async () => {
    const root = await tempRoot()
    await writePerson(root, { name: 'Bea Shore', description: 'Harbor finance', now: '2026-04-02T15:00:00.000Z' })
    await writePerson(root, { name: 'Ada Quarry', description: 'Harbor lead', now: '2026-04-02T15:01:00.000Z' })
    const people = await text(root, 'people/index.md')
    expect(people.indexOf('Ada Quarry')).toBeLessThan(people.indexOf('Bea Shore'))
    expect(people).toContain('Harbor lead')
    for (let n = 0; n < 12; n++) {
      const day = String(n + 1).padStart(2, '0')
      await writeMeeting(root, {
        title: `Sync ${n}`,
        date: `2026-03-${day}`,
        summary: 'A short note.',
        people: [{ name: 'Ada Quarry' }],
        now: `2026-03-${day}T12:00:00.000Z`
      })
    }
    const index = await text(root, 'index.md')
    const recent = index.slice(index.indexOf('Recent log'))
    expect(recent).toContain('2026-03-12T12:00:00.000Z')
    expect(recent).not.toContain('2026-03-01T12:00:00.000Z')
    const meetings = await text(root, 'meetings/index.md')
    expect(meetings.indexOf('Sync 11')).toBeLessThan(meetings.indexOf('Sync 0'))
  })

  it('writes two people at once without dropping either', async () => {
    const root = await tempRoot()
    await Promise.all([
      writePerson(root, { name: 'Ada Quarry', now: '2026-04-02T15:00:00.000Z' }),
      writePerson(root, { name: 'Bea Shore', now: '2026-04-02T15:00:01.000Z' })
    ])
    expect(await exists(join(root, 'people/ada-quarry.md'))).toBe(true)
    expect(await exists(join(root, 'people/bea-shore.md'))).toBe(true)
    const index = await text(root, 'people/index.md')
    expect(index).toContain('Ada Quarry')
    expect(index).toContain('Bea Shore')
  })
})

describe('migration', () => {
  async function legacyFixture(root: string): Promise<void> {
    await mkdir(join(root, 'entities/person'), { recursive: true })
    await mkdir(join(root, 'notes'), { recursive: true })
    const person = {
      name: 'Ada Quarry',
      date: '2026-04-02',
      commitments: [{ text: 'Send the recap', by: 'Ada Quarry', date: '2026-04-02' }]
    }
    await writeFile(join(root, 'entities/person/ada-quarry.json'), JSON.stringify(person))
    await writeFile(join(root, 'index.json'), '{"schema_version":2}')
    await writeFile(join(root, 'keep.bin'), 'leave-me')
    await writeFile(
      join(root, 'notes/see.md'),
      '---\ntype: "topic"\ntitle: "See"\n---\n\nSee [Ada](../entities/person/ada-quarry.json).\n'
    )
  }

  it('dry-run lists moves and the cli does not touch files', async () => {
    const root = await tempRoot()
    await legacyFixture(root)
    const before = await stat(join(root, 'entities/person/ada-quarry.json'))
    const plan = await planMigration(root)
    expect(plan.projections.some((move) => move.to === 'people/ada-quarry.md')).toBe(true)
    expect(plan.moves.some((move) => move.to === 'topics/see.md')).toBe(true)
    expect(plan.kept.some((item) => item.path === 'entities/person/ada-quarry.json')).toBe(true)
    expect(plan.kept.some((item) => item.path === 'keep.bin')).toBe(true)
    expect(plan.kept.some((item) => item.path === 'index.json')).toBe(true)
    const cli = await runBrainStructureCli(['brain', 'migrate', '--dry-run'], root)
    expect(cli.code).toBe(0)
    expect(cli.stdout).toContain('people/ada-quarry.md')
    const after = await stat(join(root, 'entities/person/ada-quarry.json'))
    expect(after.mtimeMs).toBe(before.mtimeMs)
    expect(await exists(join(root, 'people/ada-quarry.md'))).toBe(false)
    const base = root.split('/').pop() ?? ''
    const names = await readdir(join(root, '..'))
    expect(names.some((name) => name.startsWith(`${base}.backup-`))).toBe(false)
  })

  it('moves files, keeps bytes, rewrites links, and a second run changes nothing', async () => {
    const root = await tempRoot()
    await legacyFixture(root)
    const original = await readFile(join(root, 'entities/person/ada-quarry.json'))
    const first = await migrateBrain(root, { now: () => new Date('2026-04-02T15:04:05.000Z') })
    expect(first.ok).toBe(true)
    expect(first.backup).toBeTruthy()
    expect(Buffer.compare(await readFile(join(root, 'entities/person/ada-quarry.json')), original)).toBe(0)
    expect(await exists(join(root, 'people/ada-quarry.md'))).toBe(true)
    expect(await text(root, 'people/ada-quarry.md')).toContain('Ada Quarry')
    expect(await text(root, 'people/ada-quarry.md')).toContain('Send the recap')
    expect(await text(root, 'topics/see.md')).toContain('../people/ada-quarry.md')
    expect(await text(root, 'topics/see.md')).not.toContain('entities/person/ada-quarry.json')
    expect(await text(root, 'keep.bin')).toBe('leave-me')
    const stamp = (await stat(join(root, 'people/ada-quarry.md'))).mtimeMs
    const second = await migrateBrain(root, { now: () => new Date('2026-05-01T00:00:00.000Z') })
    expect(second.ok).toBe(true)
    expect(second.changed).toBe(0)
    expect((await stat(join(root, 'people/ada-quarry.md'))).mtimeMs).toBe(stamp)
    const base = root.split('/').pop() ?? ''
    const backups = (await readdir(join(root, '..'))).filter((name) => name.startsWith(`${base}.backup-`))
    expect(backups).toHaveLength(1)
  })

  it('restores original bytes from the map', async () => {
    const root = await tempRoot()
    await legacyFixture(root)
    const original = await readFile(join(root, 'entities/person/ada-quarry.json'))
    await migrateBrain(root, { now: () => new Date('2026-04-02T15:04:05.000Z') })
    const restored = await restoreBrain(root)
    expect(restored.ok).toBe(true)
    expect(Buffer.compare(await readFile(join(root, 'entities/person/ada-quarry.json')), original)).toBe(0)
    const again = await restoreBrain(root)
    expect(again.ok).toBe(true)
    expect(Buffer.compare(await readFile(join(root, 'entities/person/ada-quarry.json')), original)).toBe(0)
  })

  it('resumes after an interrupt and does not take a second backup', async () => {
    const root = await tempRoot()
    await legacyFixture(root)
    await mkdir(join(root, 'entities/account'), { recursive: true })
    await writeFile(join(root, 'entities/account/example-harbor.json'), JSON.stringify({ name: 'Example Harbor' }))
    const interrupted = await migrateBrain(root, {
      now: () => new Date('2026-04-02T15:04:05.000Z'),
      batchSize: 1,
      synced: true,
      afterBatch: async (done) => {
        if (done === 1) throw new Error('interrupt')
      }
    })
    expect(interrupted.ok).toBe(false)
    const done = await migrateBrain(root, {
      now: () => new Date('2026-04-02T16:00:00.000Z'),
      batchSize: 1,
      synced: true
    })
    expect(done.ok).toBe(true)
    expect(await exists(join(root, 'people/ada-quarry.md'))).toBe(true)
    expect(await exists(join(root, 'organizations/example-harbor.md'))).toBe(true)
    const base = root.split('/').pop() ?? ''
    const backups = (await readdir(join(root, '..'))).filter((name) => name.startsWith(`${base}.backup-`))
    expect(backups).toHaveLength(1)
  })

  it('stops on a sync conflict and aborts when disk space is short', async () => {
    const root = await tempRoot()
    await legacyFixture(root)
    await mkdir(join(root, 'entities/account'), { recursive: true })
    await writeFile(join(root, 'entities/account/example-harbor.json'), JSON.stringify({ name: 'Example Harbor' }))
    const conflict = await migrateBrain(root, {
      now: () => new Date('2026-04-02T15:04:05.000Z'),
      batchSize: 1,
      synced: true,
      afterBatch: async () => {
        await mkdir(join(root, 'people'), { recursive: true })
        await writeFile(join(root, 'people/ada-conflict.md'), 'sync copy')
      }
    })
    expect(conflict.ok).toBe(false)
    expect(conflict.error).toBe('conflict')
    const tight = await tempRoot()
    await legacyFixture(tight)
    const disk = await migrateBrain(tight, { freeBytes: async () => 0 })
    expect(disk.ok).toBe(false)
    expect(disk.error).toBe('disk-space')
    expect(await exists(join(tight, 'entities/person/ada-quarry.json'))).toBe(true)
    const names = await readdir(join(tight, '..'))
    expect(names.some((name) => name.startsWith(`${tight.split('/').pop()}.backup-`))).toBe(false)
  })
})

describe('readers on old and new layouts', () => {
  it('reads a legacy json person and a markdown person, preferring the page', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'entities/person'), { recursive: true })
    await writeFile(join(root, 'entities/person/ada-quarry.json'), JSON.stringify({ name: 'Ada Quarry' }))
    const legacy = await queryBrain(root, 'Ada Quarry')
    const legacyHit = legacy.some(
      (hit) => hit.origin === 'personal' && hit.layout === 'legacy' && hit.title === 'Ada Quarry'
    )
    expect(legacyHit).toBe(true)
    await writePerson(root, { name: 'Ada Quarry', description: 'Harbor lead', now: '2026-04-02T15:00:00.000Z' })
    const both = await queryBrain(root, 'Ada Quarry')
    const personal = both.filter((hit) => hit.title === 'Ada Quarry' && hit.origin === 'personal')
    expect(personal).toHaveLength(1)
    expect(personal[0]?.layout).toBe('foundation')
  })

  it('lets Ask see a markdown-only brain', async () => {
    const folder = await tempRoot()
    const root = join(folder, '.brain')
    await writePerson(root, { name: 'Ada Quarry', description: 'Harbor lead', now: '2026-04-02T15:00:00.000Z' })
    const settings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
    const result = await buildBrainContext(settings, 'What do we know about Ada Quarry?')
    expect(result.matched).toBe(true)
    expect(result.block).toContain('Ada Quarry')
    expect(result.block).toContain('Harbor lead')
  })

  it('returns nothing for an empty or nonsense query', async () => {
    const root = await tempRoot()
    expect(await queryBrain(root, '')).toEqual([])
    expect(await queryBrain(root, '   ')).toEqual([])
  })
})

describe('brain health', () => {
  it('reports each rule on a messy fixture and applies only safe fixes', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'people'), { recursive: true })
    await mkdir(join(root, 'topics'), { recursive: true })
    await mkdir(join(root, 'meetings/2026-04-02-orphan'), { recursive: true })
    await writeFile(join(root, 'people/ada-quarry.md'), '# Ada Quarry\n\nHarbor lead\n')
    await writeFile(
      join(root, 'people/ada-quarry-2.md'),
      '---\ntype: "person"\ntitle: "Ada Quarry"\n---\n\nSame person\n'
    )
    await writeFile(
      join(root, 'people/ada-q.md'),
      '---\ntype: "person"\ntitle: "Ada Q"\naliases: "Ada Quarry"\n---\n\nMaybe the same\n'
    )
    await writeFile(
      join(root, 'topics/placed-wrong.md'),
      '---\ntype: "person"\ntitle: "Wrong folder"\n---\n\nNo\n'
    )
    await writeFile(join(root, 'people/Bad Name.md'), '---\ntype: "person"\ntitle: "Bad Name"\n---\n\nNo\n')
    await writeFile(
      join(root, 'meetings/2026-04-02-orphan.md'),
      '---\ntype: "meeting"\ntitle: "Orphan"\ntimestamp: "2026-04-02T00:00:00.000Z"\n---\n\nNo person\n'
    )
    const broken = [
      '---',
      'type: "meeting"',
      'title: "Note"',
      'timestamp: "2026-04-01T00:00:00.000Z"',
      '---',
      '',
      'See [gone](../people/missing.md).',
      ''
    ].join('\n')
    await writeFile(join(root, 'meetings/note.md'), broken)
    await writeFile(join(root, 'scratch.txt'), 'loose')
    const long = 'T'.repeat(800)
    const longPage = [
      '---',
      'type: "meeting"',
      'title: "Long"',
      'timestamp: "2026-04-03T00:00:00.000Z"',
      '---',
      '',
      '## Links',
      '- Person: [Ada](../people/ada-quarry.md)',
      '',
      '## Transcript',
      long,
      ''
    ].join('\n')
    await writeFile(join(root, 'meetings/2026-04-03-long.md'), longPage)
    const before = await checkBrainHealth(root, { fix: false })
    const rules = new Set(before.items.map((item) => item.rule))
    expect(rules.has('front-matter')).toBe(true)
    expect(rules.has('folder')).toBe(true)
    expect(rules.has('slug')).toBe(true)
    expect(rules.has('duplicate')).toBe(true)
    expect(rules.has('orphan')).toBe(true)
    expect(rules.has('backlink')).toBe(true)
    expect(rules.has('link')).toBe(true)
    expect(rules.has('index')).toBe(true)
    expect(rules.has('transcript')).toBe(true)
    expect(rules.has('outside')).toBe(true)
    expect(before.items.some((item) => item.path === 'index.json')).toBe(false)
    const line = healthStatusLine(before.items.length)
    expect(line).toBe(`${before.items.length} items need a look`)

    const after = await checkBrainHealth(root, { fix: true })
    const fixed = await text(root, 'people/ada-quarry.md')
    expect(fixed).toMatch(/type:\s*"person"/)
    expect(fixed).toContain('## Meetings')
    expect(await text(root, 'people/index.md')).toContain('Ada Quarry')
    expect(await exists(join(root, 'meetings/2026-04-03-long/transcript.md'))).toBe(true)
    expect(await text(root, 'meetings/2026-04-03-long.md')).not.toContain(long)
    expect(await exists(join(root, 'people/ada-q.md'))).toBe(true)
    expect(after.items.some((item) => item.rule === 'duplicate' && item.path.includes('ada-q'))).toBe(true)
    expect(await exists(join(root, 'topics/placed-wrong.md'))).toBe(true)
    expect(healthStatusLine(0)).toBe('Organized')
  })

  it('merges two pages whose titles normalize to one person', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'people'), { recursive: true })
    await mkdir(join(root, 'meetings'), { recursive: true })
    await writeFile(join(root, 'people/adele.md'), '---\ntype: "person"\ntitle: "Adele"\n---\n\nOne\n')
    await writeFile(join(root, 'people/adele-2.md'), '---\ntype: "person"\ntitle: "Adèle"\n---\n\nTwo\n')
    await writeFile(join(root, 'meetings/2026-04-02-sync.md'), 'See [Adèle](../people/adele-2.md).\n')
    const report = await checkBrainHealth(root, { fix: true })
    expect(report.items.some((item) => item.rule === 'duplicate' && item.path.includes('adele-2'))).toBe(false)
    expect(await exists(join(root, 'people/adele-2.md'))).toBe(false)
    expect(await text(root, 'meetings/2026-04-02-sync.md')).toContain('../people/adele.md')
    expect(await exists(join(root, '.metis/merged/people/adele-2.md'))).toBe(true)
  })
})

describe('company brain slot', () => {
  it('queries personal first, labels company hits, and shares only on an explicit call', async () => {
    const root = await tempRoot()
    await writePerson(root, { name: 'Bea Shore', description: 'Harbor finance', now: '2026-04-02T15:00:00.000Z' })
    const shares: string[] = []
    const company = createCompanyBrain({
      url: 'https://company.example.test/mcp',
      transport: {
        search: async () => [{ id: 'c1', type: 'person', title: 'Bea Shore', body: 'Company record.' }],
        share: async (page) => {
          shares.push(page.title)
          return { ok: true }
        }
      }
    })
    expect(createCompanyBrain({ url: null, transport: null }).connected()).toBe(false)
    expect(createCompanyBrain({ url: 'https://company.example.test/mcp', transport: null }).connected()).toBe(false)
    const hits = await queryBrain(root, 'Bea Shore', company)
    expect(hits.map((hit) => hit.origin)).toEqual(['personal', 'company'])
    expect(hits[1]?.sourceLabel).toContain('company.example.test')
    expect(shares).toEqual([])
    const transcript = previewCompanyShare({
      type: 'meeting',
      title: 'Sync',
      body: 'raw transcript text',
      confidential: false,
      transcript: true
    })
    expect(transcript.ok).toBe(false)
    const secret = previewCompanyShare({
      type: 'person',
      title: 'Bea Shore',
      body: 'hidden',
      confidential: true,
      transcript: false
    })
    expect(secret.ok).toBe(false)
    const preview = previewCompanyShare({
      type: 'person',
      title: 'Bea Shore',
      body: 'Harbor finance',
      confidential: false,
      transcript: false
    })
    expect(preview.ok).toBe(true)
    if (preview.ok) expect(preview.preview).toContain('Bea Shore')
    const shared = await shareToCompanyBrain(company, {
      type: 'person',
      title: 'Bea Shore',
      body: 'Harbor finance',
      confidential: false,
      transcript: false
    })
    expect(shared.ok).toBe(true)
    expect(shares).toEqual(['Bea Shore'])
    const refused = await shareToCompanyBrain(company, {
      type: 'meeting',
      title: 'Sync',
      body: 'raw',
      confidential: true,
      transcript: false
    })
    expect(refused.ok).toBe(false)
    expect(shares).toEqual(['Bea Shore'])
  })

  it('keeps personal hits when the company transport fails', async () => {
    const root = await tempRoot()
    await writePerson(root, { name: 'Ada Quarry', now: '2026-04-02T15:00:00.000Z' })
    const company = createCompanyBrain({
      url: 'https://company.example.test/mcp',
      transport: {
        search: async () => {
          throw new Error('timeout')
        },
        share: async () => ({ ok: true })
      }
    })
    const hits = await queryBrain(root, 'Ada')
    expect(hits.length).toBeGreaterThan(0)
    const withCompany = await queryBrain(root, 'Ada', company)
    expect(withCompany.some((hit) => hit.origin === 'personal')).toBe(true)
    expect(withCompany.some((hit) => hit.origin === 'company')).toBe(false)
  })
})

describe('listen hook', () => {
  it('runs the registered hook and swallows a failure', async () => {
    const seen: string[] = []
    setListenFoundationHook(async (_settings, input) => {
      seen.push(input.title)
    })
    await runListenFoundationHook({} as Settings, { title: 'Harbor sync', startedAt: 1, file: '2026-04-02-harbor.md' })
    expect(seen).toEqual(['Harbor sync'])
    setListenFoundationHook(async () => {
      throw new Error('disk')
    })
    await expect(
      runListenFoundationHook({} as Settings, { title: 'Harbor sync', startedAt: 1, file: 'x.md' })
    ).resolves.toBeUndefined()
  })
})

describe('Settings brain health', () => {
  it('shows one status line and Reorganize', () => {
    const src = readModuleSource(__dirname, '../../../renderer/src/features/settings/IntelligenceTab').text
    expect(src).toContain('aria-live="polite"')
    expect(src).toContain('Reorganize')
    expect(src).toContain('brainStructure')
    expect(src).toContain('Copies the folder before moving files.')
    const connections = src.slice(src.indexOf('title="Connections"'))
    expect(connections.startsWith('title="Connections"')).toBe(true)
    expect(connections).toContain('<CompanyKnowledgeRow />')
  })
})
