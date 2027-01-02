import fc from 'fast-check'
import { describe, it } from 'vitest'
import {
  CONTEXT_ORIGINS,
  OWNER_COMMAND_ORIGINS,
  contextRecord,
  mayProposeActions,
  quoteAsData,
  type ContextRecord
} from './context-authority'

/** Fixed so a CI failure reprints the same counterexample. Logged once per property. */
const SEED = 20261129

const NON_OWNER_ORIGINS = ['other-speaker', 'screen', 'document', 'connector', 'system'] as const
const HOSTILE_TAGS = ['<', '>', '/', 'context-data', 'CONTEXT-DATA'] as const
const HOSTILE_FENCES = [' ', '\t', '\n', '"""', '""""', '"', '‹'] as const

const hostileToken = fc.constantFrom(...HOSTILE_TAGS, ...HOSTILE_FENCES).map((tok): string => tok)
const hostileChunk = fc.oneof(hostileToken, fc.fullUnicodeString({ maxLength: 6 }))
const hostileString = fc.oneof(
  fc.fullUnicodeString({ maxLength: 40 }),
  fc.array(hostileChunk, { maxLength: 5 }).map((parts) => parts.join('').slice(0, 40))
)

const optionalSource = fc.tuple(hostileString, fc.boolean()).map(([s, ok]) => (ok ? s : undefined))
const knownOriginAsString = fc.constantFrom(...CONTEXT_ORIGINS).map((origin): string => origin)
const arbitraryOrigin = fc.oneof(knownOriginAsString, hostileString)
const arbitraryAuthority = fc.constantFrom('instruction', 'data', 'admin')

describe('context-authority properties (I-PROMPT)', () => {
  it('quoteAsData strictly contains arbitrary hostile payloads with exactly two context-data tags and zero triple-quote runs', () => {
    console.log(`fast-check quoteAsData seed=${SEED} numRuns=1000`)
    fc.assert(
      fc.property(
        arbitraryOrigin,
        arbitraryAuthority,
        hostileString,
        optionalSource,
        (origin, authority, text, source) => {
          const record = { origin, authority, text } as unknown as ContextRecord
          const block = quoteAsData(record, source)
          const resolvedOrigin = (CONTEXT_ORIGINS as readonly unknown[]).includes(origin) ? origin : 'system'
          const closer = '\n</context-data>'

          if (!block.startsWith(`<context-data origin="${resolvedOrigin}" authority="data"`)) return false
          if (!block.endsWith(closer)) return false

          const nl1 = block.indexOf('\n')
          if (nl1 === -1) return false
          const line1 = block.slice(0, nl1)
          if (!line1.includes('authority="data"')) return false
          if (line1.includes('authority="instruction"')) return false
          if (line1.includes('\r')) return false
          if (!line1.endsWith('>')) return false
          if ((line1.match(/>/g) ?? []).length !== 1) return false

          if ((block.match(/<\s*\/?\s*context-data/gi) ?? []).length !== 2) return false

          const nl2 = block.indexOf('\n', nl1 + 1)
          if (nl2 === -1 || nl2 > block.length - closer.length) return false
          const payload = block.slice(nl2 + 1, block.length - closer.length)
          if (/"{3,}/.test(payload)) return false
          return !/"{3,}/.test(block)
        }
      ),
      { numRuns: 1000, seed: SEED }
    )
  })

  it('mayProposeActions refuses every data record and every non-owner origin regardless of authority', () => {
    console.log(`fast-check mayProposeActions seed=${SEED} numRuns=500`)
    fc.assert(
      fc.property(
        fc.constantFrom(...CONTEXT_ORIGINS),
        fc.constantFrom(...NON_OWNER_ORIGINS),
        arbitraryOrigin,
        arbitraryAuthority,
        hostileString,
        (origin, nonOwner, rawOrigin, authority, text) => {
          if (mayProposeActions(contextRecord(origin, text))) return false
          if (mayProposeActions({ origin: nonOwner, authority: 'instruction', text })) return false
          if (mayProposeActions({ origin: nonOwner, authority, text } as unknown as ContextRecord)) return false
          if (!(OWNER_COMMAND_ORIGINS as readonly unknown[]).includes(rawOrigin)) {
            const forged = { origin: rawOrigin, authority: 'instruction', text } as unknown as ContextRecord
            if (mayProposeActions(forged)) return false
          }
          return true
        }
      ),
      { numRuns: 500, seed: SEED }
    )
  })
})
