import { z } from 'zod'
import { RESULT_LIMIT, referenceTitle, referenceWhy, scoreReference } from './rank'
import { parseQuery } from './query'
import type { Reference, ReferenceSource } from './source'

export interface ToolText {
  type: 'text'
  text: string
}

export interface ToolResult {
  content: ToolText[]
  isError?: boolean
}

const SearchArgs = z.object({ query: z.string().min(1).max(600) }).strict()
const GetArgs = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }).strict()

const SEARCH_DESCRIPTION = [
  'Search reference projects.',
  'Pass a company, comma-separated topic tags, "company; tag, tag", or a free-text question.',
  'Returns JSON {"results":[{"id","title","why"}]} with at most 5 items.',
  'No match returns {"results":[]}.'
].join(' ')

export const TOOLS = [
  {
    name: 'search_references',
    description: SEARCH_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 600 }
      },
      required: ['query'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  },
  {
    name: 'get_reference',
    description: 'Fetch one reference project by id. Unknown ids return an error.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_-]{1,64}$' }
      },
      required: ['id'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  }
]

function invalid(): ToolResult {
  return { isError: true, content: [{ type: 'text', text: 'invalid arguments' }] }
}

function publicReference(ref: Reference): Omit<Reference, 'fictitious'> {
  return {
    id: ref.id,
    client: ref.client,
    project: ref.project,
    sector: ref.sector,
    country: ref.country,
    year: ref.year,
    topics: ref.topics,
    summary: ref.summary,
    outcome: ref.outcome
  }
}

export function createHandlers(source: ReferenceSource): {
  search_references: (args: unknown) => Promise<ToolResult>
  get_reference: (args: unknown) => Promise<ToolResult>
} {
  return {
    async search_references(args) {
      const parsedArgs = SearchArgs.safeParse(args)
      if (!parsedArgs.success) return invalid()
      const query = parsedArgs.data.query.trim()
      if (!query) return { content: [{ type: 'text', text: JSON.stringify({ results: [] }) }] }
      const parsed = parseQuery(query)
      const hits = await source.search(parsed, RESULT_LIMIT)
      const results = hits.slice(0, RESULT_LIMIT).map((ref) => {
        const score = scoreReference(ref, parsed)
        return { id: ref.id, title: referenceTitle(ref), why: referenceWhy(ref, score) }
      })
      return { content: [{ type: 'text', text: JSON.stringify({ results }) }] }
    },
    async get_reference(args) {
      const parsedArgs = GetArgs.safeParse(args)
      if (!parsedArgs.success) return invalid()
      const row = await source.get(parsedArgs.data.id)
      if (!row) return { isError: true, content: [{ type: 'text', text: 'not found' }] }
      return { content: [{ type: 'text', text: JSON.stringify(publicReference(row)) }] }
    }
  }
}
