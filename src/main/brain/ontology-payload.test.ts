import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainRead } from '@shared/brain'
import { redactSecrets } from '@shared/redact'
import {
  buildOntologyPayloadFromBrain,
  clearOntologyCache,
  compileBrainOntology,
  getCachedCompiledOntology,
  shutdownOntologyEngine
} from './ontology-engine'

vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>()
  return { ...actual, spawn: vi.fn(actual.spawn) }
})

vi.mock('@shared/redact', async (original) => {
  const actual = await original<typeof import('@shared/redact')>()
  return { ...actual, redactSecrets: vi.fn(actual.redactSecrets) }
})

const SECRET = `sk-${'madeUpTestKey0000000000000000'}`

function brain(people: number): BrainRead {
  return {
    index: { revision: 1, ingested: {}, warnings: [] },
    graph: { nodes: [], edges: [] },
    accounts: [],
    deals: [],
    meetings: [],
    people: Array.from({ length: people }, (_, i) => ({
      id: `p${i}`,
      name: `Person ${i}`,
      aliases: [],
      role: 'Lead',
      account: 'Larkspur',
      meetings: [{ file: 'shared.md', date: '2026-01-01', title: 'Sync' }],
      commitments: [{ meeting: 'shared.md', date: '2026-01-01', by: 'you', text: `send ${SECRET}`, status: 'open' }],
      stance_trail: []
    }))
  } as unknown as BrainRead
}

/** Every look at the clock is past the end of a slice. */
function slowClock(): void {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 50))
}

beforeEach(() => {
  vi.stubEnv('METIS_DISABLE_RUST_ONTOLOGY', '1')
  clearOntologyCache()
  vi.mocked(redactSecrets).mockClear()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('the ontology payload of a large brain', () => {
  it('redacts each text once per build, and remembers nothing for the next one', () => {
    const calls = (): number => vi.mocked(redactSecrets).mock.calls.filter(([text]) => text === 'shared.md').length

    const payload = buildOntologyPayloadFromBrain(brain(20))
    expect(calls()).toBe(1)
    expect(JSON.stringify(payload)).not.toContain(SECRET)
    expect(payload.readings[0]?.value).toBe('you owes: send [redacted key]')

    buildOntologyPayloadFromBrain(brain(20))
    expect(calls()).toBe(2)
  })

  it('gives the main process a turn between records, with the same result as a build in one go', async () => {
    const atOnce = buildOntologyPayloadFromBrain(brain(30))
    slowClock()
    const turns = vi.spyOn(globalThis, 'setImmediate')

    const compiled = await compileBrainOntology('turns', brain(30), { writeGen: 1 })

    expect(turns.mock.calls.length).toBeGreaterThanOrEqual(30)
    expect(compiled.nodes.map((n) => n.id)).toEqual(atOnce.nodes.map((n) => n.id))
  })

  it('a slower, older compile never replaces one that started after it', async () => {
    slowClock()
    const older = compileBrainOntology('order', brain(40), { writeGen: 1 })
    const newer = await compileBrainOntology('order', brain(2), { writeGen: 2 })
    await older

    expect(getCachedCompiledOntology('order')).toBe(newer)
  })

  it.each([['its own'], [undefined]])('a clear (%s) during a compile leaves nothing behind', async (partition) => {
    slowClock()
    const compiling = compileBrainOntology('its own', brain(20), { writeGen: 1 })
    clearOntologyCache(partition)
    await compiling

    expect(getCachedCompiledOntology('its own')).toBeNull()
  })

  it('does not send the engine an older compile while it still works on a newer one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'metis-engine-'))
    mkdirSync(join(root, 'ontology-engine'))
    for (const name of ['ontology-engine', 'ontology-engine.exe'])
      writeFileSync(join(root, 'ontology-engine', name), '')
    const sent: Array<{ id: number; op: string }> = []
    const stdout = Object.assign(new EventEmitter(), { setEncoding: () => undefined })
    const stdin = {
      end: () => undefined,
      write: (line: string) => sent.push(JSON.parse(line) as (typeof sent)[number])
    }
    const engine = Object.assign(new EventEmitter(), { stdin, stdout, killed: false, exitCode: null, kill: () => true })
    try {
      shutdownOntologyEngine()
      vi.stubEnv('METIS_DISABLE_RUST_ONTOLOGY', '')
      vi.mocked(spawn).mockReturnValueOnce(engine as unknown as ReturnType<typeof spawn>)
      slowClock()
      const older = compileBrainOntology('engine', brain(40), { writeGen: 1, extraRoots: [root] })
      const newer = compileBrainOntology('engine', brain(2), { writeGen: 2, extraRoots: [root] })
      await older

      const compiles = sent.filter(({ op }) => op === 'compile')
      expect(compiles).toHaveLength(1)
      stdout.emit('data', `${JSON.stringify({ id: compiles[0]?.id, ok: true })}\n`)
      const compiled = await newer
      expect(getCachedCompiledOntology('engine')).toBe(compiled)
    } finally {
      shutdownOntologyEngine()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
