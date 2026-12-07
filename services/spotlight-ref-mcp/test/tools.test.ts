import { describe, expect, it } from 'vitest'
import type { CallData, CallInput } from '../../../src/main/features/custom-mcp/custom-mcp-service'
import type { Registration } from '../../../src/main/features/custom-mcp/registry'
import type { CustomMcpResponse } from '../../../src/shared/custom-mcp'
import { createCoachSources } from '../../../src/main/features/live-coach/coach-sources'
import { createFileSource } from '../src/file-source'
import { parseQuery } from '../src/query'
import type { Reference, ReferenceSource } from '../src/source'
import { createHandlers } from '../src/tools'
import { FIXTURE } from './helpers'

const COACH = 'Aldermoor Logistics; warehouse automation, approvals'
const REG_ID = `cmcp-${'a'.repeat(24)}`

function text(result: { content: { text: string }[]; isError?: boolean }): string {
  return result.content[0]?.text ?? ''
}

function resultsOf(result: { content: { text: string }[]; isError?: boolean }): {
  id: string
  title: string
  why: string
}[] {
  const body = JSON.parse(text(result)) as { results: { id: string; title: string; why: string }[] }
  return body.results
}

describe('search_references on the fictitious fixture', () => {
  const loaded = createFileSource(FIXTURE, () => undefined)
  const handlers = createHandlers(loaded.source)

  it('ranks the Aldermoor yard project first for the coach grammar', async () => {
    const rows = resultsOf(await handlers.search_references({ query: COACH }))
    expect(rows[0]).toMatchObject({
      id: 'aldermoor-yard-2024',
      title: 'Aldermoor Logistics · Yard gate automation'
    })
    expect(rows[0]?.why).toContain('Same client')
    expect(rows[0]?.why).toContain('2024')
    expect(rows[0]?.why.length).toBeLessThanOrEqual(120)
    expect(rows[0]?.title.length).toBeLessThanOrEqual(80)
    expect(rows.map((row) => row.id)).not.toContain('brambleford-silo-2023')
  })

  it('ranks tag overlap when the query is tags only', async () => {
    const rows = resultsOf(await handlers.search_references({ query: 'warehouse automation, approvals' }))
    expect(rows.map((row) => row.id)).toEqual([
      'aldermoor-yard-2024',
      'brambleford-silo-2023',
      'cinderwell-permit-2021'
    ])
  })

  it('returns only that client for a company-only query, newer project first', async () => {
    const rows = resultsOf(await handlers.search_references({ query: 'Aldermoor Logistics' }))
    expect(rows.map((row) => row.id)).toEqual(['aldermoor-yard-2024', 'aldermoor-dock-2022'])
  })

  it('answers free text from topic words', async () => {
    const rows = resultsOf(
      await handlers.search_references({ query: 'which project used warehouse automation and approvals?' })
    )
    expect(rows[0]?.id).toBe('aldermoor-yard-2024')
    expect(rows.length).toBeGreaterThan(0)
  })

  it('caps the list at 5', async () => {
    const rows = resultsOf(await handlers.search_references({ query: 'field trial, operations' }))
    expect(rows.length).toBe(5)
    expect(new Set(rows.map((row) => row.id)).size).toBe(5)
  })

  it('does not treat a letter fragment as a topic', async () => {
    const rows = resultsOf(await handlers.search_references({ query: 'ware, house' }))
    expect(rows).toEqual([])
  })

  it('counts a repeated tag once and does not echo it twice', async () => {
    const rows = resultsOf(await handlers.search_references({ query: 'approvals, approvals' }))
    const why = rows.find((row) => row.id === 'aldermoor-yard-2024')?.why ?? ''
    expect(why.split('approvals').length - 1).toBe(1)
    expect(rows[0]?.id).toBe('aldermoor-yard-2024')
  })

  it('returns an empty list for an unknown company and never an error', async () => {
    const both = await handlers.search_references({
      query: 'Quillhaven Freight; warehouse automation, approvals'
    })
    const only = await handlers.search_references({ query: 'Quillhaven Freight' })
    expect(both.isError).toBeUndefined()
    expect(resultsOf(both)).toEqual([])
    expect(resultsOf(only)).toEqual([])
  })

  it('parses with the coach-sources reader (results, title, why)', async () => {
    const callTool = async (input: CallInput): Promise<CustomMcpResponse<CallData>> => {
      const result = await handlers.search_references(input.args)
      if (result.isError) return { ok: false, error: 'call_failed' }
      return { ok: true, effect: 'read', output: { content: result.content } }
    }
    const reg = {
      id: REG_ID,
      label: 'Spotlight Ref',
      state: 'enabled',
      health: 'healthy',
      tools: [
        {
          name: 'search_references',
          description: 'search',
          effect: 'read' as const,
          inputDigest: 'd',
          required: ['query'],
          properties: ['query'],
          closed: true
        }
      ],
      allowedTools: ['search_references']
    } as unknown as Registration
    const sources = createCoachSources({
      registry: { list: async () => [reg] },
      service: { callTool },
      settings: () => ({
        liveCoach: true,
        liveCoachSources: { 'spotlight-ref': true },
        redactSensitive: false,
        mcpConnections: []
      }),
      redact: (value) => value,
      timeoutMs: 1500
    })
    const tips = await sources.query({ meetingStartedAt: 1_700_000_000_000, query: COACH })
    expect(tips[0]).toMatchObject({
      kind: 'reference',
      sourceId: 'spotlight-ref',
      title: 'Aldermoor Logistics · Yard gate automation'
    })
    expect(tips[0]?.why.length).toBeGreaterThan(0)
    expect(tips[0]?.title.length).toBeLessThanOrEqual(80)
    expect(tips[0]?.why.length).toBeLessThanOrEqual(120)
  })
})

describe('get_reference', () => {
  const handlers = createHandlers(createFileSource(FIXTURE, () => undefined).source)

  it('returns the public record', async () => {
    const result = await handlers.get_reference({ id: 'aldermoor-yard-2024' })
    expect(result.isError).toBeUndefined()
    expect(JSON.parse(text(result))).toEqual({
      id: 'aldermoor-yard-2024',
      client: 'Aldermoor Logistics',
      project: 'Yard gate automation',
      sector: 'logistics',
      country: 'Norway',
      year: 2024,
      topics: ['warehouse automation', 'approvals'],
      summary: 'A yard gate that records inbound trailers and routes approval requests to the desk.',
      outcome: 'Gate cycle time fell and approval queues became visible.'
    })
  })

  it('is a tool error when the id is unknown', async () => {
    const result = await handlers.get_reference({ id: 'missing-id' })
    expect(result.isError).toBe(true)
    expect(text(result)).toBe('not found')
  })

  it('rejects an id outside the pattern without echoing it', async () => {
    const result = await handlers.get_reference({ id: 'bad id' })
    expect(result.isError).toBe(true)
    expect(text(result)).toBe('invalid arguments')
    expect(text(result)).not.toContain('bad id')
  })
})

describe('query grammar and output caps', () => {
  it('classifies coach forms and free text', () => {
    expect(parseQuery(COACH)).toEqual({
      kind: 'both',
      company: 'Aldermoor Logistics',
      terms: ['warehouse automation', 'approvals']
    })
    expect(parseQuery('warehouse automation, approvals').kind).toBe('tags')
    expect(parseQuery('Aldermoor Logistics')).toEqual({
      kind: 'company',
      company: 'Aldermoor Logistics',
      terms: []
    })
    expect(parseQuery('which project used warehouse automation?').kind).toBe('free')
  })

  it('cuts title and why to the coach caps', async () => {
    const row: Reference = {
      id: 'long-id',
      client: 'C'.repeat(70),
      project: 'P'.repeat(70),
      sector: 'S'.repeat(40),
      country: 'Norway',
      year: 2024,
      topics: ['topic one', 'topic two'],
      summary: 'summary',
      outcome: 'outcome'
    }
    const source: ReferenceSource = {
      async search() {
        return [row]
      },
      async get(id) {
        return id === row.id ? row : null
      }
    }
    const handlers = createHandlers(source)
    const rows = resultsOf(await handlers.search_references({ query: 'C'.repeat(70) }))
    expect(rows[0]?.title.length).toBeLessThanOrEqual(80)
    expect(rows[0]?.why.length).toBeLessThanOrEqual(120)
    expect(rows[0]?.title.startsWith('C')).toBe(true)
  })

  it('returns an empty list for a blank query instead of throwing', async () => {
    const handlers = createHandlers(createFileSource(FIXTURE, () => undefined).source)
    const result = await handlers.search_references({ query: '   ' })
    expect(result.isError).toBeUndefined()
    expect(resultsOf(result)).toEqual([])
  })

  it('rejects a query over 600 characters without echoing it', async () => {
    const handlers = createHandlers(createFileSource(FIXTURE, () => undefined).source)
    const query = `Q${'x'.repeat(600)}`
    const result = await handlers.search_references({ query })
    expect(result.isError).toBe(true)
    expect(text(result)).toBe('invalid arguments')
    expect(text(result)).not.toContain(query)
  })
})
