import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const restoreBrain = vi.hoisted(() => vi.fn<(root: string) => Promise<unknown>>())
const migrateBrain = vi.hoisted(() =>
  vi.fn<(root: string, opts?: { onProgress?: (line: string) => void }) => Promise<unknown>>()
)
const planMigration = vi.hoisted(() =>
  vi.fn<(root: string) => Promise<unknown>>(async () => ({ moves: [], projections: [] }))
)

vi.mock('electron', () => ({ app: { getPath: () => '' } }))
vi.mock('./migrate', () => ({
  migrateBrain: (root: string, opts?: { onProgress?: (line: string) => void }) =>
    migrateBrain(root, opts),
  planMigration: (root: string) => planMigration(root),
  restoreBrain: (root: string) => restoreBrain(root)
}))

const roots: string[] = []

async function tempMeetings(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'brain-restore-'))
  roots.push(folder)
  await mkdir(join(folder, '.brain'), { recursive: true })
  return folder
}

async function load(): Promise<typeof import('./maintain')> {
  vi.resetModules()
  return import('./maintain')
}

async function within40<T>(pending: Promise<T>): Promise<T> {
  const raced = await Promise.race([
    pending.then((view) => ({ settled: true as const, view })),
    new Promise<{ settled: false }>((resolve) => setTimeout(() => resolve({ settled: false }), 40))
  ])
  expect(raced.settled).toBe(true)
  if (!raced.settled) throw new Error('still pending')
  return raced.view
}

beforeEach(() => {
  restoreBrain.mockReset()
  migrateBrain.mockReset()
  planMigration.mockReset()
  planMigration.mockResolvedValue({ moves: [], projections: [] })
})

afterEach(async () => {
  await Promise.all(roots.splice(0).map((folder) => rm(folder, { recursive: true, force: true })))
})

describe('restore outcome stays on the status line', () => {
  it('shows an error when restoreBrain returns ok: false', async () => {
    restoreBrain.mockResolvedValue({ ok: false, kept: [] })
    const { startRestore, foundationStatus } = await load()
    const folder = await tempMeetings()
    await startRestore({ meetingsFolder: folder })
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.ok).toBe(false)
    expect(status.line).toBe('Could not restore the previous layout.')
    expect(status.line).not.toBe('Organized')
    expect(JSON.stringify(status)).not.toContain(folder)
  })

  it('says the layout may be incomplete when restoreBrain rejects', async () => {
    restoreBrain.mockRejectedValue(new Error('secret notes at /home/person/Meetings/private.md'))
    const { startRestore, foundationStatus } = await load()
    const folder = await tempMeetings()
    await startRestore({ meetingsFolder: folder })
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.ok).toBe(false)
    expect(status.line).toBe('Could not restore the previous layout. The layout may be incomplete.')
    expect(status.error).toBe('failed')
    expect(JSON.stringify(status)).not.toContain('secret')
    expect(JSON.stringify(status)).not.toContain('/home')
    expect(JSON.stringify(status)).not.toContain('private')
  })

  it('says the layout may be incomplete when restore keeps files aside', async () => {
    restoreBrain.mockResolvedValue({ ok: true, kept: ['notes/private-board.md'] })
    const { startRestore, foundationStatus } = await load()
    const folder = await tempMeetings()
    await startRestore({ meetingsFolder: folder })
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.ok).toBe(false)
    expect(status.error).toBe('partial')
    expect(status.line).toBe('The layout may be incomplete.')
    expect(status.items).toEqual([])
    expect(JSON.stringify(status)).not.toContain('private-board')
    const again = await foundationStatus({ meetingsFolder: folder })
    expect(again.line).toBe('The layout may be incomplete.')
  })

  it('does not report success while restore is still running', async () => {
    let release: (result: { ok: false; kept: string[] }) => void = () => undefined
    restoreBrain.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )
    const { startRestore, foundationStatus } = await load()
    const folder = await tempMeetings()
    let settled = false
    const pending = startRestore({ meetingsFolder: folder }).then((view) => {
      settled = true
      return view
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(settled).toBe(false)
    const early = await foundationStatus({ meetingsFolder: folder })
    expect(early.line).toBe('Restoring the previous layout.')
    expect(early.ok).not.toBe(false)
    release({ ok: false, kept: [] })
    const view = await pending
    expect(view.ok).toBe(false)
    expect(view.line).toBe('Could not restore the previous layout.')
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.line).toBe('Could not restore the previous layout.')
  })

  it('keeps a restore failure off a different brain', async () => {
    restoreBrain.mockResolvedValue({ ok: false, kept: [] })
    const { startRestore, foundationStatus } = await load()
    const failed = await tempMeetings()
    const other = await tempMeetings()
    await startRestore({ meetingsFolder: failed })
    expect((await foundationStatus({ meetingsFolder: failed })).line).toBe('Could not restore the previous layout.')
    expect((await foundationStatus({ meetingsFolder: other })).line).toBe('Organized')
    expect((await foundationStatus({})).line).toBe('Organized')
  })

  it('reports a missing meetings folder without calling reorganize', async () => {
    const { startReorganize, foundationStatus } = await load()
    const view = await startReorganize({ meetingsFolder: ' \n ' })
    expect(view.ok).toBe(false)
    expect(view.line).toBe('Could not reorganize the brain.')
    expect(migrateBrain).not.toHaveBeenCalled()
    expect((await foundationStatus({})).line).toBe('Could not reorganize the brain.')
  })

  it('reports a missing meetings folder without calling restore', async () => {
    const { startRestore, foundationStatus } = await load()
    for (const settings of [{}, { meetingsFolder: '' }, { meetingsFolder: '   ' }, { meetingsFolder: '\n' }]) {
      const view = await startRestore(settings)
      expect(view.ok).toBe(false)
      expect(view.line).toBe('Could not restore the previous layout.')
    }
    expect(restoreBrain).not.toHaveBeenCalled()
    expect((await foundationStatus({})).ok).toBe(false)
    expect((await foundationStatus({})).line).toBe('Could not restore the previous layout.')
  })

  it('treats a kept entry and a contradictory error as an incomplete restore', async () => {
    const { startRestore } = await load()
    const folder = await tempMeetings()
    restoreBrain.mockResolvedValueOnce({ ok: true, kept: [''] })
    const blank = await startRestore({ meetingsFolder: folder })
    expect(blank).toMatchObject({ ok: false, error: 'partial', line: 'The layout may be incomplete.', items: [] })
    restoreBrain.mockResolvedValueOnce({ ok: true, kept: [], error: 'secret /tmp/private.md' })
    const contradicted = await startRestore({ meetingsFolder: folder })
    expect(contradicted.line).toBe('The layout may be incomplete.')
    expect(JSON.stringify(contradicted)).not.toContain('secret')
    expect(JSON.stringify(contradicted)).not.toContain('private')
  })

  it('treats a malformed restore result as a failure', async () => {
    const { startRestore, foundationStatus } = await load()
    const folder = await tempMeetings()
    for (const result of [null, undefined, {}, { ok: true }, { ok: 'false', kept: [] }, { ok: false }]) {
      restoreBrain.mockResolvedValueOnce(result)
      const view = await startRestore({ meetingsFolder: folder })
      expect(view.ok, JSON.stringify(result)).toBe(false)
      expect(view.line, JSON.stringify(result)).not.toBe('Organized')
    }
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.ok).toBe(false)
    expect(status.line).not.toBe('Organized')
  })

  it('clears a restore failure after a later success on the same brain', async () => {
    const { startRestore, foundationStatus } = await load()
    const folder = await tempMeetings()
    restoreBrain.mockResolvedValueOnce({ ok: false, kept: [] })
    await startRestore({ meetingsFolder: folder })
    expect((await foundationStatus({ meetingsFolder: folder })).ok).toBe(false)
    restoreBrain.mockResolvedValueOnce({ ok: true, kept: [] })
    const view = await startRestore({ meetingsFolder: folder })
    expect(view.ok).not.toBe(false)
    expect(view.line).toBe('Organized')
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Organized')
  })
})

describe('reorganize outcome stays on the status line', () => {
  it.each([
    ['busy', 'Could not reorganize the brain.'],
    ['sync', 'Could not reorganize the brain.'],
    ['disk-space', 'Could not reorganize the brain.'],
    ['conflict', 'Could not reorganize the brain. The layout may be incomplete.'],
    ['interrupted', 'Could not reorganize the brain. The layout may be incomplete.'],
    ['backup', 'Could not reorganize the brain. The layout may be incomplete.'],
    ['link', 'Could not reorganize the brain.']
  ])('keeps %s on the status line', async (error, line) => {
    migrateBrain.mockResolvedValue({ ok: false, error })
    const { startReorganize, foundationStatus } = await load()
    const folder = await tempMeetings()
    const view = await startReorganize({ meetingsFolder: folder })
    expect(view.ok).toBe(false)
    expect(view.line).toBe(line)
    expect(view.error).toBe(error)
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.line).toBe(line)
    expect(status.ok).toBe(false)
  })

  it('shows a counted progress line and drops a path from progress', async () => {
    let release: (result: { ok: false; error: string }) => void = () => undefined
    migrateBrain.mockImplementation((_root, opts) => {
      opts?.onProgress?.('Moved 2 files.')
      return new Promise((resolve) => {
        release = resolve
      })
    })
    const { startReorganize, foundationStatus } = await load()
    const folder = await tempMeetings()
    const pending = startReorganize({ meetingsFolder: folder })
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Moved 2 files.')
    release({ ok: false, error: 'busy' })
    await pending
    let releaseUnsafe: (result: { ok: false; error: string }) => void = () => undefined
    migrateBrain.mockImplementation((_root, opts) => {
      opts?.onProgress?.('Moved 1\nsecret /home/person/private.md')
      return new Promise((resolve) => {
        releaseUnsafe = resolve
      })
    })
    const second = startReorganize({ meetingsFolder: folder })
    const mid = await foundationStatus({ meetingsFolder: folder })
    expect(mid.line).toBe('Reorganizing the brain.')
    expect(JSON.stringify(mid)).not.toContain('secret')
    expect(JSON.stringify(mid)).not.toContain('/home')
    expect(mid.line.includes('\n')).toBe(false)
    releaseUnsafe({ ok: false, error: 'busy' })
    expect((await second).line).toBe('Could not reorganize the brain.')
  })

  it('says the layout may be incomplete when a link result still names a backup', async () => {
    migrateBrain.mockResolvedValue({ ok: false, error: 'link', backup: 'brain.backup-1' })
    const { startReorganize, foundationStatus } = await load()
    const folder = await tempMeetings()
    const view = await startReorganize({ meetingsFolder: folder })
    expect(view.ok).toBe(false)
    expect(view.error).toBe('link')
    expect(view.line).toBe('Could not reorganize the brain. The layout may be incomplete.')
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe(view.line)
    expect(JSON.stringify(view)).not.toContain('backup')
  })

  it('treats ok: true with an error as a reorganize failure', async () => {
    migrateBrain.mockResolvedValue({ ok: true, error: 'conflict', changed: 1 })
    const { startReorganize } = await load()
    const folder = await tempMeetings()
    const view = await startReorganize({ meetingsFolder: folder })
    expect(view.ok).toBe(false)
    expect(view.line).toBe('Could not reorganize the brain. The layout may be incomplete.')
    expect(view.error).toBe('conflict')
  })

  it('does not copy an unsafe migrate error into the status line', async () => {
    migrateBrain.mockResolvedValue({ ok: false, error: 'E:\\home\\person\\secret.md' })
    const { startReorganize, foundationStatus } = await load()
    const folder = await tempMeetings()
    const view = await startReorganize({ meetingsFolder: folder })
    expect(view.ok).toBe(false)
    expect(view.error).toBe('failed')
    expect(view.line).toBe('Could not reorganize the brain. The layout may be incomplete.')
    const dumped = JSON.stringify(await foundationStatus({ meetingsFolder: folder }))
    expect(dumped).not.toContain('secret')
    expect(dumped).not.toContain('person')
    expect(dumped).not.toContain('\\')
  })

  it('says the layout may be incomplete when migrateBrain rejects', async () => {
    migrateBrain.mockRejectedValue(new Error('boom /tmp/secret-meeting.md'))
    const { startReorganize, foundationStatus } = await load()
    const folder = await tempMeetings()
    const view = await startReorganize({ meetingsFolder: folder })
    expect(view.line).toBe('Could not reorganize the brain. The layout may be incomplete.')
    expect(view.ok).toBe(false)
    expect(JSON.stringify(await foundationStatus({ meetingsFolder: folder }))).not.toContain('secret')
  })

  it('does not start a second job while one is running', async () => {
    let release: (result: { ok: false; error: string }) => void = () => undefined
    migrateBrain.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )
    const { startReorganize, startRestore, foundationStatus } = await load()
    const folder = await tempMeetings()
    const first = startReorganize({ meetingsFolder: folder })
    const restore = await within40(startRestore({ meetingsFolder: folder }))
    expect(restoreBrain).not.toHaveBeenCalled()
    expect(migrateBrain).toHaveBeenCalledTimes(1)
    expect(restore.ok).toBe(false)
    expect(restore.error).toBe('busy')
    expect(restore.line).toBe('Could not restore the previous layout.')
    expect(restore.items).toEqual([])
    expect(restore.progress).toBe('')
    const early = await foundationStatus({ meetingsFolder: folder })
    expect(early.line).toBe('Reorganizing the brain.')
    expect(early.ok).not.toBe(false)
    release({ ok: false, error: 'conflict' })
    expect((await first).line).toContain('The layout may be incomplete.')
    expect(restore.line).toBe('Could not restore the previous layout.')
    expect((await foundationStatus({ meetingsFolder: folder })).line).toContain('The layout may be incomplete.')
  })

  it('returns a restore failure at once when reorganize then succeeds', async () => {
    let release: (result: { ok: true; changed: number }) => void = () => undefined
    migrateBrain.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )
    const { startReorganize, startRestore, foundationStatus } = await load()
    const folder = await tempMeetings()
    const reorganize = startReorganize({ meetingsFolder: folder })
    const restore = await within40(startRestore({ meetingsFolder: folder }))
    expect(restoreBrain).not.toHaveBeenCalled()
    expect(restore.ok).toBe(false)
    expect(restore.error).toBe('busy')
    expect(restore.line).toBe('Could not restore the previous layout.')
    expect(restore.items).toEqual([])
    expect(restore.progress).toBe('')
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Reorganizing the brain.')
    const again = startReorganize({ meetingsFolder: folder })
    let againSettled = false
    void again.then(() => {
      againSettled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(againSettled).toBe(false)
    expect(migrateBrain).toHaveBeenCalledTimes(1)
    release({ ok: true, changed: 0 })
    expect((await reorganize).line).toBe('Organized')
    expect((await again).line).toBe('Organized')
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Organized')
    expect(restore.line).toBe('Could not restore the previous layout.')
    restoreBrain.mockResolvedValue({ ok: false, kept: [] })
    const later = await startRestore({ meetingsFolder: folder })
    expect(restoreBrain).toHaveBeenCalledTimes(1)
    expect(later.ok).toBe(false)
    expect(later.error).toBe('failed')
    expect(later.line).toBe('Could not restore the previous layout.')
  })

  it('returns a reorganize failure at once when restore then succeeds', async () => {
    let release: (result: { ok: true; kept: string[] }) => void = () => undefined
    restoreBrain.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )
    const { startRestore, startReorganize, foundationStatus } = await load()
    const folder = await tempMeetings()
    const restore = startRestore({ meetingsFolder: folder })
    const reorganize = await within40(startReorganize({ meetingsFolder: folder }))
    expect(migrateBrain).not.toHaveBeenCalled()
    expect(reorganize.ok).toBe(false)
    expect(reorganize.error).toBe('busy')
    expect(reorganize.line).toBe('Could not reorganize the brain.')
    expect(reorganize.items).toEqual([])
    expect(reorganize.progress).toBe('')
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Restoring the previous layout.')
    release({ ok: true, kept: [] })
    expect((await restore).line).toBe('Organized')
    expect(reorganize.line).toBe('Could not reorganize the brain.')
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Organized')
    migrateBrain.mockResolvedValue({ ok: true, changed: 0 })
    const later = await startReorganize({ meetingsFolder: folder })
    expect(migrateBrain).toHaveBeenCalledTimes(1)
    expect(later.line).toBe('Organized')
  })

  it('does not store a busy restore on a different brain', async () => {
    let release: (result: { ok: true; changed: number }) => void = () => undefined
    migrateBrain.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )
    const { startReorganize, startRestore, foundationStatus } = await load()
    const organizing = await tempMeetings()
    const other = await tempMeetings()
    const reorganize = startReorganize({ meetingsFolder: organizing })
    const restore = await within40(startRestore({ meetingsFolder: other }))
    expect(restoreBrain).not.toHaveBeenCalled()
    expect(restore.ok).toBe(false)
    expect(restore.error).toBe('busy')
    expect(restore.line).toBe('Could not restore the previous layout.')
    expect((await foundationStatus({ meetingsFolder: organizing })).line).toBe('Reorganizing the brain.')
    release({ ok: true, changed: 0 })
    expect((await reorganize).line).toBe('Organized')
    expect(restore.line).toBe('Could not restore the previous layout.')
    const otherStatus = await foundationStatus({ meetingsFolder: other })
    expect(otherStatus.line).toBe('Organized')
    expect(otherStatus.ok).not.toBe(false)
  })

  it('does not remember a busy refusal that has no meetings folder', async () => {
    let release: (result: { ok: true; changed: number }) => void = () => undefined
    migrateBrain.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )
    const { startReorganize, startRestore, foundationStatus } = await load()
    const folder = await tempMeetings()
    const reorganize = startReorganize({ meetingsFolder: folder })
    const restore = await within40(startRestore({}))
    expect(restoreBrain).not.toHaveBeenCalled()
    expect(restore.ok).toBe(false)
    expect(restore.error).toBe('busy')
    expect(restore.line).toBe('Could not restore the previous layout.')
    release({ ok: true, changed: 0 })
    expect((await reorganize).line).toBe('Organized')
    expect(restore.line).toBe('Could not restore the previous layout.')
    expect((await foundationStatus({})).line).toBe('Organized')
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Organized')
  })

  it('does not remember a busy reorganize when there is no meetings folder', async () => {
    let release: (result: { ok: true; kept: string[] }) => void = () => undefined
    restoreBrain.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )
    const { startRestore, startReorganize, foundationStatus } = await load()
    const folder = await tempMeetings()
    const restore = startRestore({ meetingsFolder: folder })
    const reorganize = await within40(startReorganize({}))
    expect(migrateBrain).not.toHaveBeenCalled()
    expect(reorganize.ok).toBe(false)
    expect(reorganize.error).toBe('busy')
    expect(reorganize.line).toBe('Could not reorganize the brain.')
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Restoring the previous layout.')
    release({ ok: true, kept: [] })
    expect((await restore).line).toBe('Organized')
    expect(reorganize.line).toBe('Could not reorganize the brain.')
    expect((await foundationStatus({})).line).toBe('Organized')
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Organized')
  })

  it('keeps the same in-flight promise when that action is requested again', async () => {
    let releaseMigrate: (result: { ok: true; changed: number }) => void = () => undefined
    let releaseRestore: (result: { ok: true; kept: string[] }) => void = () => undefined
    migrateBrain.mockReturnValue(
      new Promise((resolve) => {
        releaseMigrate = resolve
      })
    )
    restoreBrain.mockReturnValue(
      new Promise((resolve) => {
        releaseRestore = resolve
      })
    )
    const { startReorganize, startRestore } = await load()
    const folder = await tempMeetings()
    const first = startReorganize({ meetingsFolder: folder })
    const second = startReorganize({ meetingsFolder: folder })
    expect(migrateBrain).toHaveBeenCalledTimes(1)
    let settled = false
    void second.then(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(settled).toBe(false)
    releaseMigrate({ ok: true, changed: 0 })
    expect((await first).line).toBe('Organized')
    expect((await second).line).toBe('Organized')
    const restore = startRestore({ meetingsFolder: folder })
    const repeat = startRestore({ meetingsFolder: folder })
    expect(restoreBrain).toHaveBeenCalledTimes(1)
    let restoreSettled = false
    void repeat.then(() => {
      restoreSettled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(restoreSettled).toBe(false)
    releaseRestore({ ok: true, kept: [] })
    expect((await restore).line).toBe('Organized')
    expect((await repeat).line).toBe('Organized')
  })

  it('clears a reorganize failure after a later success', async () => {
    const { startReorganize, foundationStatus } = await load()
    const folder = await tempMeetings()
    migrateBrain.mockResolvedValueOnce({ ok: false, error: 'conflict' })
    await startReorganize({ meetingsFolder: folder })
    expect((await foundationStatus({ meetingsFolder: folder })).ok).toBe(false)
    migrateBrain.mockResolvedValueOnce({ ok: true, changed: 0 })
    const view = await startReorganize({ meetingsFolder: folder })
    expect(view.line).toBe('Organized')
    expect(view.ok).not.toBe(false)
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Organized')
  })

  it('records a startup migration failure instead of leaving the line organized', async () => {
    planMigration.mockRejectedValue(new Error('secret meeting'))
    const { scheduleFoundationMigration, foundationStatus } = await load()
    const folder = await tempMeetings()
    await scheduleFoundationMigration({ meetingsFolder: folder })
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.ok).toBe(false)
    expect(status.line).toBe('Could not reorganize the brain.')
    expect(JSON.stringify(status)).not.toContain('secret')
  })

  it('keeps a restore outcome when startup planning fails after that restore', async () => {
    let rejectPlan: (error: Error) => void = () => undefined
    planMigration.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectPlan = reject
        })
    )
    const { scheduleFoundationMigration, startRestore, foundationStatus } = await load()
    const folder = await tempMeetings()
    const scheduled = scheduleFoundationMigration({ meetingsFolder: folder })
    await vi.waitFor(() => expect(planMigration).toHaveBeenCalled())
    restoreBrain.mockResolvedValue({ ok: false, kept: [] })
    await startRestore({ meetingsFolder: folder })
    rejectPlan(new Error('secret meeting'))
    await scheduled
    expect(migrateBrain).not.toHaveBeenCalled()
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.line).toBe('Could not restore the previous layout.')
    expect(JSON.stringify(status)).not.toContain('secret')
  })

  it('does not migrate at startup after a restore already settled', async () => {
    let releasePlan: (plan: { moves: { from: string; to: string }[]; projections: [] }) => void = () => undefined
    planMigration.mockImplementation(
      () =>
        new Promise((resolve) => {
          releasePlan = resolve
        })
    )
    const { scheduleFoundationMigration, startRestore, foundationStatus } = await load()
    const folder = await tempMeetings()
    const scheduled = scheduleFoundationMigration({ meetingsFolder: folder })
    await vi.waitFor(() => expect(planMigration).toHaveBeenCalled())
    restoreBrain.mockResolvedValue({ ok: true, kept: [] })
    await startRestore({ meetingsFolder: folder })
    releasePlan({ moves: [{ from: 'notes/a.md', to: 'topics/a.md' }], projections: [] })
    await scheduled
    expect(migrateBrain).not.toHaveBeenCalled()
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Organized')
  })

  it('still reorganizes at startup when the plan has moves and nobody else ran', async () => {
    planMigration.mockResolvedValue({ moves: [{ from: 'notes/a.md', to: 'topics/a.md' }], projections: [] })
    migrateBrain.mockResolvedValue({ ok: true, changed: 1 })
    const { scheduleFoundationMigration, foundationStatus } = await load()
    const folder = await tempMeetings()
    await scheduleFoundationMigration({ meetingsFolder: folder })
    expect(migrateBrain).toHaveBeenCalledTimes(1)
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Organized')
  })

  it('leaves a missing brain organized when startup has nothing to migrate', async () => {
    const { scheduleFoundationMigration, foundationStatus } = await load()
    const folder = await mkdtemp(join(tmpdir(), 'brain-restore-empty-'))
    roots.push(folder)
    await scheduleFoundationMigration({ meetingsFolder: folder })
    expect(migrateBrain).not.toHaveBeenCalled()
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Organized')
  })
})

describe('cloud sync still wins over a stored failure', () => {
  it('shows the sync line while a partial is fresh, then the failure again', async () => {
    restoreBrain.mockResolvedValue({ ok: false, kept: [] })
    const { startRestore, foundationStatus } = await load()
    const folder = await mkdtemp(join(tmpdir(), 'CloudStorage-'))
    roots.push(folder)
    const root = join(folder, '.brain')
    await mkdir(root, { recursive: true })
    await startRestore({ meetingsFolder: folder })
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Could not restore the previous layout.')
    const partial = join(root, 'see.md.tmp')
    await writeFile(partial, 'partial')
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Waiting for cloud sync.')
    await rm(partial)
    expect((await foundationStatus({ meetingsFolder: folder })).line).toBe('Could not restore the previous layout.')
  })
})
