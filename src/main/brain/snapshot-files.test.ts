import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { DealEntitySchema } from '@shared/brain'
import { cacheMeeting, cacheStamp, clearCachedMeetings } from '../history-cache'
import { writeDeal } from './store'
import { computeAttention } from './attention'
import { clearDashboardSnapshotCache, readBrainDashboard } from './dashboard-read'
import { createDatalessDetector } from '../infra/storage/dataless'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'

vi.mock('electron')

const COUNT = 40

describe('a cold read asks the cloud-file check about all files at once', () => {
  let folder: string
  let s: Settings
  let asked: number[]
  let probedPaths: string[]

  beforeEach(async () => {
    clearCachedMeetings()
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-snapshot-files-'))
    s = { meetingsFolder: folder, encryptTranscripts: false } as Settings
    for (let i = 0; i < COUNT; i++) {
      await writeDeal(s, `deal-${i}`, DealEntitySchema.parse({ id: `deal-${i}`, name: `Deal ${i}` }))
      writeFileSync(join(folder, `meeting-${i}.md`), `---\ntype: meeting-transcript\n---\n\nhello\n`)
    }
    await writeDeal(s, 'cloud-only', DealEntitySchema.parse({ id: 'cloud-only', name: 'Cloud Deal' }))
    asked = []
    probedPaths = []
    useStorageForTests({
      detector: createDatalessDetector(async (paths) => {
        asked.push(paths.length)
        probedPaths.push(...paths)
        return paths.map((path) => (path.includes('cloud-only') ? 'dataless' : 'local'))
      })
    })
    clearDashboardSnapshotCache()
  })
  afterEach(async () => {
    clearCachedMeetings()
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('the dashboard and the attention list together cost one check, and a cloud-only file stays out', async () => {
    const [dashboard] = await Promise.all([readBrainDashboard(s), computeAttention(s)])

    expect(asked).toHaveLength(1)
    expect(dashboard.deals).toHaveLength(COUNT)
    expect(dashboard.deals.map((d) => d.id)).not.toContain('cloud-only')
  })

  it('skips meetings already cached by History so cold Intelligence does not re-stat them', async () => {
    const stamp = cacheStamp()
    for (let i = 0; i < COUNT; i++) {
      const file = `meeting-${i}.md`
      const fullPath = join(folder, file)
      const st = statSync(fullPath)
      cacheMeeting(
        fullPath,
        stamp,
        { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size },
        { file, title: `Meeting ${i}`, date: '2026-01-01', mode: 'general', durationMin: 1, participants: [] },
        'hello',
        undefined,
        false
      )
    }

    const dashboard = await readBrainDashboard(s)

    expect(dashboard.deals).toHaveLength(COUNT)
    expect(probedPaths.filter((p) => p.endsWith('.md'))).toEqual([])
  })
})
