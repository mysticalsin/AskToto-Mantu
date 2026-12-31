/**
 * Async fs/promises store for Quick Voice Memos (desktop or phone companion).
 *
 * The file is sealed with the injected cipher and written atomically (tmp + rename), one change after the other.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import {
  CreateVoiceMemoInputSchema,
  VoiceMemoRecordSchema,
  type CreateVoiceMemoInput,
  type VoiceMemoRecord
} from '@shared/meeting-workflows'
import { renameWhenFree } from '../../infra/storage/durable-write'

export interface VoiceMemoCipher {
  encrypt(plain: string): string
  decrypt(encoded: string): string
}

export interface VoiceMemoStoreOptions {
  cipher?: VoiceMemoCipher
}

const VoiceMemoFileSchema = z.object({
  version: z.literal(1),
  memos: z.array(VoiceMemoRecordSchema)
})

function deriveTitleFromTranscript(transcript: string): string {
  const singleLine = transcript.replace(/\s+/g, ' ').trim()
  if (!singleLine) return 'Voice memo'
  const firstSentence = singleLine.split(/[.!?](?:\s|$)/)[0]?.trim() || singleLine
  const words = firstSentence.split(/\s+/).slice(0, 8).join(' ')
  return words.length > 80 ? `${words.slice(0, 77).trim()}...` : words
}

export interface VoiceMemoStore {
  create(input: CreateVoiceMemoInput): Promise<VoiceMemoRecord>
  /**
   * Adds many with one write: one write each grows with the square of the count, and a quit part way through would
   * leave some of them behind. An entry the schema refuses is left out and answered with null.
   */
  createMany(inputs: readonly CreateVoiceMemoInput[]): Promise<(VoiceMemoRecord | null)[]>
  list(limit?: number): Promise<VoiceMemoRecord[]>
  delete(id: string): Promise<boolean>
  search(query: string): Promise<VoiceMemoRecord[]>
  /** Seals a readable file left by an earlier version. Nothing to do for a sealed or absent one. */
  sealPlainFile(): Promise<void>
}

export function createVoiceMemoStore(filePath: string, options: VoiceMemoStoreOptions = {}): VoiceMemoStore {
  const { cipher } = options

  // Only a missing file holds no memos. One that is there and cannot be opened throws, so nothing writes over it:
  // the key may be out of reach for a moment only.
  const readState = async (): Promise<{ memos: VoiceMemoRecord[]; plain: boolean }> => {
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { memos: [], plain: false }
      throw error
    }
    // Readable JSON is the file of an earlier version; sealed text never starts with a brace.
    const plain = raw.startsWith('{')
    const text = cipher && !plain ? cipher.decrypt(raw) : raw
    return { memos: VoiceMemoFileSchema.parse(JSON.parse(text)).memos, plain }
  }

  const readAll = async (): Promise<VoiceMemoRecord[]> => (await readState()).memos

  // Two changes at once would each read the same list, and the second write would drop the first one's memo.
  let lastChange: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(change: () => Promise<T>): Promise<T> => {
    const done = lastChange.then(change)
    lastChange = done.catch(() => undefined)
    return done
  }

  const writeAll = async (memos: VoiceMemoRecord[]): Promise<void> => {
    await mkdir(dirname(filePath), { recursive: true })
    const serialized = `${JSON.stringify({ version: 1, memos }, null, 2)}\n`
    const payload = cipher ? cipher.encrypt(serialized) : serialized
    const tmpPath = `${filePath}.${randomUUID()}.tmp`
    await writeFile(tmpPath, payload, 'utf8')
    // The words exist nowhere else yet: a virus scanner's short hold must not cost them.
    await renameWhenFree(tmpPath, filePath)
  }

  const sortNewestFirst = (memos: VoiceMemoRecord[]): VoiceMemoRecord[] =>
    [...memos].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))

  const toRecord = (rawInput: CreateVoiceMemoInput): VoiceMemoRecord => {
    const input = CreateVoiceMemoInputSchema.parse(rawInput)
    return VoiceMemoRecordSchema.parse({
      id: `memo-${randomUUID().slice(0, 12)}`,
      createdAt: input.createdAt ?? new Date().toISOString(),
      durationSec: input.durationSec,
      transcript: input.transcript,
      title: input.title ?? deriveTitleFromTranscript(input.transcript),
      source: input.source,
      tags: input.tags
    })
  }

  const add = (records: VoiceMemoRecord[]): Promise<void> =>
    inTurn(async () => {
      const existing = await readAll()
      await writeAll(sortNewestFirst([...records, ...existing]))
    })

  return {
    async create(rawInput): Promise<VoiceMemoRecord> {
      const record = toRecord(rawInput)
      await add([record])
      return record
    },

    async createMany(inputs): Promise<(VoiceMemoRecord | null)[]> {
      const records = inputs.map((input) => {
        try {
          return toRecord(input)
        } catch {
          return null
        }
      })
      const accepted = records.filter((record) => record !== null)
      if (accepted.length > 0) await add(accepted)
      return records
    },

    async list(limit?: number): Promise<VoiceMemoRecord[]> {
      const sorted = sortNewestFirst(await readAll())
      if (typeof limit === 'number' && limit >= 0) {
        return sorted.slice(0, limit)
      }
      return sorted
    },

    delete(id): Promise<boolean> {
      return inTurn(async () => {
        const existing = await readAll()
        const filtered = existing.filter((m) => m.id !== id)
        if (filtered.length === existing.length) return false
        await writeAll(filtered)
        return true
      })
    },

    sealPlainFile(): Promise<void> {
      return inTurn(async () => {
        if (!cipher) return
        const { memos, plain } = await readState()
        if (plain) await writeAll(memos)
      })
    },

    async search(query): Promise<VoiceMemoRecord[]> {
      const q = query.trim().toLowerCase()
      const all = sortNewestFirst(await readAll())
      if (!q) return all
      return all.filter((memo) => {
        if (memo.title.toLowerCase().includes(q)) return true
        if (memo.transcript.toLowerCase().includes(q)) return true
        return memo.tags.some((tag) => tag.toLowerCase().includes(q))
      })
    }
  }
}
