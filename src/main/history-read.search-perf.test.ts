import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'

let testSettings: Settings
vi.mock('electron')
vi.mock('./store', () => ({ getSettings: () => testSettings }))

import { cachedMeeting } from './history-cache'
import { clearHistoryReadCache, listMeetings, searchMeetings } from './history-read'
import { useStorageForTests } from './infra/storage/meetings-storage'

const FILE = '2026-01-05_100000-acme.md'

describe('History search pre-folded metadata cache', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    clearHistoryReadCache()
    folder = mkdtempSync(join(tmpdir(), 'metis-search-perf-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    clearHistoryReadCache()
    rmSync(folder, { recursive: true, force: true })
  })

  it('caches pre-folded title and participants so warm searches avoid refolding every row', async () => {
    const text = [
      '---',
      'type: meeting-transcript',
      'title: "Réunion Acme"',
      'date: "2026-01-05T10:00:00.000Z"',
      'participants: [You, Zoé]',
      '---',
      '',
      '## Full transcript',
      '',
      'Budget discussion for qvRareToken.',
      ''
    ].join('\n')
    const fullPath = join(folder, FILE)
    writeFileSync(fullPath, text)

    await listMeetings()
    const st = statSync(fullPath)
    const hit = cachedMeeting(fullPath, { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size }) as
      | { foldedTitle?: string; foldedParticipants?: string }
      | undefined

    expect(hit?.foldedTitle).toBe('reunion acme')
    expect(hit?.foldedParticipants).toBe('you zoe')
    expect((await searchMeetings('reunion')).total).toBe(1)
    expect((await searchMeetings('zoe')).total).toBe(1)
    expect((await searchMeetings('qvraretoken')).total).toBe(1)
  })
})
