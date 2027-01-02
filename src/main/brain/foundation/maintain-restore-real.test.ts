import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { Settings } from '@shared/ipc'
import { BRAIN_STRUCTURE_IPC } from '@shared/brain-structure'
import { foundationStatus, startRestore } from './maintain'
import { migrateBrain } from './migrate'
import { registerBrainStructureIpc } from '../../ipc/brain-structure-ipc'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

const roots: string[] = []
const WHEN = { now: () => new Date('2026-04-02T15:04:05.000Z') } as const

async function tempMeetings(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'brain-restore-real-'))
  roots.push(folder)
  await mkdir(join(folder, '.brain'), { recursive: true })
  return folder
}

/** A map that is there and cannot be read: a reorganize ran, and nothing says what it moved. */
async function damagedMap(folder: string): Promise<void> {
  await mkdir(join(folder, '.brain', '.metis'), { recursive: true })
  await writeFile(join(folder, '.brain', '.metis', 'migration-map.json'), '{ not a map')
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((folder) => rm(folder, { recursive: true, force: true })))
})

describe('real restoreBrain outcomes', () => {
  it('has nothing to restore when nothing was reorganized', async () => {
    const view = await startRestore({ meetingsFolder: await tempMeetings() })
    expect(view.ok).toBe(true)
    expect(view.line).toBe('Organized')
  })

  it('shows an error when the migration map cannot be read', async () => {
    const folder = await tempMeetings()
    await damagedMap(folder)
    const view = await startRestore({ meetingsFolder: folder })
    expect(view.ok).toBe(false)
    expect(view.line).toBe('Could not restore the previous layout.')
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.ok).toBe(false)
    expect(status.line).toBe('Could not restore the previous layout.')
    expect(status.line).not.toBe('Organized')
  })

  it('says the layout may be incomplete when a file cannot move back', async () => {
    const folder = await tempMeetings()
    const root = join(folder, '.brain')
    await mkdir(join(root, 'notes'), { recursive: true })
    await writeFile(join(root, 'notes/see.md'), '# Note\n\nA topic.\n')
    const migrated = await migrateBrain(root, WHEN)
    expect(migrated.ok).toBe(true)
    await writeFile(join(root, 'notes/see.md'), '# Note\n\nA different topic.\n')
    const view = await startRestore({ meetingsFolder: folder })
    expect(await readFile(join(root, 'notes/see-2.md'), 'utf8')).toContain('A topic.')
    expect(view.ok).toBe(false)
    expect(view.line).toBe('The layout may be incomplete.')
    expect(view.items).toEqual([])
    expect(JSON.stringify(view)).not.toContain('see-2')
    const status = await foundationStatus({ meetingsFolder: folder })
    expect(status.line).toBe('The layout may be incomplete.')
    expect(status.ok).toBe(false)
  })

  it('returns the settled failure from the settings IPC', async () => {
    const folder = await tempMeetings()
    await damagedMap(folder)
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
    const handler = handlers.get(BRAIN_STRUCTURE_IPC)
    if (!handler) throw new Error('missing handler')
    const view = await handler({} as IpcMainInvokeEvent, { op: 'restore' })
    expect(view).toMatchObject({
      ok: false,
      line: 'Could not restore the previous layout.'
    })
    expect((view as { line: string }).line).not.toBe('Restoring the previous layout.')
    expect((view as { line: string }).line).not.toBe('Organized')
    const status = await handler({} as IpcMainInvokeEvent, { op: 'status' })
    expect(status).toMatchObject({ ok: false, line: 'Could not restore the previous layout.' })
  })
})
