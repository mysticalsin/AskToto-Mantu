import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCompanyBrain, mapCompanyRecord } from './company'
import { checkBrainHealth } from './health'
import {
  claimRootLock,
  releaseRootLock,
  setLockReclaimGapHook,
  setLockReclaimHook,
  setLockStampHook,
  setReplaceStageHook
} from './io'
import { foundationStatus, runDueFoundationHealth, scheduleFoundationMigration, startReorganize } from './maintain'
import { migrateBrain, restoreBrain } from './migrate'
import { queryBrain } from './reader'
import { writeMeeting, writePerson } from './writer'

vi.mock('electron')

const roots: string[] = []

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'brain-structure-'))
  roots.push(root)
  return root
}

async function removeTree(path: string): Promise<void> {
  let last: unknown
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await rm(path, { recursive: true, force: true })
      return
    } catch (err) {
      last = err
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return
      if (code !== 'ENOTEMPTY' && code !== 'EBUSY') throw err
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  throw last
}

afterEach(async () => {
  setLockReclaimHook(null)
  setLockReclaimGapHook(null)
  setLockStampHook(null)
  await Promise.all(
    roots.splice(0).map(async (root) => {
      const base = root.split('/').pop() ?? ''
      const parent = join(root, '..')
      const names = await readdir(parent).catch(() => [] as string[])
      await Promise.all(
        names.filter((name) => name.startsWith(`${base}.backup-`)).map((name) => removeTree(join(parent, name)))
      )
      await removeTree(root)
    })
  )
})

const text = (root: string, rel: string) => readFile(join(root, rel), 'utf8')

function absent(path: string): Promise<void> {
  return expect(readFile(path)).rejects.toThrow()
}

describe('live store stays readable', () => {
  it('keeps entity json bytes and projects facts onto a page', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'entities/person'), { recursive: true })
    const raw = JSON.stringify({
      name: 'Ada Quarry',
      date: '2026-04-02',
      commitments: [{ text: 'Send the recap', by: 'Ada Quarry', date: '2026-04-02' }]
    })
    await writeFile(join(root, 'entities/person/ada-quarry.json'), raw)
    await writeFile(join(root, 'index.json'), '{"schema_version":2}')
    const result = await migrateBrain(root, { now: () => new Date('2026-04-02T15:04:05.000Z') })
    expect(result.ok).toBe(true)
    expect(await text(root, 'entities/person/ada-quarry.json')).toBe(raw)
    const page = await text(root, 'people/ada-quarry.md')
    expect(page).toMatch(/type:\s*"person"/)
    expect(page).toContain('Send the recap')
    expect(page).not.toContain('"commitments"')
    expect(await text(root, 'decisions/2026-04-send-the-recap.md')).toContain('Send the recap')
    const health = await checkBrainHealth(root, { fix: false })
    expect(health.items.some((item) => item.path.startsWith('entities/'))).toBe(false)
    expect(health.items.some((item) => item.path === 'index.json')).toBe(false)
  })

  it('does not copy a health fact or a meeting extraction out of the store', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'entities/person'), { recursive: true })
    await mkdir(join(root, 'meetings'), { recursive: true })
    const person = JSON.stringify({
      name: 'Ada Quarry',
      commitments: [{ text: 'A diagnosis was mentioned', date: '2026-04-02' }]
    })
    const extraction = JSON.stringify({
      title24: 'Harbor',
      date: '2026-04-02',
      quote: 'SPOKEN-LINE-SENTINEL'
    })
    await writeFile(join(root, 'entities/person/ada-quarry.json'), person)
    await writeFile(join(root, 'meetings/harbor.json'), extraction)
    const result = await migrateBrain(root, { now: () => new Date('2026-04-02T15:04:05.000Z') })
    expect(result.ok).toBe(true)
    expect(await text(root, 'entities/person/ada-quarry.json')).toBe(person)
    expect(await text(root, 'meetings/harbor.json')).toBe(extraction)
    const page = await text(root, 'people/ada-quarry.md')
    expect(page).not.toContain('diagnosis')
    expect(page).not.toContain('SPOKEN-LINE-SENTINEL')
    expect(await text(root, 'log.md')).not.toContain('SPOKEN-LINE-SENTINEL')
    const health = await checkBrainHealth(root, { fix: false })
    expect(health.items.some((item) => item.path.endsWith('harbor.json'))).toBe(false)
  })

  it('does not project when the disk has no room', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'entities/person'), { recursive: true })
    const raw = JSON.stringify({ name: 'Ada Quarry' })
    await writeFile(join(root, 'entities/person/ada-quarry.json'), raw)
    const result = await migrateBrain(root, { freeBytes: async () => 0 })
    expect(result.ok).toBe(false)
    expect(result.error).toBe('disk-space')
    expect(await text(root, 'entities/person/ada-quarry.json')).toBe(raw)
    let projected = true
    try {
      await text(root, 'people/ada-quarry.md')
    } catch {
      projected = false
    }
    expect(projected).toBe(false)
  })

  it('projects from the startup pass and leaves the store file', async () => {
    const folder = await tempRoot()
    const root = join(folder, '.brain')
    await mkdir(join(root, 'entities/person'), { recursive: true })
    const raw = JSON.stringify({
      name: 'Ada Quarry',
      commitments: [{ text: 'Send the recap', date: '2026-04-02' }]
    })
    await writeFile(join(root, 'entities/person/ada-quarry.json'), raw)
    scheduleFoundationMigration({ meetingsFolder: folder })
    await vi.waitFor(
      async () => {
        expect(await text(root, 'people/ada-quarry.md')).toContain('Send the recap')
        expect(await text(root, 'people/index.md')).toContain('Ada Quarry')
      },
      { timeout: 10_000, interval: 50 }
    )
    expect(await text(root, 'entities/person/ada-quarry.json')).toBe(raw)
  })
})

describe('migration safety', () => {
  it('restores the original note bytes from the backup', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await mkdir(join(root, 'entities/person'), { recursive: true })
    const original = 'See [Ada](../entities/person/ada-quarry.json).\n'
    await writeFile(join(root, 'notes/see.md'), original)
    await writeFile(join(root, 'entities/person/ada-quarry.json'), JSON.stringify({ name: 'Ada Quarry' }))
    await migrateBrain(root, { now: () => new Date('2026-04-02T15:04:05.000Z') })
    const restored = await restoreBrain(root)
    expect(restored.ok).toBe(true)
    expect(await text(root, 'notes/see.md')).toBe(original)
    const again = await restoreBrain(root)
    expect(again.ok).toBe(true)
    expect(await text(root, 'notes/see.md')).toBe(original)
  })

  it('does not stop because an existing note has conflict in the name', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'notes/conflict-notes.md'), '# Note\n\nA topic.\n')
    const result = await migrateBrain(root, {
      now: () => new Date('2026-04-02T15:04:05.000Z'),
      synced: true,
      batchSize: 1
    })
    expect(result.ok).toBe(true)
    expect(await text(root, 'topics/conflict-notes.md')).toContain('A topic.')
  })

  it('renames beside an existing destination and finishes', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await mkdir(join(root, 'topics'), { recursive: true })
    await writeFile(join(root, 'notes/see.md'), 'See this.\n')
    await writeFile(join(root, 'topics/see.md'), 'Already here.\n')
    const result = await migrateBrain(root, { now: () => new Date('2026-04-02T15:04:05.000Z') })
    expect(result.ok).toBe(true)
    expect(await text(root, 'topics/see.md')).toContain('Already here.')
    expect(await text(root, 'topics/see.md')).not.toContain('See this.')
    expect(await text(root, 'topics/see-2.md')).toContain('See this.')
    let sourceLeft = true
    try {
      await text(root, 'notes/see.md')
    } catch {
      sourceLeft = false
    }
    expect(sourceLeft).toBe(false)
  })
})

describe('meeting rewrites', () => {
  it('keeps a richer meeting when a later write is thinner', async () => {
    const root = await tempRoot()
    const first = await writeMeeting(root, {
      title: 'Harbor sync',
      date: '2026-04-02',
      summary: 'Agreed to send the recap.',
      people: [{ name: 'Ada Quarry' }],
      organization: { name: 'Example Harbor' },
      project: { name: 'Harbor Bid' },
      decisions: [{ title: 'Send the recap', date: '2026-04-02', who: 'Ada Quarry', why: 'The room asked' }],
      now: '2026-04-02T15:00:00.000Z'
    })
    expect(first.ok).toBe(true)
    const second = await writeMeeting(root, {
      title: 'Harbor sync',
      date: '2026-04-02',
      summary: 'Harbor sync',
      people: [{ name: 'You' }],
      now: '2026-04-02T16:00:00.000Z'
    })
    expect(second.ok).toBe(true)
    const meeting = await text(root, 'meetings/2026-04-02-harbor-sync.md')
    expect(meeting).toContain('Agreed to send the recap.')
    expect(meeting).toContain('../organizations/example-harbor.md')
    expect(meeting).toContain('../projects/harbor-bid.md')
    expect(meeting).toContain('../decisions/2026-04-send-the-recap.md')
    expect(meeting).toContain('../people/you.md')
    const person = await text(root, 'people/ada-quarry.md')
    expect(person.split('../meetings/2026-04-02-harbor-sync.md').length - 1).toBe(1)
  })
})

describe('company record mapping', () => {
  it('maps a company record onto a foundation type and drops unknown shapes', async () => {
    expect(mapCompanyRecord(null)).toBeNull()
    expect(mapCompanyRecord({ type: 'nope', title: 'X' })).toBeNull()
    expect(mapCompanyRecord({ type: 'person' })).toBeNull()
    expect(mapCompanyRecord({ type: 'organization', name: 'Example Harbor', description: 'A client' })).toEqual({
      id: 'Example Harbor',
      type: 'organization',
      title: 'Example Harbor',
      body: 'A client'
    })
    const root = await tempRoot()
    const company = createCompanyBrain({
      url: 'https://company.example.test/mcp',
      transport: {
        search: async () => [
          { id: 'bad', type: 'unknown', title: 'Ada Quarry', body: 'x' },
          { id: 'ok', type: 'person', title: 'Bea Shore', body: 'Harbor finance' }
        ],
        share: async () => ({ ok: true })
      }
    })
    const hits = await queryBrain(root, 'a', company)
    expect(hits.map((hit) => hit.title)).toEqual(['Bea Shore'])
  })
})

const WHEN = { now: () => new Date('2026-04-02T15:04:05.000Z') } as const

async function cloudBrain(): Promise<{ folder: string; root: string }> {
  const folder = await mkdtemp(join(tmpdir(), 'CloudStorage-'))
  roots.push(folder)
  const root = join(folder, '.brain')
  await mkdir(root, { recursive: true })
  return { folder, root }
}

function killed(child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((resolve) => {
    child.once('exit', () => resolve())
    child.kill('SIGKILL')
  })
}

describe('restore sticks across a restart', () => {
  it('keeps a restored layout until the user reorganizes', async () => {
    const folder = await tempRoot()
    const root = join(folder, '.brain')
    await mkdir(join(root, 'notes'), { recursive: true })
    const original = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), original)
    await migrateBrain(root, WHEN)
    expect(await text(root, 'topics/see.md')).toContain('A topic.')
    const restored = await restoreBrain(root)
    expect(restored.ok).toBe(true)
    expect(await text(root, 'notes/see.md')).toBe(original)
    const parent = join(root, '..')
    const base = root.split('/').pop() ?? ''
    const backups = async (): Promise<string[]> =>
      (await readdir(parent)).filter((name) => name.startsWith(`${base}.backup-`)).sort()
    const before = await backups()
    await scheduleFoundationMigration({ meetingsFolder: folder })
    const started = Date.now()
    let moved = false
    while (Date.now() - started < 1000) {
      const now = await text(root, 'notes/see.md').catch(() => '')
      if (now !== original) moved = true
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    expect(moved).toBe(false)
    expect(await backups()).toEqual(before)
    const map = JSON.parse(await text(root, '.metis/migration-map.json')) as { restored?: boolean }
    expect(map.restored).toBe(true)
    await startReorganize({ meetingsFolder: folder })
    expect(await text(root, 'topics/see.md')).toContain('A topic.')
  })
})

describe('existing pages are rewritten losslessly', () => {
  it('keeps the old bytes when a rewrite stops before publish', async () => {
    const root = await tempRoot()
    const page = Buffer.from('---\ntype: "person"\ntitle: "Ada Quarry"\n---\n# Ada Quarry\n\nHand note.\n')
    await mkdir(join(root, 'people'), { recursive: true })
    await writeFile(join(root, 'people/ada-quarry.md'), page)
    const plain = Buffer.from('# Bea Shore\n\nHarbor finance\n')
    await writeFile(join(root, 'people/bea-shore.md'), plain)
    expect(typeof setReplaceStageHook).toBe('function')
    setReplaceStageHook(() => {
      throw new Error('crash')
    })
    try {
      const alias = writePerson(root, {
        name: 'Ada Quarry',
        aliases: ['Ada Q'],
        now: '2026-04-02T15:00:00.000Z'
      })
      await expect(alias).rejects.toThrow('crash')
      expect(Buffer.compare(await readFile(join(root, 'people/ada-quarry.md')), page)).toBe(0)
      const health = checkBrainHealth(root, { fix: true })
      await expect(health).rejects.toThrow('crash')
      expect(Buffer.compare(await readFile(join(root, 'people/bea-shore.md')), plain)).toBe(0)
    } finally {
      setReplaceStageHook(null)
    }
    const staged = (await readdir(join(root, 'people'))).filter((name) => name.startsWith('.metis-rewrite-'))
    expect(staged).toEqual([])
  })

  it('does not re-encode a page that is not utf-8', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'people'), { recursive: true })
    await mkdir(join(root, 'meetings'), { recursive: true })
    const person = Buffer.from([0xff, 0xfe, 0x00, 0x41])
    const meeting = Buffer.from([0xff, 0xfe, 0x4d, 0x0a])
    await writeFile(join(root, 'people/ada-quarry.md'), person)
    await writeFile(join(root, 'meetings/2026-04-02-harbor.md'), meeting)
    const wrotePerson = await writePerson(root, {
      name: 'Ada Quarry',
      aliases: ['Ada Q'],
      now: '2026-04-02T15:00:00.000Z'
    })
    expect(wrotePerson.ok).toBe(true)
    expect(Buffer.compare(await readFile(join(root, 'people/ada-quarry.md')), person)).toBe(0)
    const wroteMeeting = await writeMeeting(root, {
      title: 'Harbor',
      date: '2026-04-02',
      summary: 'Recap',
      people: [{ name: 'Ada Quarry' }],
      now: '2026-04-02T15:00:00.000Z'
    })
    expect(wroteMeeting.ok).toBe(true)
    expect(Buffer.compare(await readFile(join(root, 'people/ada-quarry.md')), person)).toBe(0)
    expect(Buffer.compare(await readFile(join(root, 'meetings/2026-04-02-harbor.md')), meeting)).toBe(0)
  })
})

describe('one migration at a time', () => {
  it('does not migrate while another process holds the brain lock', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    const original = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), original)
    const child = spawn('sleep', ['30'], { stdio: 'ignore' })
    try {
      expect(child.pid).toBeGreaterThan(0)
      await mkdir(join(root, '.metis/root.lock'), { recursive: true })
      await writeFile(join(root, '.metis/root.lock/pid'), `${child.pid}\n`)
      const result = await migrateBrain(root, WHEN)
      expect(result.ok).toBe(false)
      expect(result.error).toBe('busy')
      expect(await text(root, 'notes/see.md')).toBe(original)
    } finally {
      await killed(child)
    }
  })

  it('reclaims a lock left by a process that has exited', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'notes/see.md'), '# Note\n\nA topic.\n')
    const child = spawn('sleep', ['30'], { stdio: 'ignore' })
    const pid = child.pid ?? 0
    await killed(child)
    let alive = true
    try {
      process.kill(pid, 0)
    } catch {
      alive = false
    }
    expect(alive).toBe(false)
    await mkdir(join(root, '.metis/root.lock'), { recursive: true })
    await writeFile(join(root, '.metis/root.lock/pid'), `${pid}\n`)
    const result = await migrateBrain(root, WHEN)
    expect(result.ok).toBe(true)
    expect(await text(root, 'topics/see.md')).toContain('A topic.')
    let held = true
    try {
      await readFile(join(root, '.metis/root.lock/pid'))
    } catch {
      held = false
    }
    expect(held).toBe(false)
  })

  it('waits out an active cloud sync and then moves', async () => {
    const { folder, root } = await cloudBrain()
    await mkdir(join(root, 'notes'), { recursive: true })
    const original = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), original)
    await writeFile(join(root, 'notes/see.md.tmp'), 'partial')
    let settled = false
    const pending = migrateBrain(root, WHEN).then((result) => {
      settled = true
      return result
    })
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(settled).toBe(false)
    expect(await text(root, 'notes/see.md')).toBe(original)
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.line).toBe('Waiting for cloud sync.')
    await rm(join(root, 'notes/see.md.tmp'))
    const result = await pending
    expect(result.ok).toBe(true)
    expect(await text(root, 'topics/see.md')).toContain('A topic.')
  })

  it('does not move when cloud sync stays active', async () => {
    const { folder, root } = await cloudBrain()
    await mkdir(join(root, 'notes'), { recursive: true })
    const original = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), original)
    await writeFile(join(root, 'notes/see.md.tmp'), 'partial')
    const result = await migrateBrain(root, { ...WHEN, syncWaitMs: 200 })
    expect(result.ok).toBe(false)
    expect(result.error).toBe('sync')
    expect(await text(root, 'notes/see.md')).toBe(original)
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.line).toBe('Waiting for cloud sync.')
    const plain = await tempRoot()
    await mkdir(join(plain, 'notes'), { recursive: true })
    await writeFile(join(plain, 'notes/see.md'), original)
    await writeFile(join(plain, 'notes/see.md.tmp'), 'partial')
    const moved = await migrateBrain(plain, WHEN)
    expect(moved.ok).toBe(true)
    expect(await text(plain, 'topics/see.md')).toContain('A topic.')
  })

  it('moves a cloud folder when the only partial is old', async () => {
    const { root } = await cloudBrain()
    await mkdir(join(root, 'notes'), { recursive: true })
    const original = '# Note\n\nA topic.\n'
    await writeFile(join(root, 'notes/see.md'), original)
    const partial = join(root, 'notes/see.md.tmp')
    await writeFile(partial, 'partial')
    const old = new Date(Date.now() - 10 * 60 * 1000)
    await utimes(partial, old, old)
    const result = await migrateBrain(root, { ...WHEN, syncWaitMs: 200 })
    expect(result.ok).toBe(true)
    expect(await text(root, 'topics/see.md')).toContain('A topic.')
  })

  it('does not rewrite a page while a cloud partial is fresh', async () => {
    const { folder, root } = await cloudBrain()
    await mkdir(join(root, 'people'), { recursive: true })
    const page = '# Ada Quarry\n\nHarbor lead\n'
    await writeFile(join(root, 'people/ada-quarry.md'), page)
    await writeFile(join(root, 'people/ada-quarry.md.tmp'), 'partial')
    await runDueFoundationHealth({ meetingsFolder: folder })
    expect(await text(root, 'people/ada-quarry.md')).toBe(page)
  })
})

describe('a dead brain lock has one owner', () => {
  const lockPidPath = (root: string) => join(root, '.metis/root.lock/pid')

  async function plantDeadLock(root: string): Promise<void> {
    const child = spawn('sleep', ['30'], { stdio: 'ignore' })
    const pid = child.pid ?? 0
    await killed(child)
    expect(pid).toBeGreaterThan(0)
    let alive = true
    try {
      process.kill(pid, 0)
    } catch {
      alive = false
    }
    expect(alive).toBe(false)
    await mkdir(join(root, '.metis/root.lock'), { recursive: true })
    await writeFile(lockPidPath(root), `${pid}\n`)
  }

  async function plantStaleLock(root: string): Promise<void> {
    const dir = join(root, '.metis/root.lock')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'pid'), 'not-a-pid\n')
    const old = new Date(Date.now() - 10_000)
    await utimes(dir, old, old)
  }

  // Both callers have already decided the lock is reclaimable. The second runs only after
  // the first has published, which is when delete-then-create lets both believe they own it.
  async function claimPair(root: string): Promise<boolean[]> {
    let entered = 0
    let releaseSecond: () => void = () => undefined
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve
    })
    let markBoth: () => void = () => undefined
    const bothSeen = new Promise<void>((resolve) => {
      markBoth = resolve
    })
    setLockReclaimHook(() => {
      entered += 1
      if (entered === 1) return bothSeen
      markBoth()
      return secondGate
    })
    const first = claimRootLock(root)
    const second = claimRootLock(root)
    try {
      await bothSeen
      expect(entered).toBe(2)
      const early = await Promise.race([first, second])
      expect(early).toBe(true)
      releaseSecond()
      return await Promise.all([first, second])
    } finally {
      releaseSecond()
      setLockReclaimHook(null)
    }
  }

  async function expectOneOwner(root: string): Promise<void> {
    try {
      const results = await claimPair(root)
      expect(results.filter((won) => won)).toHaveLength(1)
      const recorded = await readFile(lockPidPath(root), 'utf8')
      expect(recorded.trim()).toBe(String(process.pid))
      const names = await readdir(join(root, '.metis'))
      expect(names.filter((name) => name.startsWith('.root-lock-'))).toEqual([])
    } finally {
      await releaseRootLock(root)
    }
  }

  it('grants a dead lock to only one caller when both have already seen that pid', async () => {
    const root = await tempRoot()
    await plantDeadLock(root)
    await expectOneOwner(root)
  })

  it('grants a stale lock to only one caller when both have already seen it', async () => {
    const root = await tempRoot()
    await plantStaleLock(root)
    await expectOneOwner(root)
  })

  it('grants an old empty lock to only one caller when both have already seen it', async () => {
    const root = await tempRoot()
    const dir = join(root, '.metis/root.lock')
    await mkdir(dir, { recursive: true })
    const old = new Date(Date.now() - 10_000)
    await utimes(dir, old, old)
    await expectOneOwner(root)
  })

  it('does not delete the published lock when another caller loses the stamp', async () => {
    const root = await tempRoot()
    await plantDeadLock(root)
    let releaseGap: () => void = () => undefined
    const gapGate = new Promise<void>((resolve) => {
      releaseGap = resolve
    })
    let markGap: () => void = () => undefined
    const gapSeen = new Promise<void>((resolve) => {
      markGap = resolve
    })
    let releaseStamp: () => void = () => undefined
    const stampGate = new Promise<void>((resolve) => {
      releaseStamp = resolve
    })
    let markStamp: () => void = () => undefined
    const stampSeen = new Promise<void>((resolve) => {
      markStamp = resolve
    })
    setLockReclaimGapHook(() => {
      markGap()
      return gapGate
    })
    setLockStampHook(() => {
      markStamp()
      return stampGate
    })
    const publisher = claimRootLock(root)
    try {
      await gapSeen
      const second = claimRootLock(root)
      await stampSeen
      releaseGap()
      const published = await publisher
      releaseStamp()
      const stamped = await second
      expect([published, stamped].filter((won) => won)).toHaveLength(1)
      const recorded = await readFile(lockPidPath(root), 'utf8')
      expect(recorded.trim()).toBe(String(process.pid))
    } finally {
      releaseGap()
      releaseStamp()
      setLockReclaimGapHook(null)
      setLockStampHook(null)
      await releaseRootLock(root)
    }
  })

  it('leaves the lock name free when reclaim crashes after the old lock is set aside', async () => {
    const root = await tempRoot()
    await plantDeadLock(root)
    setLockReclaimGapHook(() => {
      throw new Error('crash')
    })
    try {
      await expect(claimRootLock(root)).rejects.toThrow('crash')
      await expect(readFile(lockPidPath(root))).rejects.toThrow()
    } finally {
      setLockReclaimGapHook(null)
    }
    expect(await claimRootLock(root)).toBe(true)
    const recorded = await readFile(lockPidPath(root), 'utf8')
    expect(recorded.trim()).toBe(String(process.pid))
    await releaseRootLock(root)
  })

  it('puts a live pid back when it appears after the reclaim decision', async () => {
    const root = await tempRoot()
    await plantDeadLock(root)
    const child = spawn('sleep', ['30'], { stdio: 'ignore' })
    const pid = child.pid ?? 0
    setLockReclaimHook(async () => {
      await writeFile(lockPidPath(root), `${pid}\n`)
    })
    try {
      expect(pid).toBeGreaterThan(0)
      expect(await claimRootLock(root)).toBe(false)
      expect((await readFile(lockPidPath(root), 'utf8')).trim()).toBe(String(pid))
      const names = await readdir(join(root, '.metis'))
      expect(names).toContain('root.lock')
      expect(names.filter((name) => name.startsWith('.root-lock-'))).toEqual([])
    } finally {
      setLockReclaimHook(null)
      await killed(child)
    }
  })

  it('does not create a lock when the dead directory vanishes before it is set aside', async () => {
    const root = await tempRoot()
    await plantDeadLock(root)
    setLockReclaimHook(async () => {
      await rm(join(root, '.metis/root.lock'), { recursive: true, force: true })
    })
    try {
      expect(await claimRootLock(root)).toBe(false)
      const names = await readdir(join(root, '.metis'))
      expect(names).not.toContain('root.lock')
      expect(names.filter((name) => name.startsWith('.root-lock-'))).toEqual([])
    } finally {
      setLockReclaimHook(null)
    }
  })

  it('does not delete a lock published while another caller waits to stamp', async () => {
    const root = await tempRoot()
    const dir = join(root, '.metis/root.lock')
    let published = false
    setLockStampHook(async () => {
      const old = new Date(Date.now() - 10_000)
      await utimes(dir, old, old)
      published = await claimRootLock(root)
    })
    const waiting = claimRootLock(root)
    try {
      expect(await waiting).toBe(false)
      expect(published).toBe(true)
      expect((await readFile(lockPidPath(root), 'utf8')).trim()).toBe(String(process.pid))
    } finally {
      setLockStampHook(null)
      await releaseRootLock(root)
    }
  })

  it('fails closed when a new lock directory disappears before its pid is written', async () => {
    const root = await tempRoot()
    setLockStampHook(async () => {
      await rm(join(root, '.metis/root.lock'), { recursive: true, force: true })
    })
    try {
      expect(await claimRootLock(root)).toBe(false)
      const names = await readdir(join(root, '.metis'))
      expect(names).not.toContain('root.lock')
    } finally {
      setLockStampHook(null)
    }
  })

  it('leaves a fresh empty lock busy', async () => {
    const root = await tempRoot()
    await mkdir(join(root, '.metis/root.lock'), { recursive: true })
    expect(await claimRootLock(root)).toBe(false)
    const names = await readdir(join(root, '.metis'))
    expect(names).toContain('root.lock')
    await expect(readFile(lockPidPath(root))).rejects.toThrow()
  })

  it('leaves a fresh malformed lock busy', async () => {
    const root = await tempRoot()
    const dir = join(root, '.metis/root.lock')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'pid'), 'not-a-pid\n')
    expect(await claimRootLock(root)).toBe(false)
    expect(await readFile(lockPidPath(root), 'utf8')).toBe('not-a-pid\n')
  })
})
