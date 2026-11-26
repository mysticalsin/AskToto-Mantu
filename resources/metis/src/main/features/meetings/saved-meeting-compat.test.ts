import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'
import { useStorageForTests } from '../../infra/storage/meetings-storage'
import { listMeetings, recallRead } from '../../recall'

let testSettings: Settings
vi.mock('electron')
vi.mock('../../store', () => ({ getSettings: () => testSettings }))

describe('meetings saved before this change still load', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-older-meeting-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
  })

  it('reads a whole-second transcript and a minute duration with no duration_ms field', async () => {
    const file = 'older-meeting.md'
    writeFileSync(
      join(folder, file),
      [
        '---',
        'type: meeting-transcript',
        'source: Métis',
        'mode: "meeting"',
        'date: 2026-02-02T10:00:00.000Z',
        'title: "Older notes"',
        'participants: [You, Them]',
        'duration_min: 3',
        'lines: 2',
        'status: ready-for-followup',
        '---',
        '',
        '# Older notes',
        '',
        '## Full transcript',
        '',
        '**[10:00:00] You:** Hello from an older meeting.',
        '',
        '**[10:00:01] Them:** Still here.',
        ''
      ].join('\n')
    )
    const read = await recallRead(file)
    expect(read.ok).toBe(true)
    expect(read.durationMs).toBeUndefined()
    expect(read.lines?.map((line) => line.text)).toEqual(['Hello from an older meeting.', 'Still here.'])
    expect(read.lines?.[1].t).toBeGreaterThan(read.lines?.[0].t ?? 0)
    const row = (await listMeetings()).find((meeting) => meeting.file === file)
    expect(row).toMatchObject({ title: 'Older notes', durationMin: 3 })
  })
})
