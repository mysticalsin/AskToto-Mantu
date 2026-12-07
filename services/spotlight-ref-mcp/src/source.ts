import { z } from 'zod'
import type { ParsedQuery } from './query'

/** One reference project. Strings are already cleaned and capped. `fictitious` is a fixture marker only. */
export interface Reference {
  id: string
  client: string
  project: string
  sector: string
  country: string
  year: number
  topics: string[]
  summary: string
  outcome: string
  fictitious?: boolean
}

/**
 * The only seam a later data source (D-SPOT-01) has to implement.
 * `search` returns the best matches first, already limited.
 */
export interface ReferenceSource {
  search(query: ParsedQuery, limit: number): Promise<Reference[]>
  get(id: string): Promise<Reference | null>
}

const HOSTILE = /[\p{Cc}\p{Cf}]/gu

/** Cut on a UTF-16 boundary so a surrogate pair is never split. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text
  let end = max
  const code = text.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end -= 1
  return text.slice(0, end).trimEnd()
}

/** Trim, strip control and bidi characters, collapse whitespace, then cap. */
export function cleanField(raw: string, max: number): string {
  const stripped = raw.normalize('NFKC').replace(HOSTILE, '').replace(/\s+/g, ' ').trim()
  return cut(stripped, max)
}

const textField = (max: number) =>
  z
    .string()
    .transform((value) => cleanField(value, max))
    .refine((value) => value.length > 0)

export const ReferenceSchema = z
  .object({
    id: z
      .string()
      .transform((value) => cleanField(value, 64))
      .refine((value) => /^[A-Za-z0-9_-]{1,64}$/.test(value)),
    client: textField(80),
    project: textField(120),
    sector: textField(60),
    country: textField(60),
    year: z.number().int().min(1990).max(2100),
    topics: z.array(textField(64)).min(1).max(12),
    summary: textField(600),
    outcome: textField(400),
    fictitious: z.boolean().optional()
  })
  .strict()

export type ReferenceInput = z.infer<typeof ReferenceSchema>

export function toReference(row: ReferenceInput): Reference {
  return {
    id: row.id,
    client: row.client,
    project: row.project,
    sector: row.sector,
    country: row.country,
    year: row.year,
    topics: row.topics,
    summary: row.summary,
    outcome: row.outcome,
    ...(row.fictitious === undefined ? {} : { fictitious: row.fictitious })
  }
}
