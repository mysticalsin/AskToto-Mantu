import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  AccountEntitySchema,
  DealEntitySchema,
  PersonEntitySchema,
  type CorrectionEntry,
  type EntityKind
} from '@shared/brain'
import { aliasMapFromJournal, resolveEntitySlug } from '../brain/corrections'
import { excludeConfidentialFromEntity } from '../brain/context-retention'
import { slugify } from '../brain/entity-values'
import { createOntologyIdTracker } from '../brain/ontology-graph-ids'

const KINDS: readonly EntityKind[] = ['person', 'account', 'deal']
const WIN_RESERVED = ['con', 'prn', 'aux', 'nul', 'com1', 'com9', 'lpt1', 'lpt9'] as const

const identWordArb = fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9]{1,10}$/)
const asciiEntityNameArb = fc.array(identWordArb, { minLength: 1, maxLength: 4 }).map((parts) => parts.join(' '))

describe('graph identity closure and immutability invariants (fast-check)', () => {
  it('resolveEntitySlug always terminates on arbitrary cyclic alias maps and never throws', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...KINDS),
        fc.uniqueArray(fc.stringMatching(/^[a-z][a-z0-9-]{1,12}$/), { minLength: 2, maxLength: 8 }),
        fc.string({ minLength: 0, maxLength: 40 }),
        (kind, cycleSlugs, arbitraryQuery) => {
          // Construct a deliberate cycle: s0 -> s1 -> s2 -> ... -> s0
          const cyclicMap = new Map<string, { kind: EntityKind; id: string; displayName: string }>()
          for (let i = 0; i < cycleSlugs.length; i++) {
            const from = cycleSlugs[i]
            const to = cycleSlugs[(i + 1) % cycleSlugs.length]
            cyclicMap.set(from, { kind, id: to, displayName: to })
          }

          for (const slug of cycleSlugs) {
            const out = resolveEntitySlug(cyclicMap, kind, slug)
            expect(typeof out).toBe('string')
            expect(out.length).toBeGreaterThan(0)
          }
          const anyOut = resolveEntitySlug(cyclicMap, kind, arbitraryQuery)
          expect(typeof anyOut).toBe('string')
          expect(anyOut.length).toBeGreaterThan(0)
        }
      ),
      { numRuns: 300 }
    )
  })

  it('resolveEntitySlug is idempotent across journal-derived alias maps including renames, merges, and unmerges', () => {
    const slugArb = fc.stringMatching(/^[a-z][a-z0-9]{2,8}$/)
    const journalArb = fc
      .tuple(
        fc.constantFrom(...KINDS),
        fc.uniqueArray(slugArb, { minLength: 3, maxLength: 7 }),
        fc.array(
          fc.oneof(
            fc.record({ op: fc.constant('rename' as const), targetIdx: fc.nat(6), nameIdx: fc.nat(6) }),
            fc.record({ op: fc.constant('merge' as const), fromIdx: fc.nat(6), intoIdx: fc.nat(6) }),
            fc.record({ op: fc.constant('unmerge' as const), backSteps: fc.integer({ min: 1, max: 4 }) })
          ),
          { minLength: 1, maxLength: 14 }
        )
      )
      .map(([kind, pool, ops]) => {
        const entries: CorrectionEntry[] = []
        const mergeSeqs: number[] = []
        let seq = 0
        for (const op of ops) {
          const at = `2026-12-01T00:00:${String(seq).padStart(2, '0')}Z`
          if (op.op === 'rename') {
            const id = pool[op.targetIdx % pool.length]
            const newName = `Renamed ${pool[op.nameIdx % pool.length]} ${seq}`
            entries.push({
              seq,
              at,
              kind: 'entity_rename',
              payload: { kind, id, newName },
              snapshot: { oldName: `Old ${id}` }
            })
            seq += 1
          } else if (op.op === 'merge') {
            const fromId = pool[op.fromIdx % pool.length]
            const intoId = pool[op.intoIdx % pool.length]
            if (fromId === intoId) continue
            entries.push({
              seq,
              at,
              kind: 'entity_merge',
              payload: { kind, fromId, intoId },
              snapshot: {
                fromEntity: { name: `Entity ${fromId}`, aliases: [`Alias ${fromId}`] },
                intoEntity: { name: `Entity ${intoId}` }
              }
            })
            mergeSeqs.push(seq)
            seq += 1
          } else if (op.op === 'unmerge' && mergeSeqs.length > 0) {
            const targetSeq = mergeSeqs[mergeSeqs.length - 1 - ((op.backSteps - 1) % mergeSeqs.length)]
            entries.push({
              seq,
              at,
              kind: 'entity_unmerge',
              payload: { targetSeq }
            })
            seq += 1
          }
        }
        return { kind, pool, entries }
      })

    fc.assert(
      fc.property(journalArb, ({ kind, pool, entries }) => {
        const aliasMap = aliasMapFromJournal(entries)
        const probes = [...pool, ...aliasMap.keys(), 'unseen-entity-name']
        for (const probe of probes) {
          const once = resolveEntitySlug(aliasMap, kind, probe)
          const twice = resolveEntitySlug(aliasMap, kind, once)
          expect(twice).toBe(once)
        }
      }),
      { numRuns: 300 }
    )
  })

  it('ontology-graph-ids canonicalEntityId and slugify are deterministic, idempotent, and collision-safe', () => {
    const clean = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')

    fc.assert(
      fc.property(
        fc.constantFrom(...KINDS),
        asciiEntityNameArb,
        fc.constantFrom(' ', '   ', '\t', '-', '_', ' / '),
        (kind, baseName, sep) => {
          const trackerA = createOntologyIdTracker(new Set(), clean)
          const trackerB = createOntologyIdTracker(new Set(), clean)

          const variantUpper = `  ${baseName.toUpperCase().replace(/\s+/g, sep)}  `
          const variantLower = baseName.toLowerCase().replace(/\s+/g, sep)

          const id1 = trackerA.canonicalEntityId(kind, variantUpper)
          const id2 = trackerB.canonicalEntityId(kind, variantLower)
          expect(id1).toBe(id2)
          expect(id1.startsWith(`${kind}:`)).toBe(true)

          // Idempotence on already-prefixed canonical IDs
          expect(trackerA.canonicalEntityId(kind, id1)).toBe(id1)
          expect(trackerA.normalizeGraphNodeId(id1, kind)).toBe(id1)
          expect(trackerA.normalizeGraphNodeId(trackerA.normalizeGraphNodeId(variantLower, kind), kind)).toBe(id1)
        }
      ),
      { numRuns: 300 }
    )

    // Long shared prefixes (>60 chars) must stay collision-safe via SHA-256 suffixing.
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z0-9]{55,65}$/),
        fc.stringMatching(/^[a-z0-9]{2,8}$/),
        fc.stringMatching(/^[a-z0-9]{2,8}$/),
        (prefix, suffixA, suffixB) => {
          fc.pre(suffixA !== suffixB)
          expect(slugify(`${prefix}-${suffixA}`)).not.toBe(slugify(`${prefix}-${suffixB}`))
        }
      ),
      { numRuns: 200 }
    )

    // Distinct non-Latin names must never collapse onto a single shared slug.
    const nonLatinPool = [
      '\u6771\u4eac\u5546\u4e8b',
      '\u5927\u962a\u9280\u884c',
      '\u0627\u0644\u0631\u064a\u0627\u0636',
      '\u062f\u0628\u064a',
      '\u041c\u043e\u0441\u043a\u0432\u0430',
      '\u041a\u0438\u0435\u0432',
      '\uc11c\uc6b8\uc804\uc790',
      '\ubd80\uc0b0\ubb3c\uc0b0'
    ]
    fc.assert(
      fc.property(fc.constantFrom(...nonLatinPool), fc.constantFrom(...nonLatinPool), (a, b) => {
        fc.pre(a !== b)
        expect(slugify(a)).not.toBe(slugify(b))
        expect(slugify(a)).toBe(slugify(a))
      }),
      { numRuns: 100 }
    )

    // Windows reserved device names are suffixed deterministically and never emitted bare.
    for (const reserved of WIN_RESERVED) {
      const slug = slugify(reserved)
      expect(slug).not.toBe(reserved)
      expect(slug).toBe(`${reserved}-x`)
      expect(slugify(slug)).toBe(slug)
    }
  })

  it('excludeConfidentialFromEntity never mutates the input entity in place', () => {
    const fileArb = fc.constantFrom('pub-1.md', 'pub-2.md', 'sec-1.md', 'sec-2.md')

    fc.assert(
      fc.property(
        fc.array(fileArb, { minLength: 1, maxLength: 4 }),
        fc.array(fc.constantFrom('sec-1.md', 'sec-2.md'), { minLength: 0, maxLength: 2 }),
        fileArb,
        fileArb,
        (meetingFiles, confList, provFile, supFile) => {
          const conf = new Set(confList)
          const deal = DealEntitySchema.parse({
            id: 'deal:immut-test',
            name: 'Immut Deal',
            account: 'Acme',
            stage: 'proposal',
            stage_provenance: {
              value: 'proposal',
              source_file: provFile,
              date: '2026-12-01',
              confidence: 'EXTRACTED',
              state: 'extracted',
              superseded: [{ value: 'discovery', source_file: supFile, date: '2026-11-20' }]
            },
            win_likelihood_band: 'good',
            band_evidence: 'Confirmed on call',
            win_likelihood_band_provenance: {
              value: 'good',
              source_file: provFile,
              date: '2026-12-01',
              confidence: 'EXTRACTED',
              state: 'extracted',
              superseded: [{ value: 'mixed', source_file: supFile, date: '2026-11-20' }]
            },
            meetings: meetingFiles.map((file) => ({ file, date: '2026-12-01', title: file })),
            commitments: meetingFiles.map((file, i) => ({
              text: `Action ${i}`,
              by: 'Alice',
              due_hint: 'Friday',
              quote: `Quote ${i}`,
              confidence: 'EXTRACTED',
              meeting: file,
              date: '2026-12-01',
              status: 'open'
            }))
          })

          const account = AccountEntitySchema.parse({
            id: 'account:immut-acc',
            name: 'Immut Acc',
            sector: 'banking',
            sector_provenance: {
              value: 'banking',
              source_file: provFile,
              date: '2026-12-01',
              confidence: 'EXTRACTED',
              state: 'extracted',
              superseded: [{ value: 'retail', source_file: supFile, date: '2026-11-10' }]
            },
            meetings: meetingFiles.map((file) => ({ file, date: '2026-12-01', title: file })),
            win_reasons: [{ statement: 'Fast team', quote: 'Very fast', meeting: provFile }],
            loss_reasons: [{ statement: 'High price', quote: 'Too high', meeting: supFile }]
          })

          const person = PersonEntitySchema.parse({
            id: 'person:immut-person',
            name: 'Immut Person',
            role: 'CTO',
            account: 'Acme',
            role_provenance: {
              value: 'CTO',
              source_file: provFile,
              date: '2026-12-01',
              confidence: 'EXTRACTED',
              state: 'extracted',
              superseded: [{ value: 'VP Eng', source_file: supFile, date: '2026-11-10' }]
            },
            org_provenance: {
              value: 'Acme',
              source_file: provFile,
              date: '2026-12-01',
              confidence: 'EXTRACTED',
              state: 'extracted',
              superseded: [{ value: 'Beta', source_file: supFile, date: '2026-11-10' }]
            },
            meetings: meetingFiles.map((file) => ({ file, date: '2026-12-01', title: file })),
            quotes: [{ quote: 'Ship it', meeting: provFile }],
            stance_trail: [{ meeting: supFile, kind: 'risk', statement: 'Needs review' }]
          })

          const dealBefore = structuredClone(deal)
          const accountBefore = structuredClone(account)
          const personBefore = structuredClone(person)

          excludeConfidentialFromEntity(deal, conf)
          excludeConfidentialFromEntity(account, conf)
          excludeConfidentialFromEntity(person, conf)

          expect(deal).toEqual(dealBefore)
          expect(account).toEqual(accountBefore)
          expect(person).toEqual(personBefore)
        }
      ),
      { numRuns: 300 }
    )
  })

  it('regression: merge -> rename -> reverse-merge preserves reverse-index transitivity and idempotence', () => {
    const entries: CorrectionEntry[] = [
      {
        seq: 0,
        at: '2026-12-01T00:00:00Z',
        kind: 'entity_merge',
        payload: { kind: 'person', fromId: 'a0a', intoId: 'a00' },
        snapshot: {
          fromEntity: { name: 'Entity a0a', aliases: ['Alias a0a'] },
          intoEntity: { name: 'Entity a00' }
        }
      },
      {
        seq: 1,
        at: '2026-12-01T00:00:01Z',
        kind: 'entity_rename',
        payload: { kind: 'person', id: 'a00', newName: 'Renamed a00 1' },
        snapshot: { oldName: 'Old a00' }
      },
      {
        seq: 2,
        at: '2026-12-01T00:00:02Z',
        kind: 'entity_merge',
        payload: { kind: 'person', fromId: 'a00', intoId: 'a0a' },
        snapshot: {
          fromEntity: { name: 'Entity a00', aliases: ['Alias a00'] },
          intoEntity: { name: 'Entity a0a' }
        }
      }
    ]
    const aliasMap = aliasMapFromJournal(entries)
    for (const probe of ['a00', 'a0a', 'entity-a0a', 'alias-a0a', 'old-a00', 'renamed-a00-1']) {
      const once = resolveEntitySlug(aliasMap, 'person', probe)
      const twice = resolveEntitySlug(aliasMap, 'person', once)
      expect(once).toBe('a0a')
      expect(twice).toBe(once)
    }
  })
})
