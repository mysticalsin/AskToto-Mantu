import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The ask hot path's latency wiring, pinned against source text (index.ts cannot be imported in a test).
const indexSrc = readFileSync(join(__dirname, 'index.ts'), 'utf8')
const contextSrc = readFileSync(join(__dirname, 'brain', 'context.ts'), 'utf8')

function blockAfter(source: string, marker: string): string {
  const at = source.indexOf(marker)
  expect(at, `marker not found: ${marker}`).toBeGreaterThan(-1)
  const open = source.indexOf('{', at)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return source.slice(open, i + 1)
  }
  throw new Error(`unbalanced block after ${marker}`)
}

describe('ask hot path wiring', () => {
  it('the brain read does not prove its sources twice: the dispatch re-proves records and sources', () => {
    const gate = blockAfter(indexSrc, "if (req.mode === 'answer' && req.kind !== 'factcheck') {")
    expect(gate).toMatch(/buildBrainContextWithSources\(s,/)
    expect(gate).not.toMatch(/areBrainContextSourcesCurrent/)
    expect(indexSrc).toMatch(/brain\.dispatch\(race\?\.gate, again,/)
  })

  it('retrieval takes the confidential set from the memoised reader, not a full folder read per ask', () => {
    expect(contextSrc).toMatch(/readConfidentialMeetingsMemo\(s\)/)
    expect(contextSrc).not.toMatch(/await readConfidentialMeetings\(s\)/)
  })
})
