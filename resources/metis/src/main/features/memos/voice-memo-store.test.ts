import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createVoiceMemoStore } from './voice-memo-store'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('voice-memo-store', () => {
  it('creates, lists newest-first, searches, and deletes memos via fs/promises', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'metis-memos-'))
    tempDirs.push(dir)
    const store = createVoiceMemoStore(join(dir, 'memos.json'))

    const m1 = await store.create({
      transcript: 'Follow up with Sarah on the cloud pricing sheet before Friday.',
      durationSec: 18,
      source: 'desktop',
      tags: ['pricing', 'follow-up'],
      createdAt: '2026-12-08T09:10:00.000Z'
    })
    const m2 = await store.create({
      title: 'Phone note from client lobby',
      transcript: 'Client prefers phased rollout starting in Montreal.',
      durationSec: 12,
      source: 'phone',
      tags: ['montreal'],
      createdAt: '2026-12-08T11:20:00.000Z'
    })

    expect(m1.title).toContain('Follow up with Sarah')
    const listed = await store.list()
    expect(listed.map((m) => m.id)).toEqual([m2.id, m1.id])

    const hits = await store.search('montreal')
    expect(hits).toHaveLength(1)
    expect(hits[0].id).toBe(m2.id)

    expect(await store.delete(m1.id)).toBe(true)
    expect(await store.delete('missing')).toBe(false)
    expect(await store.list()).toHaveLength(1)
  })

  it('supports optional at-rest cipher encryption', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'metis-memos-enc-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'memos.enc')

    const cipher = {
      encrypt: (plain: string) => Buffer.from(plain, 'utf8').toString('base64'),
      decrypt: (encoded: string) => Buffer.from(encoded, 'base64').toString('utf8')
    }

    const store = createVoiceMemoStore(filePath, { cipher })
    await store.create({
      transcript: 'Confidential deal note for Acme.',
      durationSec: 9,
      source: 'desktop',
      tags: [],
      createdAt: '2026-12-08T10:00:00.000Z'
    })

    const rawOnDisk = await readFile(filePath, 'utf8')
    expect(rawOnDisk).not.toContain('Confidential deal note')

    const reopened = createVoiceMemoStore(filePath, { cipher })
    const items = await reopened.list()
    expect(items).toHaveLength(1)
    expect(items[0].transcript).toBe('Confidential deal note for Acme.')
  })
})
