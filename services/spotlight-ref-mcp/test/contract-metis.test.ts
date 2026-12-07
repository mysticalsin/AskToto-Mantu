import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { classifyEffect, validateToolList } from '../../../src/main/features/custom-mcp/tool-schema'
import { researchQueryArg } from '../../../src/main/features/custom-mcp/effect-class'
import { FIXTURE, SERVER_ENTRY, buildServer, connectFixture } from './helpers'

const QUERY = 'Aldermoor Logistics; warehouse automation, approvals'

describe('Métis tool contract over stdio', () => {
  let session: Awaited<ReturnType<typeof connectFixture>>

  beforeAll(async () => {
    buildServer()
    session = await connectFixture(FIXTURE)
  })

  afterAll(async () => {
    await session?.close()
  })

  it('lists two read-class tools and only search_references is researchable', async () => {
    const listed = await session.client.listTools()
    const raw = listed.tools
    expect(raw.map((tool) => tool.name).sort()).toEqual(['get_reference', 'search_references'])
    for (const tool of raw) {
      expect(tool.annotations?.readOnlyHint).toBe(true)
      expect(classifyEffect({ name: tool.name, annotations: tool.annotations })).toBe('read')
      const schema = tool.inputSchema as { additionalProperties?: unknown; type?: unknown }
      expect(schema.type).toBe('object')
      expect(schema.additionalProperties).toBe(false)
    }

    const validated = validateToolList(raw, { maxTools: 64 })
    expect(validated.ok).toBe(true)
    if (!validated.ok) return
    expect(validated.tools.map((tool) => tool.effect)).toEqual(['read', 'read'])
    const search = validated.tools.find((tool) => tool.name === 'search_references')
    const get = validated.tools.find((tool) => tool.name === 'get_reference')
    expect(search?.properties).toEqual(['query'])
    expect(search?.closed).toBe(true)
    expect(get?.properties).toEqual(['id'])
    expect(get?.closed).toBe(true)
    expect(search ? researchQueryArg(search) : null).toBe('query')
    expect(get ? researchQueryArg(get) : 'missing').toBeNull()
  })

  it('answers a coach query with the results shape and never puts the query on stderr', async () => {
    const result = await session.client.callTool({
      name: 'search_references',
      arguments: { query: QUERY }
    })
    expect(result.isError).not.toBe(true)
    const body = JSON.parse(text(result)) as { results: { id: string; title: string; why: string }[] }
    expect(body.results[0]?.id).toBe('aldermoor-yard-2024')
    expect(body.results.length).toBeLessThanOrEqual(5)
    expect(session.stderr()).not.toContain(QUERY)
    expect(session.stderr()).not.toContain('Aldermoor')
  })

  it('returns no hit for a letter fragment of a topic', async () => {
    const result = await session.client.callTool({
      name: 'search_references',
      arguments: { query: 'ware, house' }
    })
    expect(result.isError).not.toBe(true)
    expect(JSON.parse(text(result))).toEqual({ results: [] })
    expect(session.stderr()).not.toContain('ware, house')
  })
})

function text(result: unknown): string {
  if (!result || typeof result !== 'object' || !('content' in result)) return ''
  const content = result.content
  if (!Array.isArray(content)) return ''
  const first = content[0] as { text?: unknown } | undefined
  return typeof first?.text === 'string' ? first.text : ''
}

describe('built file is the one the contract spawned', () => {
  it('exists after beforeAll', () => {
    expect(readFileSync(SERVER_ENTRY).byteLength).toBeGreaterThan(0)
  })
})
