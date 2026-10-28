import { describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'

const store = vi.hoisted(() => ({
  loadIndexForStatus: vi.fn(),
  loadGraph: vi.fn(),
  loadPerson: vi.fn(),
  loadAccount: vi.fn(),
  loadDeal: vi.fn(),
  loadEntitySlugs: vi.fn(),
  loadEntitySlugsOrNull: vi.fn(),
  loadMeetingExtraction: vi.fn(),
  loadMeetingExtractionSlugs: vi.fn()
}))
vi.mock('./store', () => store)
vi.mock('../transcripts', () => ({ resolveMeetingsFolder: () => '/tmp/none' }))

import { readBrainDashboard } from './dashboard-read'

const settings = {} as Settings

/**
 * STRESS-D1: when the storage gateway cannot list the entity folders (too many concurrent reads, a cloud-only
 * folder), the dashboard read must FAIL so Mantu Intelligence says it could not read the brain and offers
 * "Try again". It used to return an empty brain, which the screen worded as "not enough data yet".
 */
describe('readBrainDashboard when the brain cannot be listed [STRESS-D1]', () => {
  const healthy = () => {
    store.loadIndexForStatus.mockResolvedValue({ ingested: {} })
    store.loadGraph.mockResolvedValue({ nodes: [], edges: [] })
    store.loadEntitySlugsOrNull.mockResolvedValue([])
    store.loadMeetingExtractionSlugs.mockResolvedValue([])
  }

  it('an empty but readable brain still reads as empty', async () => {
    healthy()
    const read = await readBrainDashboard(settings)
    expect(read.people).toEqual([])
  })

  it('an unlistable entity folder rejects with a plain-language message instead of returning an empty brain', async () => {
    healthy()
    store.loadEntitySlugsOrNull.mockImplementation(async (_s: Settings, kind: string) => (kind === 'deal' ? null : []))
    await expect(readBrainDashboard(settings)).rejects.toThrow(/couldn't read your brain/i)
  })

  it('an unlistable meetings folder rejects the same way', async () => {
    healthy()
    store.loadMeetingExtractionSlugs.mockResolvedValue(null)
    await expect(readBrainDashboard(settings)).rejects.toThrow(/couldn't read your brain/i)
  })
})
