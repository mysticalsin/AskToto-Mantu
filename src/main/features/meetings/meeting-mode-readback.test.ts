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

function file(name: string, mode: string, title: string, callType?: string): void {
  const call = callType ? `\ncall_type: "${callType}"` : ''
  writeFileSync(
    join(testSettings.meetingsFolder, name),
    [
      '---',
      'type: meeting-transcript',
      'source: Métis',
      `mode: "${mode}"`,
      'date: 2026-02-02T10:00:00.000Z',
      `title: "${title}"${call}`,
      'participants: [You, Them]',
      'duration_min: 3',
      'lines: 1',
      'status: ready-for-followup',
      '---',
      '',
      `# ${title}`,
      '',
      '## Full transcript',
      '',
      '**[10:00:00] You:** Synthetic line.',
      ''
    ].join('\n')
  )
}

describe('History and Recall return the one classified mode', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-mode-readback-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
  })

  it('replaces a generic stored mode with the title, and keeps an explicit mode', async () => {
    file('interview.md', 'general', 'Candidate interview')
    file('meeting-interview.md', 'meeting', 'Candidate interview')
    file('sales.md', 'sales', 'Candidate interview')
    file('labelled.md', 'sales', 'Sync', 'recruiting/screening')
    const opened = await recallRead('interview.md')
    expect(opened).toMatchObject({ ok: true, mode: 'interview' })
    expect(await recallRead('meeting-interview.md')).toMatchObject({ ok: true, mode: 'interview' })
    expect(await recallRead('sales.md')).toMatchObject({ ok: true, mode: 'sales' })
    expect(await recallRead('labelled.md')).toMatchObject({ ok: true, mode: 'interview' })
    const rows = await listMeetings()
    const modeOf = (name: string) => rows.find((row) => row.file === name)?.mode
    expect(modeOf('interview.md')).toBe('interview')
    expect(modeOf('meeting-interview.md')).toBe('interview')
    expect(modeOf('sales.md')).toBe('sales')
    expect(modeOf('labelled.md')).toBe('interview')
  })
})
