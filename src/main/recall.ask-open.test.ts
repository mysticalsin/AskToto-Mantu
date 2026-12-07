import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'

let testSettings: Settings
vi.mock('electron')
vi.mock('./store', () => ({ getSettings: () => testSettings }))

import { useStorageForTests } from './infra/storage/meetings-storage'
import { recallRead } from './recall'
import { readSavedMeeting } from './history-actions'
import { askHistoryDocument } from './features/history-merge/ask-document'

const id = `c_${'ab'.repeat(16)}`
const marker = '<!-- metis-speech-provenance:v1 -->'
const answer = 'Here is the answer.'

describe('opening an ask from History', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'metis-ask-open-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
  })

  it('shows turns when a user turn contains a speech-frame marker, and export does not reject', async () => {
    const document = askHistoryDocument({
      id,
      updatedAt: 1_700_000_000_000,
      turns: [
        { seq: 1, role: 'user', text: marker },
        { seq: 2, role: 'assistant', text: answer }
      ],
      attachments: []
    })
    expect(document).not.toBeNull()
    const file = `ask-${id}.md`
    writeFileSync(join(folder, file), document!)

    const opened = await recallRead(file)
    expect(opened).toMatchObject({ ok: true, title: marker, lines: [] })
    expect(opened.ok && opened.recap).toBe(`user: ${marker}\nassistant: ${answer}`)

    const exported = await readSavedMeeting(folder, file)
    expect(exported).toContain(answer)
    expect(exported).toContain('type: ask')
    expect(exported).toContain(marker)
  })

  it('shows a clean ask as turns, not an empty meeting recap', async () => {
    const document = askHistoryDocument({
      id,
      updatedAt: 1_700_000_000_000,
      turns: [
        { seq: 1, role: 'user', text: 'What is the total?' },
        { seq: 2, role: 'assistant', text: answer }
      ],
      attachments: []
    })
    const file = `ask-${id}.md`
    writeFileSync(join(folder, file), document!)

    const opened = await recallRead(file)
    expect(opened).toMatchObject({ ok: true, title: 'What is the total?', lines: [] })
    expect(opened.ok && opened.recap).toBe(`user: What is the total?\nassistant: ${answer}`)
  })

  it('orders turns by seq when the file stored them out of order', async () => {
    const payload = JSON.stringify({
      turns: [
        { seq: 2, role: 'assistant', text: answer },
        { seq: 1, role: 'user', text: 'What is the total?' }
      ],
      attachments: []
    })
    const document = [
      '---',
      'type: ask',
      `conversation_id: ${id}`,
      'title: "What is the total?"',
      'date: "2023-11-14T22:13:20.000Z"',
      'mode: ask',
      'duration_min: 0',
      'turn_count: 2',
      'attachment_count: 0',
      '---',
      '',
      payload,
      ''
    ].join('\n')
    const file = `ask-${id}.md`
    writeFileSync(join(folder, file), document)

    const opened = await recallRead(file)
    expect(opened.ok && opened.recap).toBe(`user: What is the total?\nassistant: ${answer}`)
  })

  it('does not refuse an ask whose body is not a turn list but contains the marker', async () => {
    const file = `ask-${id}.md`
    writeFileSync(
      join(folder, file),
      ['---', 'type: ask', 'title: "broken"', '---', '', marker, ''].join('\n')
    )
    const opened = await recallRead(file)
    expect(opened).toMatchObject({ ok: true, title: 'broken', lines: [], recap: '' })
    await expect(readSavedMeeting(folder, file)).resolves.toContain(marker)
  })
})
