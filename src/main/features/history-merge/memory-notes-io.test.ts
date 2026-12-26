import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dirs = vi.hoisted(() => ({ meetings: '', encrypt: false }))
const saved = vi.hoisted(() => [] as { encrypt: boolean; body: string }[])
const decoded = vi.hoisted(() => ({ text: null as string | null }))
const write = vi.hoisted(() => ({ done: null as (() => void) | null }))

vi.mock('../../store', () => ({
  getSettings: () => ({ meetingsFolder: dirs.meetings, encryptTranscripts: dirs.encrypt })
}))

vi.mock('../../transcripts', () => ({
  ensureMeetingsFolder: async (settings: { meetingsFolder: string }) => settings.meetingsFolder,
  writeSaved: async (_file: string, body: string, encrypt: boolean) => {
    saved.push({ encrypt, body })
    write.done?.()
  },
  decodeSavedMeetingAsync: async () =>
    decoded.text === null ? { ok: false, text: '' } : { ok: true, text: decoded.text }
}))

import { useStorageForTests } from '../../infra/storage/meetings-storage'
import { configureMemoryPartitions } from '../../memory-partition/memory-access'
import type { MemoryPartitions } from '../../memory-partition/memory-partitions'
import { memoryNoteDocument } from './memory-notes'
import { pinnedToAccount, syncUserMemoryNotes } from './memory-notes-io'

const id = 'ab'.repeat(16)
const sentence = 'Use metric units'

describe('memory notes at rest', () => {
  beforeEach(() => {
    dirs.meetings = mkdtempSync(join(tmpdir(), 'metis-memory-notes-'))
    dirs.encrypt = false
    saved.length = 0
    decoded.text = null
    write.done = null
    useStorageForTests()
  })

  afterEach(() => {
    configureMemoryPartitions(null)
    if (dirs.meetings) rmSync(dirs.meetings, { recursive: true, force: true })
  })

  it('passes the encryption switch through and keeps the note free of a path', async () => {
    dirs.encrypt = true
    await syncUserMemoryNotes([{ id, kind: 'preference', text: sentence }])
    expect(saved).toHaveLength(1)
    expect(saved[0].encrypt).toBe(true)
    expect(saved[0].body).toContain(sentence)
    expect(saved[0].body).not.toContain('path')
    expect(saved[0].body).not.toMatch(/[\\/]/)
  })

  it('writes in the clear only when encryption is off', async () => {
    await syncUserMemoryNotes([{ id, kind: 'preference', text: sentence }])
    expect(saved[0].encrypt).toBe(false)
    expect(saved[0].body).toContain(sentence)
  })

  it('leaves an unreadable note in place and does not remove an ask file', async () => {
    const memory = `memory-${id}.md`
    const ask = `ask-c_${id}.md`
    writeFileSync(join(dirs.meetings, memory), 'sealed')
    writeFileSync(join(dirs.meetings, ask), 'ask')
    await syncUserMemoryNotes([{ id, kind: 'preference', text: sentence }])
    expect(saved).toEqual([])
    expect(existsSync(join(dirs.meetings, memory))).toBe(true)
    expect(existsSync(join(dirs.meetings, ask))).toBe(true)
  })

  it('does not rewrite a note that already matches', async () => {
    const item = { id, kind: 'preference' as const, text: sentence }
    const doc = memoryNoteDocument(item)
    expect(doc).toBeTruthy()
    writeFileSync(join(dirs.meetings, `memory-${id}.md`), doc ?? '')
    decoded.text = doc
    await syncUserMemoryNotes([item])
    expect(saved).toEqual([])
  })

  it('rewrites a note whose text changed', async () => {
    const name = `memory-${id}.md`
    writeFileSync(join(dirs.meetings, name), 'old')
    decoded.text = 'old'
    await syncUserMemoryNotes([{ id, kind: 'preference', text: sentence }])
    expect(saved).toHaveLength(1)
    expect(saved[0].body).toContain(sentence)
    expect(saved[0].body).not.toContain('old')
  })

  it('removes a memory note that is no longer listed and leaves the ask file', async () => {
    const memory = `memory-${id}.md`
    const ask = `ask-c_${id}.md`
    writeFileSync(join(dirs.meetings, memory), 'sealed')
    writeFileSync(join(dirs.meetings, ask), 'ask')
    await syncUserMemoryNotes([])
    expect(existsSync(join(dirs.meetings, memory))).toBe(false)
    expect(existsSync(join(dirs.meetings, ask))).toBe(true)
  })

  // Notes are written behind the answer, so another account can be open before the run is done.
  it.each([
    { when: 'before it starts', writes: 0, texts: [sentence] },
    { when: 'between two writes', writes: 1, texts: [sentence, 'Use short answers'] },
    { when: 'before a removal', writes: 1, texts: [sentence] }
  ])('touches nothing more once another account is open $when', async ({ when, writes, texts }) => {
    let open = 'account-a'
    configureMemoryPartitions({
      access: () => ({ status: 'ok', partitionId: open, relRoot: '.brain', legacy: true })
    } as unknown as MemoryPartitions)
    const gone = join(dirs.meetings, `memory-${'cd'.repeat(16)}.md`)
    writeFileSync(gone, 'sealed')
    const items = texts.map((text, i) => ({ id: `${i}`.repeat(32), kind: 'preference', text }))
    const switchAccount = (): void => {
      open = 'account-b'
    }
    if (when !== 'before it starts') write.done = switchAccount
    await expect(
      pinnedToAccount(async () => {
        if (when === 'before it starts') switchAccount()
        await syncUserMemoryNotes(items)
      })
    ).rejects.toMatchObject({ name: 'MemoryClosedError', status: 'stale' })
    expect(saved).toHaveLength(writes)
    expect(existsSync(gone)).toBe(true)
  })
})
