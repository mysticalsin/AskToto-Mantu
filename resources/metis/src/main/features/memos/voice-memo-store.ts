/**
 * Async fs/promises store for Quick Voice Memos (desktop or phone companion).
 *
 * Supports optional at-rest encryption via an injected cipher (e.g. Electron
 * safeStorage / AES-GCM wrapper) and uses atomic tmp + rename writes.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import {
  CreateVoiceMemoInputSchema,
  VoiceMemoRecordSchema,
  type CreateVoiceMemoInput,
  type VoiceMemoRecord
} from '@shared/meeting-workflows'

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
  list(limit?: number): Promise<VoiceMemoRecord[]>
  delete(id: string): Promise<boolean>
  search(query: string): Promise<VoiceMemoRecord[]>
}

export function createVoiceMemoStore(
  filePath: string,
  options: VoiceMemoStoreOptions = {}
): VoiceMemoStore {
  const { cipher } = options

  const readAll = async (): Promise<VoiceMemoRecord[]> => {
    try {
      const raw = await readFile(filePath, 'utf8')
      const decoded = cipher ? cipher.decrypt(raw) : raw
      const parsed = VoiceMemoFileSchema.safeParse(JSON.parse(decoded))
      if (!parsed.success) return []
      return parsed.data.memos
    } catch {
      return []
    }
  }

  const writeAll = async (memos: VoiceMemoRecord[]): Promise<void> => {
    await mkdir(dirname(filePath), { recursive: true })
    const serialized = `${JSON.stringify({ version: 1, memos }, null, 2)}\n`
    const payload = cipher ? cipher.encrypt(serialized) : serialized
    const tmpPath = `${filePath}.${randomUUID()}.tmp`
    await writeFile(tmpPath, payload, 'utf8')
    await rename(tmpPath, filePath)
  }

  const sortNewestFirst = (memos: VoiceMemoRecord[]): VoiceMemoRecord[] =>
    [...memos].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))

  return {
    async create(rawInput): Promise<VoiceMemoRecord> {
      const input = CreateVoiceMemoInputSchema.parse(rawInput)
      const record: VoiceMemoRecord = VoiceMemoRecordSchema.parse({
        id: `memo-${randomUUID().slice(0, 12)}`,
        createdAt: input.createdAt ?? new Date().toISOString(),
        durationSec: input.durationSec,
        transcript: input.transcript,
        title: input.title ?? deriveTitleFromTranscript(input.transcript),
        source: input.source,
        tags: input.tags
      })
      const existing = await readAll()
      await writeAll(sortNewestFirst([record, ...existing]))
      return record
    },

    async list(limit?: number): Promise<VoiceMemoRecord[]> {
      const sorted = sortNewestFirst(await readAll())
      if (typeof limit === 'number' && limit >= 0) {
        return sorted.slice(0, limit)
      }
      return sorted
    },

    async delete(id): Promise<boolean> {
      const existing = await readAll()
      const filtered = existing.filter((m) => m.id !== id)
      if (filtered.length === existing.length) return false
      await writeAll(filtered)
      return true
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
