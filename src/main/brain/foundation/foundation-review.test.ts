import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { Settings } from '@shared/ipc'
import { readModuleSource } from '../../../test-helpers/module-source'
import { installCompanyBrain, createCompanyBrain } from './company'
import { checkBrainHealth } from './health'
import { commitFileCopy, moveFile } from './io'
import { migrateBrain, restoreBrain } from './migrate'
import { queryBrain } from './reader'
import { writeMeeting } from './writer'
import { registerBrainStructureIpc } from '../../ipc/brain-structure-ipc'

const roots: string[] = []

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'brain-review-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  installCompanyBrain(null)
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
const bytes = (root: string, rel: string) => readFile(join(root, rel))

function frontBlock(value: string): string {
  const match = value.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  return match?.[1] ?? ''
}

const RICH = [
  '---',
  'type: "person"',
  'title: "Nia Vale"',
  'tags:',
  '  - harbor',
  '  - bid',
  'custom-key: keep-me',
  'note: |',
  '  first line',
  '  second line',
  '# a comment',
  '---',
  '',
  '# Nia Vale',
  '',
  'Harbor lead',
  ''
].join('\n')

describe('migration collisions', () => {
  it('finishes when the target names already exist', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'accounts'), { recursive: true })
    await mkdir(join(root, 'organizations'), { recursive: true })
    await mkdir(join(root, 'notes'), { recursive: true })
    await mkdir(join(root, 'topics'), { recursive: true })
    await writeFile(join(root, 'accounts/x.md'), 'ACCT\n')
    await writeFile(join(root, 'organizations/x.md'), 'ORG\n')
    await writeFile(join(root, 'notes/a.md'), 'NOTE\n')
    await writeFile(join(root, 'topics/a.md'), 'TOPIC\n')
    const result = await migrateBrain(root, { now: () => new Date('2026-04-02T15:04:05.000Z') })
    expect(result.ok).toBe(true)
    expect(await text(root, 'organizations/x.md')).toContain('ORG')
    expect(await text(root, 'organizations/x.md')).not.toContain('ACCT')
    expect(await text(root, 'organizations/x-2.md')).toContain('ACCT')
    expect(await text(root, 'topics/a.md')).toContain('TOPIC')
    expect(await text(root, 'topics/a.md')).not.toContain('NOTE')
    expect(await text(root, 'topics/a-2.md')).toContain('NOTE')
    const again = await migrateBrain(root, { now: () => new Date('2026-05-01T00:00:00.000Z') })
    expect(again.ok).toBe(true)
    expect(again.changed).toBe(0)
    let third = true
    try {
      await text(root, 'organizations/x-3.md')
    } catch {
      third = false
    }
    expect(third).toBe(false)
  })

  it('resumes a copy that already landed and retargets a real collision', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await mkdir(join(root, 'topics'), { recursive: true })
    const same = Buffer.from([0x61, 0xff, 0x0a])
    await writeFile(join(root, 'notes/landed.md'), same)
    await writeFile(join(root, 'topics/landed.md'), same)
    await writeFile(join(root, 'notes/other.md'), 'OTHER\n')
    await writeFile(join(root, 'topics/other.md'), 'KEPT\n')
    const map = {
      completed: false,
      backup: '',
      backupFiles: 0,
      backupBytes: 0,
      moves: [
        { from: 'notes/landed.md', to: 'topics/landed.md', convert: false, done: false },
        { from: 'notes/other.md', to: 'topics/other.md', convert: false, done: false }
      ],
      projections: []
    }
    await mkdir(join(root, '.metis'), { recursive: true })
    await writeFile(join(root, '.metis/migration-map.json'), `${JSON.stringify(map)}\n`)
    const result = await migrateBrain(root, { now: () => new Date('2026-04-02T15:04:05.000Z') })
    expect(result.ok).toBe(true)
    expect(Buffer.compare(await bytes(root, 'topics/landed.md'), same)).toBe(0)
    let landedLeft = true
    try {
      await bytes(root, 'notes/landed.md')
    } catch {
      landedLeft = false
    }
    expect(landedLeft).toBe(false)
    expect(await text(root, 'topics/other.md')).toContain('KEPT')
    expect(await text(root, 'topics/other.md')).not.toContain('OTHER')
    expect(await text(root, 'topics/other-2.md')).toContain('OTHER')
  })
})

describe('move does not overwrite', () => {
  it('keeps the source when a copy is staged and then the process stops', async () => {
    const root = await tempRoot()
    const from = join(root, 'source.md')
    const to = join(root, 'dest.md')
    const buf = Buffer.from([0x61, 0xff, 0x0a])
    await writeFile(from, buf)
    const crashed = commitFileCopy(from, to, () => {
      throw new Error('crash')
    })
    await expect(crashed).rejects.toThrow('crash')
    expect(Buffer.compare(await readFile(from), buf)).toBe(0)
    let landed = true
    try {
      await readFile(to)
    } catch {
      landed = false
    }
    expect(landed).toBe(false)
    await moveFile(from, to)
    expect(Buffer.compare(await readFile(to), buf)).toBe(0)
    let partial = true
    try {
      await readFile(`${to}.partial`)
    } catch {
      partial = false
    }
    expect(partial).toBe(false)
    const staged = (await readdir(root)).filter((name) => name.startsWith('.metis-stage-'))
    expect(staged).toEqual([])
    let sourceLeft = true
    try {
      await readFile(from)
    } catch {
      sourceLeft = false
    }
    expect(sourceLeft).toBe(false)
  })

  it('does not replace a neighbour that only shares the staging suffix', async () => {
    const root = await tempRoot()
    const from = join(root, 'source.md')
    const to = join(root, 'dest.md')
    const partial = `${to}.partial`
    await writeFile(from, 'source\n')
    await writeFile(partial, 'USER-PARTIAL\n')
    await moveFile(from, to)
    expect(await readFile(to, 'utf8')).toBe('source\n')
    expect(await readFile(partial, 'utf8')).toBe('USER-PARTIAL\n')
    let sourceLeft = true
    try {
      await readFile(from)
    } catch {
      sourceLeft = false
    }
    expect(sourceLeft).toBe(false)
  })

  it('leaves both files when the destination differs', async () => {
    const root = await tempRoot()
    const from = join(root, 'source.md')
    const to = join(root, 'dest.md')
    await writeFile(from, 'source\n')
    await writeFile(to, 'keep\n')
    await expect(moveFile(from, to)).rejects.toThrow(/exists/)
    expect(await readFile(to, 'utf8')).toBe('keep\n')
    expect(await readFile(from, 'utf8')).toBe('source\n')
  })
})

describe('front matter stays byte for byte', () => {
  it('keeps a hand-written block through a backlink upsert', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'people'), { recursive: true })
    await writeFile(join(root, 'people/nia-vale.md'), RICH)
    const wrote = await writeMeeting(root, {
      title: 'Cedar sync',
      date: '2026-04-02',
      summary: 'Agreed the next step.',
      people: [{ name: 'Nia Vale' }],
      now: '2026-04-02T15:00:00.000Z'
    })
    expect(wrote.ok).toBe(true)
    const page = await text(root, 'people/nia-vale.md')
    expect(frontBlock(page)).toBe(frontBlock(RICH))
    expect(page).toContain('Cedar sync')
    expect(page.split('\n').filter((line) => line.trim() === '---')).toHaveLength(2)
  })

  it('inserts type inside an existing block and keeps the other lines', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'people'), { recursive: true })
    const original = [
      '---',
      'title: "Nia Vale"',
      'tags:',
      '  - harbor',
      'custom-key: keep-me',
      'note: |',
      '  first line',
      '  second line',
      '# a comment',
      '---',
      '',
      '# Nia Vale',
      ''
    ].join('\n')
    await writeFile(join(root, 'people/nia-vale.md'), original)
    await checkBrainHealth(root, { fix: true })
    const page = await text(root, 'people/nia-vale.md')
    const block = frontBlock(page)
    expect(block).toContain('type: "person"')
    expect(block).toContain('tags:\n  - harbor')
    expect(block).toContain('custom-key: keep-me')
    expect(block).toContain('note: |\n  first line\n  second line')
    expect(block).toContain('# a comment')
    expect(page.split('\n').filter((line) => line.trim() === '---')).toHaveLength(2)
    expect(page.slice(page.lastIndexOf('---'))).not.toContain('custom-key')
  })
})

describe('transcript split is crash safe', () => {
  const long = 'T'.repeat(800)

  function longPage(): string {
    return [
      '---',
      'type: "meeting"',
      'title: "Cedar sync"',
      'timestamp: "2026-04-03T00:00:00.000Z"',
      '---',
      '',
      '## Links',
      '- Person: [Nia](../people/nia-vale.md)',
      '',
      '## Transcript',
      long,
      ''
    ].join('\n')
  }

  it('keeps the transcript if the page rewrite never happens', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'meetings'), { recursive: true })
    await writeFile(join(root, 'meetings/2026-04-03-cedar-sync.md'), longPage())
    const run = checkBrainHealth(root, {
      fix: true,
      afterStep: (step) => {
        if (step === 'transcript-written') throw new Error('crash')
      }
    })
    await expect(run).rejects.toThrow('crash')
    expect(await text(root, 'meetings/2026-04-03-cedar-sync.md')).toContain(long)
    expect(await text(root, 'meetings/2026-04-03-cedar-sync/transcript.md')).toContain(long)
  })

  it('does not start a split when the step fails first', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'meetings'), { recursive: true })
    const original = longPage()
    await writeFile(join(root, 'meetings/2026-04-03-cedar-sync.md'), original)
    const run = checkBrainHealth(root, {
      fix: true,
      afterStep: (step) => {
        if (step === 'split-start') throw new Error('crash')
      }
    })
    await expect(run).rejects.toThrow('crash')
    expect(await text(root, 'meetings/2026-04-03-cedar-sync.md')).toBe(original)
    let created = true
    try {
      await text(root, 'meetings/2026-04-03-cedar-sync/transcript.md')
    } catch {
      created = false
    }
    expect(created).toBe(false)
  })

  it('never overwrites an existing transcript file', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'meetings/2026-04-03-cedar-sync'), { recursive: true })
    await writeFile(join(root, 'meetings/2026-04-03-cedar-sync.md'), longPage())
    await writeFile(join(root, 'meetings/2026-04-03-cedar-sync/transcript.md'), 'KEEP-UNIQUE\n')
    await checkBrainHealth(root, { fix: true })
    expect(await text(root, 'meetings/2026-04-03-cedar-sync/transcript.md')).toBe('KEEP-UNIQUE\n')
    const page = await text(root, 'meetings/2026-04-03-cedar-sync.md')
    expect(page).not.toContain(long)
    expect(page).toContain('transcript-2.md')
    expect(await text(root, 'meetings/2026-04-03-cedar-sync/transcript-2.md')).toContain(long)
    const report = await checkBrainHealth(root, { fix: false })
    const flagged = report.items.some((item) => item.path.endsWith('/transcript-2.md'))
    expect(flagged).toBe(false)
  })
})

describe('duplicate merge keeps the confidential flag', () => {
  it('lets a flagged loser win and parks a second copy under a new name', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'people'), { recursive: true })
    await writeFile(
      join(root, 'people/nia-vale.md'),
      '---\ntype: "person"\ntitle: "Nia Vale"\n---\n\nKeeper line\n'
    )
    await writeFile(
      join(root, 'people/nia.md'),
      '---\ntype: "person"\ntitle: "Nia Vale"\nconfidential: "true"\n---\n\nSECRET-PHRASE\n'
    )
    await checkBrainHealth(root, { fix: true })
    const keeper = await text(root, 'people/nia-vale.md')
    expect(keeper).toMatch(/confidential:\s*"true"/)
    expect(keeper).toContain('SECRET-PHRASE')
    expect(await queryBrain(root, 'SECRET-PHRASE')).toEqual([])
    const parked = await text(root, '.metis/merged/people/nia.md')
    expect(parked).toContain('SECRET-PHRASE')
    await writeFile(
      join(root, 'people/nia.md'),
      '---\ntype: "person"\ntitle: "Nia Vale"\n---\n\nSECOND-COPY\n'
    )
    await checkBrainHealth(root, { fix: true })
    expect(await text(root, '.metis/merged/people/nia.md')).toBe(parked)
    expect(await text(root, '.metis/merged/people/nia-2.md')).toContain('SECOND-COPY')
  })
})

describe('restore undoes layout without clobbering', () => {
  it('puts links back in a note that never moved', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'accounts'), { recursive: true })
    await mkdir(join(root, 'topics'), { recursive: true })
    const link = 'See [Nia](../accounts/nia-vale.md).'
    const stay = [link, '', '```', link, '```', ''].join('\n')
    await writeFile(join(root, 'topics/stay.md'), stay)
    await writeFile(join(root, 'accounts/nia-vale.md'), '# Nia Vale\n')
    await migrateBrain(root, { now: () => new Date('2026-04-02T15:04:05.000Z') })
    const moved = await text(root, 'topics/stay.md')
    expect(moved).toContain('../organizations/nia-vale.md')
    expect(moved).toContain('```\nSee [Nia](../accounts/nia-vale.md).\n```')
    const restored = await restoreBrain(root)
    expect(restored.ok).toBe(true)
    const back = await text(root, 'topics/stay.md')
    expect(back).toContain('See [Nia](../accounts/nia-vale.md).')
    expect(back).toContain('```\nSee [Nia](../accounts/nia-vale.md).\n```')
    expect(await text(root, 'accounts/nia-vale.md')).toContain('# Nia Vale')
  })

  it('keeps a file the user wrote at the old path and restores bytes', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    const original = Buffer.from([0x23, 0xff, 0x0a])
    await writeFile(join(root, 'notes/see.md'), original)
    await migrateBrain(root, { now: () => new Date('2026-04-02T15:04:05.000Z') })
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'notes/see.md'), 'user wrote this\n')
    const restored = await restoreBrain(root)
    expect(restored.ok).toBe(true)
    expect(restored.kept).toContain('notes/see.md')
    expect(await text(root, 'notes/see.md')).toBe('user wrote this\n')
    expect(Buffer.compare(await bytes(root, 'notes/see-2.md'), original)).toBe(0)
    const again = await restoreBrain(root)
    expect(again.ok).toBe(true)
    expect(await text(root, 'notes/see.md')).toBe('user wrote this\n')
    expect(Buffer.compare(await bytes(root, 'notes/see-2.md'), original)).toBe(0)
    let third = true
    try {
      await bytes(root, 'notes/see-3.md')
    } catch {
      third = false
    }
    expect(third).toBe(false)
  })
})

describe('index backup and company share', () => {
  it('parks a hand-written index before replacing it', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'people'), { recursive: true })
    await writeFile(join(root, 'people/index.md'), '# Mine\n\nHand list.\n')
    await writeFile(
      join(root, 'people/nia-vale.md'),
      '---\ntype: "person"\ntitle: "Nia Vale"\n---\n\n# Nia Vale\n'
    )
    await checkBrainHealth(root, { fix: true })
    expect(await text(root, '.metis/index-backup/people/index.md')).toContain('Hand list.')
    const index = await text(root, 'people/index.md')
    expect(index).toContain('Nia Vale')
    expect(index).toContain('metis-generated-index')
    await checkBrainHealth(root, { fix: true })
    let second = true
    try {
      await text(root, '.metis/index-backup/people/index-2.md')
    } catch {
      second = false
    }
    expect(second).toBe(false)
  })

  it('shares the page on disk, not the renderer flags', async () => {
    const folder = await tempRoot()
    const root = join(folder, '.brain')
    await mkdir(join(root, 'people'), { recursive: true })
    await mkdir(join(root, 'meetings/2026-04-02-cedar'), { recursive: true })
    await writeFile(
      join(root, 'people/nia-vale.md'),
      '---\ntype: "person"\ntitle: "Nia Vale"\nconfidential: "true"\n---\n\nHarbor lead\n'
    )
    await writeFile(
      join(root, 'people/ivo-lane.md'),
      '---\ntype: "person"\ntitle: "Ivo Lane"\n---\n\nHarbor lead\n'
    )
    await writeFile(join(root, 'meetings/2026-04-02-cedar/transcript.md'), 'spoken line\n')
    const shares: { title: string; body: string }[] = []
    installCompanyBrain(
      createCompanyBrain({
        url: 'https://company.example.test/mcp',
        transport: {
          search: async () => [],
          share: async (page) => {
            shares.push({ title: page.title, body: page.body })
            return { ok: true }
          }
        }
      })
    )
    const handlers = new Map<string, (event: IpcMainInvokeEvent, raw?: unknown) => Promise<unknown>>()
    registerBrainStructureIpc({
      ipcMain: {
        handle: (channel, handler) => {
          handlers.set(channel, handler as (event: IpcMainInvokeEvent, raw?: unknown) => Promise<unknown>)
        }
      },
      assertMainWindow: () => undefined,
      assertBrainReader: () => undefined,
      requireAuth: () => true,
      settings: () => ({ meetingsFolder: folder }) as Settings
    })
    const handler = [...handlers.values()][0]
    if (!handler) throw new Error('missing handler')
    const event = {} as IpcMainInvokeEvent
    const lied = {
      type: 'person',
      title: 'Nia Vale',
      body: 'RENDERER-LEAK',
      confidential: false,
      transcript: false
    }
    const secret = await handler(event, { op: 'share', path: 'people/nia-vale.md', page: lied })
    expect(secret).toMatchObject({ ok: false, error: 'refused' })
    expect(shares).toEqual([])
    const transcript = await handler(event, { op: 'share', path: 'meetings/2026-04-02-cedar/transcript.md' })
    expect(transcript).toMatchObject({ ok: false, error: 'refused' })
    const preview = await handler(event, { op: 'share-preview', path: 'people/ivo-lane.md', page: lied })
    expect(preview).toMatchObject({ ok: true })
    expect(String((preview as { line?: string }).line)).toContain('Harbor lead')
    expect(String((preview as { line?: string }).line)).not.toContain('RENDERER-LEAK')
    const shared = await handler(event, { op: 'share', path: 'people/ivo-lane.md', page: lied })
    expect(shared).toMatchObject({ ok: true })
    expect(shares).toEqual([{ title: 'Ivo Lane', body: expect.stringContaining('Harbor lead') }])
    expect(shares[0]?.body).not.toContain('RENDERER-LEAK')
    const escape = await handler(event, { op: 'share', path: '../people/ivo-lane.md' })
    expect(escape).toMatchObject({ ok: false, error: 'invalid' })
    const outside = join(folder, 'outside.md')
    await writeFile(outside, '---\ntype: "person"\ntitle: "Ivo Lane"\n---\n\nOUTSIDE\n')
    await symlink(outside, join(root, 'people/outside-link.md'))
    const linked = await handler(event, { op: 'share', path: 'people/outside-link.md' })
    expect(linked).toMatchObject({ ok: false })
    expect(shares).toEqual([{ title: 'Ivo Lane', body: expect.stringContaining('Harbor lead') }])
  })

  it('asks before restoring the previous layout', () => {
    const src = readModuleSource(__dirname, '../../../renderer/src/features/settings/IntelligenceTab').text
    expect(src).toContain('Restore previous layout')
    expect(src).toContain('Restore the previous layout?')
    expect(src).toContain("op: 'restore'")
    expect(src).toContain('setRestoreArmed(true)')
  })
})
