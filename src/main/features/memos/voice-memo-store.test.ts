import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const refusals = vi.hoisted(() => [] as string[])
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: async (from: string, to: string) => {
      const code = refusals.shift()
      if (code) throw Object.assign(new Error('held by a virus scanner'), { code })
      await real.rename(from, to)
    }
  }
})

import { createVoiceMemoStore } from './voice-memo-store'

const realPlatform = process.platform
/** Windows, where another program holds the next file for a moment. */
function heldOnWindows(...codes: string[]): void {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  refusals.push(...codes)
}
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  refusals.length = 0
})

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

  const note = (transcript: string) => ({ transcript, durationSec: 3, source: 'desktop' as const, tags: [] })

  async function memoPath(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'metis-memos-'))
    tempDirs.push(dir)
    return join(dir, 'memos.json')
  }

  const base64 = {
    encrypt: (plain: string) => Buffer.from(plain, 'utf8').toString('base64'),
    decrypt: (encoded: string) => Buffer.from(encoded, 'base64').toString('utf8')
  }

  it('never writes over a file it cannot open', async () => {
    const filePath = await memoPath()
    await createVoiceMemoStore(filePath, { cipher: base64 }).create(note('Earlier note.'))
    const before = await readFile(filePath, 'utf8')
    const locked = createVoiceMemoStore(filePath, {
      cipher: {
        encrypt: base64.encrypt,
        decrypt: () => {
          throw new Error('no key')
        }
      }
    })

    await expect(locked.create(note('New note.'))).rejects.toThrow()
    await expect(locked.delete('memo-x')).rejects.toThrow()
    await expect(locked.sealPlainFile()).rejects.toThrow()
    expect(await readFile(filePath, 'utf8')).toBe(before)
  })

  it('keeps the words when Windows holds the file for a moment', async () => {
    const store = createVoiceMemoStore(await memoPath(), { cipher: base64 })
    heldOnWindows('EBUSY', 'EPERM')
    await store.create(note('Call back on Friday.'))
    expect((await store.list()).map((memo) => memo.transcript)).toEqual(['Call back on Friday.'])
  })

  it('keeps both of two memos saved at the same time', async () => {
    const store = createVoiceMemoStore(await memoPath(), { cipher: base64 })
    await Promise.all([store.create(note('First.')), store.create(note('Second.'))])
    expect(await store.list()).toHaveLength(2)
  })
})
