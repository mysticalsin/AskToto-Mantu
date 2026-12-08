/**
 * Bug-ledger property tests for recap window splitting, lossless recap parsing, quote alignment work bounds,
 * and MCP connectionId path-traversal refusal.
 *
 * Ledger refs (docs/qa/BUG-LEDGER.md):
 *   - MQA-017: splitIntoWindows always terminates across arbitrary window sizes, overlaps, and oversized lines.
 *   - MQA-138: MCP connectionId rejects path-traversal and malformed identifiers at schema and secret boundaries.
 *   - MQA-150: alignQuote fuzzy fallback keeps DP comparison work strictly bounded on unrelated transcripts.
 *   - MQA-324: ModeRecap lossless section parser preserves preamble, inline bodies, and repeated headings.
 *   - MQA-325: prototype-key mode names (__proto__, constructor, toString) fall back safely without crashing.
 *   - MQA-329: full-width colons in translated inline headings split at the first colon without rewriting bodies.
 */
import fc from 'fast-check'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { splitIntoWindows } from './brain/extraction-normalization'
import {
  clearMcpApiKey,
  clearMcpClientSecret,
  clearMcpRefreshToken,
  getMcpApiKey,
  getMcpClientSecret,
  getMcpRefreshToken,
  setMcpApiKey,
  setMcpClientSecret,
  setMcpRefreshToken
} from './mcp/mcpSecrets'
import { classifyCallDeterministic } from '@shared/call-type'
import { alignQuote } from '@shared/grounding'
import { modeLabel } from '@shared/ipc'
import { McpConnectionIdSchema, McpDisconnectPayloadSchema } from '@shared/mcp-connections'
import { MODE_RECAP_LAYOUTS, recapLayoutFor, recapLayoutHeadings } from '@shared/mode-recap'

vi.mock('electron')

const SEED = 20261208
const RUNS = 150

interface ModeRecapSectionView {
  heading: string
  body: string
}

let modeRecapSections!: (markdown: string, mode: string) => ModeRecapSectionView[]

beforeAll(async () => {
  // Dynamic specifier keeps tsconfig.tests.json (node, no JSX) from pulling the TSX view into its program.
  const rendererModulePath: string = '../renderer/src/components/ModeRecap'
  const mod = (await import(rendererModulePath)) as {
    modeRecapSections: (markdown: string, mode: string) => ModeRecapSectionView[]
  }
  modeRecapSections = mod.modeRecapSections
})

describe('MQA-017: splitIntoWindows always terminates and covers every input line', () => {
  it('terminates with bounded window count across arbitrary line lengths, window sizes, and overlaps', () => {
    const lineArb = fc.oneof(
      fc.string({ minLength: 0, maxLength: 60 }),
      fc.integer({ min: 40, max: 220 }).map((n) => 'x'.repeat(n))
    )

    fc.assert(
      fc.property(
        fc.array(lineArb, { minLength: 1, maxLength: 30 }),
        fc.integer({ min: 10, max: 120 }),
        fc.integer({ min: 0, max: 160 }),
        (lines, size, overlap) => {
          const cleanLines = lines.map((l) => l.replace(/\n/g, ' '))
          const text = cleanLines.join('\n')
          const windows = splitIntoWindows(text, size, overlap)

          expect(windows.length).toBeGreaterThanOrEqual(1)
          expect(windows.length).toBeLessThanOrEqual(cleanLines.length + 1)

          const joinedAll = windows.join('\n')
          for (const line of cleanLines) {
            if (line.length > 0) expect(joinedAll).toContain(line)
          }
        }
      ),
      { seed: SEED, numRuns: RUNS }
    )
  })
})

describe('MQA-324 / MQA-325 / MQA-329: lossless ModeRecap parsing and prototype-key safety', () => {
  const protoKeyArb = fc.constantFrom(
    '__proto__',
    'constructor',
    'toString',
    'valueOf',
    'hasOwnProperty',
    'toLocaleString',
    'isPrototypeOf',
    'propertyIsEnumerable'
  )

  const tokenArb = fc.stringOf(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('')), {
    minLength: 4,
    maxLength: 12
  })

  it('MQA-325: prototype-key mode names never return inherited Object properties from layout, label, or call-type lookups', () => {
    fc.assert(
      fc.property(protoKeyArb, fc.string({ minLength: 1, maxLength: 20 }), (protoKey, customLabel) => {
        expect(recapLayoutFor(protoKey)).toBe(MODE_RECAP_LAYOUTS.general)
        expect(recapLayoutHeadings(protoKey)).toEqual(recapLayoutHeadings('general'))

        const bareLabel = modeLabel(protoKey)
        expect(typeof bareLabel).toBe('string')
        expect(bareLabel).toBe(protoKey)

        const overridden = modeLabel(protoKey, [{ id: protoKey, label: customLabel }])
        expect(overridden).toBe(customLabel)

        const classified = classifyCallDeterministic({ mode: protoKey })
        expect(classified).toBeNull()

        const fallbackSections = modeRecapSections('', protoKey)
        expect(fallbackSections.map((s) => s.heading)).toEqual(MODE_RECAP_LAYOUTS.general.map((s) => s.heading))
      }),
      { seed: SEED + 1, numRuns: RUNS }
    )
  })

  it('MQA-324: lossless parser preserves preamble, every custom/repeated heading, and every inline body', () => {
    const headingArb = fc.constantFrom('Decisions', 'Action items', 'Custom note', 'Appendix', 'Vendor note')

    fc.assert(
      fc.property(
        tokenArb,
        fc.array(fc.tuple(headingArb, tokenArb, tokenArb), { minLength: 1, maxLength: 6 }),
        protoKeyArb,
        (preambleToken, entries, mode) => {
          const blocks = entries.map(([h, inlineTok, bodyTok]) => `## ${h}: ${inlineTok}\n${bodyTok}`)
          const markdown = `Preamble_${preambleToken}\n\n${blocks.join('\n')}`

          const sections = modeRecapSections(markdown, mode)
          expect(sections).toHaveLength(entries.length + 1)
          expect(sections[0]).toEqual({ heading: 'Notes', body: `Preamble_${preambleToken}` })

          for (let i = 0; i < entries.length; i++) {
            const [expectedHeading, inlineTok, bodyTok] = entries[i]
            expect(sections[i + 1].heading).toBe(expectedHeading)
            expect(sections[i + 1].body).toContain(inlineTok)
            expect(sections[i + 1].body).toContain(bodyTok)
          }
        }
      ),
      { seed: SEED + 2, numRuns: RUNS }
    )
  })

  it('MQA-329: splits translated inline headings at the first ASCII or full-width colon without rewriting body colons', () => {
    const translatedHeadingArb = fc.constantFrom('概要', '次の手順', '決定事項', 'Décisions', 'Résumé')
    const colonArb = fc.constantFrom(':', '：')

    fc.assert(
      fc.property(
        fc.array(fc.tuple(translatedHeadingArb, colonArb, tokenArb, tokenArb), { minLength: 1, maxLength: 5 }),
        (items) => {
          const md = items
            .map(([h, col, a, b]) => `## ${h}${col} ${a}：inner:${b}\nDetail：${b}`)
            .join('\n')

          const sections = modeRecapSections(md, 'meeting')
          expect(sections).toHaveLength(items.length)

          for (let i = 0; i < items.length; i++) {
            const [expectedHeading, , a, b] = items[i]
            expect(sections[i].heading).toBe(expectedHeading)
            expect(sections[i].body).toBe(`${a}：inner:${b}\nDetail：${b}`)
          }
        }
      ),
      { seed: SEED + 3, numRuns: RUNS }
    )
  })
})

describe('MQA-150: alignQuote fuzzy fallback keeps DP comparison work strictly bounded', () => {
  function countDpComparisons(fn: () => unknown): number {
    const realMax = Math.max
    let calls = 0
    Math.max = function (...values: number[]): number {
      calls++
      return realMax.apply(Math, values)
    }
    try {
      fn()
    } finally {
      Math.max = realMax
    }
    return calls
  }

  const disjointWordArb = fc
    .tuple(fc.constantFrom('qx', 'zv', 'wk', 'jp'), fc.integer({ min: 100, max: 999 }))
    .map(([p, n]) => `${p}${n}m`)

  it('performs negligible DP comparisons for absent quotes across arbitrary transcript lengths', () => {
    const quoteWordArb = fc.constantFrom(
      'pricing',
      'budget',
      'timeline',
      'security',
      'procurement',
      'contract',
      'renewal',
      'onboarding',
      'architecture',
      'deliverable'
    )

    fc.assert(
      fc.property(
        fc.array(quoteWordArb, { minLength: 4, maxLength: 12 }),
        fc.array(disjointWordArb, { minLength: 40, maxLength: 200 }),
        (quoteWords, fillerWords) => {
          const quote = quoteWords.join(' ')
          const transcript = `Them: ${fillerWords.join(' ')}.`
          let result: ReturnType<typeof alignQuote> = null
          const work = countDpComparisons(() => {
            result = alignQuote(quote, transcript)
          })
          expect(result).toBeNull()
          expect(work).toBeLessThan(100)
        }
      ),
      { seed: SEED + 4, numRuns: RUNS }
    )
  })

  it('matches exact embedded quotes with score 1 and zero DP work, and stays within bounds on drifted quotes', () => {
    // 6+ tokens guarantees 1 inserted filler still clears the default 0.85 threshold (6/7 = 0.857).
    const quoteWordsArb = fc.array(
      fc.constantFrom('alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta'),
      { minLength: 6, maxLength: 10 }
    )

    fc.assert(
      fc.property(
        quoteWordsArb,
        fc.array(disjointWordArb, { minLength: 20, maxLength: 80 }),
        fc.array(disjointWordArb, { minLength: 20, maxLength: 80 }),
        (words, prefix, suffix) => {
          const exactQuote = words.join(' ')
          const transcript = `Them: ${prefix.join(' ')} ${exactQuote} ${suffix.join(' ')}.`

          let exactMatch: ReturnType<typeof alignQuote> = null
          const exactWork = countDpComparisons(() => {
            exactMatch = alignQuote(exactQuote, transcript)
          })
          expect(exactMatch).not.toBeNull()
          expect(exactMatch!.score).toBe(1)
          expect(exactWork).toBe(0)

          // Insert one ASR filler word to force the fuzzy path while keeping DP work bounded.
          const driftedQuote = `${words.slice(0, 2).join(' ')} uh ${words.slice(2).join(' ')}`
          let fuzzyMatch: ReturnType<typeof alignQuote> = null
          const fuzzyWork = countDpComparisons(() => {
            fuzzyMatch = alignQuote(driftedQuote, transcript)
          })
          expect(fuzzyMatch).not.toBeNull()
          expect(fuzzyMatch!.score).toBeGreaterThanOrEqual(0.85)
          expect(fuzzyWork).toBeLessThan(10_000)
        }
      ),
      { seed: SEED + 5, numRuns: RUNS }
    )
  })
})

describe('MQA-138: MCP connectionId rejects path-traversal and malformed identifiers', () => {
  const traversalIdArb = fc.oneof(
    fc
      .tuple(fc.constantFrom('../', '..\\', '../../', '/etc/', 'a/', 'a\\'), fc.string({ minLength: 0, maxLength: 20 }))
      .map(([prefix, rest]) => `${prefix}${rest}`),
    fc.constantFrom('', '.', '..', '../secret-key', '..\\secret-key', 'bidstack/..', 'plane\0key'),
    fc.string({ minLength: 41, maxLength: 80 }),
    fc
      .tuple(fc.string({ minLength: 1, maxLength: 10 }), fc.constantFrom('/', '\\', '..', ' ', ':', '\0', '.'))
      .map(([a, bad]) => `${a}${bad}x`)
  )

  it('rejects every traversing or malformed connectionId at both IPC schema and mcpSecrets read/write/clear boundaries', () => {
    fc.assert(
      fc.property(traversalIdArb, (badId) => {
        expect(McpConnectionIdSchema.safeParse(badId).success).toBe(false)
        expect(McpDisconnectPayloadSchema.safeParse({ connectionId: badId }).success).toBe(false)

        expect(() => getMcpApiKey(badId)).toThrow(/unsafe mcp connection id/i)
        expect(() => setMcpApiKey(badId, 'secret-val')).toThrow(/unsafe mcp connection id/i)
        expect(() => clearMcpApiKey(badId)).toThrow(/unsafe mcp connection id/i)
        expect(() => getMcpRefreshToken(badId)).toThrow(/unsafe mcp connection id/i)
        expect(() => setMcpRefreshToken(badId, 'refresh-val')).toThrow(/unsafe mcp connection id/i)
        expect(() => clearMcpRefreshToken(badId)).toThrow(/unsafe mcp connection id/i)
        expect(() => getMcpClientSecret(badId)).toThrow(/unsafe mcp connection id/i)
        expect(() => setMcpClientSecret(badId, 'client-val')).toThrow(/unsafe mcp connection id/i)
        expect(() => clearMcpClientSecret(badId)).toThrow(/unsafe mcp connection id/i)
      }),
      { seed: SEED + 6, numRuns: RUNS }
    )
  })
})
