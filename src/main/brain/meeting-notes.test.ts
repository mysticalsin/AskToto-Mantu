import { createHash } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'
import { configureMeetingSpeechReadLimitBytes } from '../features/meetings/meeting-speech'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { meetingNotesLines } from './meeting-notes'

vi.mock('electron')

const SAVED = [
  '## Decisions',
  '- The contract is signed.',
  '- Ship it!',
  '## Action items',
  '- Send the deck. (Alex)',
  '- Book the room.',
  '## Overview',
  'All good.',
  ''
].join('\n')

let folder: string

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'metis-notes-')))
  useStorageForTests()
  configureMeetingSpeechReadLimitBytes(1024 * 1024)
})

afterEach(() => {
  configureMeetingSpeechReadLimitBytes(undefined)
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

describe('meetingNotesLines', () => {
  it('joins saved lines that end with a full stop without doubling it', async () => {
    writeFileSync(join(folder, 'sync.md'), SAVED)
    const sourceDigest = createHash('sha256').update(SAVED).digest('hex')
    const lines = await meetingNotesLines(
      { meetingsFolder: folder } as Settings,
      [{ file: 'sync.md', date: '2026-01-05', title: 'Sync' }],
      { 'sync.md': { at: 1, ok: true, sourceDigest } }
    )
    expect(lines).toEqual([
      '- Notes of "Sync" (2026-01-05): Decisions: The contract is signed; Ship it! ' +
        'Action items: Send the deck (Alex); Book the room. Overview: All good.'
    ])
  })
})
