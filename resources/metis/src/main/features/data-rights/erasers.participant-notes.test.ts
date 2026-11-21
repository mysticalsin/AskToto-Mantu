/** CAP-41: the participant notes filed under Inbox/ in the meetings folder are erased, and only those. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { dataStoresFor } from '@shared/data-store-inventory'
import { createProductionErasers, type ErasureHost } from './erasers'

const roots: string[] = []
afterEach(() => {
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true })
})

const ID_A = 'a'.repeat(32)
const ID_B = 'b'.repeat(32)

function setup(remote?: () => Promise<'erased' | 'nothing' | 'failed' | 'not-configured'>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-participant-notes-')))
  roots.push(root)
  const meetings = join(root, 'Meetings')
  mkdirSync(join(meetings, 'Inbox'), { recursive: true })
  const noop = (): never => {
    throw new Error('not called')
  }
  const host = {
    userData: () => join(root, 'userData'),
    partitionId: () => 'a1'.repeat(12),
    meetingsFolder: () => meetings,
    brainRoot: noop,
    deleteMeetings: noop,
    meetingCount: noop,
    purgeBrain: noop,
    removeWiki: noop,
    purgeGraph: noop,
    clearArtifacts: noop,
    clearHistoryCache: noop,
    clearTaskBrowserProfile: noop,
    purgeOperatorQueue: noop,
    clearMainLog: async () => undefined,
    clearRendererStorage: async () => undefined,
    runCredentialCleanup: noop,
    ...(remote ? { eraseOperatorMeetingData: remote } : {})
  } as unknown as ErasureHost
  return { meetings, inbox: join(meetings, 'Inbox'), eraser: createProductionErasers(host)['participant-notes']! }
}

describe('participant notes erasure', () => {
  it('is a delete row in phase 2 (a source, with the meetings)', () => {
    expect(dataStoresFor('delete').find((e) => e.id === 'participant-notes')?.phase).toBe(2)
  })

  it('removes the delivered notes and leaves every other file alone', async () => {
    const t = setup()
    writeFileSync(join(t.inbox, `participant-notes-${ID_A}.md`), 'synthetic')
    writeFileSync(join(t.inbox, `participant-notes-${ID_B}.md`), 'synthetic')
    writeFileSync(join(t.inbox, 'my-own-note.md'), 'synthetic')
    writeFileSync(join(t.meetings, 'README.md'), 'synthetic')
    expect(await t.eraser.present?.()).toBe(true)
    expect(await t.eraser.erase()).toEqual({ outcome: 'erased', count: 2 })
    expect(readdirSync(t.inbox)).toEqual(['my-own-note.md'])
    expect(existsSync(join(t.meetings, 'README.md'))).toBe(true)
    expect(await t.eraser.present?.()).toBe(false)
    expect(await t.eraser.erase()).toEqual({ outcome: 'nothing', count: 0 })
  })

  it('reports nothing when there is no Inbox folder', async () => {
    const t = setup()
    rmSync(t.inbox, { recursive: true })
    expect(await t.eraser.present?.()).toBe(false)
    expect(await t.eraser.erase()).toEqual({ outcome: 'nothing', count: 0 })
  })

  it('also erases the Operator-side data (CAP41-H1 G4): a remote erasure counts, a remote failure fails the row', async () => {
    const erased = setup(async () => 'erased')
    expect(await erased.eraser.erase()).toEqual({ outcome: 'erased', count: 0 })
    const failed = setup(async () => 'failed')
    writeFileSync(join(failed.inbox, `participant-notes-${ID_A}.md`), 'synthetic')
    expect(await failed.eraser.erase()).toEqual({ outcome: 'failed', count: 1 })
    expect(readdirSync(failed.inbox)).toEqual([])
    const threw = setup(async () => {
      throw new Error('offline')
    })
    expect((await threw.eraser.erase()).outcome).toBe('failed')
    const none = setup(async () => 'nothing')
    expect(await none.eraser.erase()).toEqual({ outcome: 'nothing', count: 0 })
  })
})
