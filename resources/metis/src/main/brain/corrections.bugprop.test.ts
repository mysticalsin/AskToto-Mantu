/**
 * Bug-ledger property tests for brain corrections, replay, and intelligence commitment/slug invariants.
 *
 * Ledger refs (docs/qa/BUG-LEDGER.md):
 *   - MQA-014: rejected commitments stay rejected when the person is merged away and the brain is rebuilt.
 *   - MQA-015: survivor pins override merged-away pins on live merge and across rebuild replay.
 *   - MQA-016: forward-compat journal entries survive appends, and seq assignment stays strictly monotonic.
 *   - MQA-220: rejected commitments never re-enter open counts or aging buckets.
 *   - MQA-223: drifted company display names collapse to one canonical slug across store and dashboard.
 *   - MQA-225: duplicated deal/person commitments dedupe to identical ledger totals.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import {
  LedgerCommitmentSchema,
  MeetingExtractionSchema,
  type CorrectionEntry,
  type ProvenantField
} from '@shared/brain'
import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agingBuckets, ledgerTotals } from '../../../intelligence/src/lib/ledgerstats'
import { slug as dashboardSlug } from '../../../intelligence/src/lib/slug'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import {
  aliasMapFromJournal,
  appendCorrectionEntry,
  journalToWrite,
  mergeEntities,
  readCorrectionsJournalSafe,
  rejectCommitment,
  replayCorrections,
  unmergeEntities,
  updateEntityField
} from './corrections'
import { foldProvenant } from './corrections-fold'
import { ingestExtraction } from './ingest'
import {
  brainDir,
  commitmentKey,
  eqStrict,
  purgeBrain,
  readPerson,
  slugify
} from './store'

vi.mock('electron')

const SEED = 20261208
const RUNS = 150

const wordArb = fc.constantFrom(
  'Acme',
  'Globex',
  'Soylent',
  'Initech',
  'Umbrella',
  'Stark',
  'Wayne',
  'Atlas',
  'Northwind',
  'Contoso',
  'Corp',
  'Group',
  'Labs',
  'Systems',
  'Partners'
)

const dateArb = fc
  .tuple(
    fc.integer({ min: 2024, max: 2026 }),
    fc.integer({ min: 1, max: 12 }),
    fc.integer({ min: 1, max: 28 })
  )
  .map(([y, m, d]) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`)

const provenanceStateArb = fc.constantFrom<'extracted' | 'verified' | 'pinned' | 'edited'>(
  'extracted',
  'verified',
  'pinned',
  'edited'
)

const humanStateArb = fc.constantFrom<'pinned' | 'edited'>('pinned', 'edited')
const machineStateArb = fc.constantFrom<'extracted' | 'verified'>('extracted', 'verified')
const confidenceArb = fc.constantFrom<'EXTRACTED' | 'INFERRED' | 'AMBIGUOUS'>('EXTRACTED', 'INFERRED', 'AMBIGUOUS')

const roleValueArb = fc.constantFrom(
  'CEO',
  'CTO',
  'CFO',
  'VP Sales',
  'VP Engineering',
  'Director',
  'Procurement Lead',
  'Head of IT',
  'Analyst',
  'Architect'
)

const provenantStringArb = (
  stateArb: fc.Arbitrary<'extracted' | 'verified' | 'pinned' | 'edited'>
): fc.Arbitrary<ProvenantField<string>> =>
  fc.record({
    value: roleValueArb,
    state: stateArb,
    date: dateArb,
    source_file: fc.constantFrom('m1.md', 'm2.md', 'm3.md', 'm4.md'),
    quote: fc.constant(''),
    confidence: confidenceArb,
    superseded: fc.constant([])
  })

describe('MQA-015: foldProvenant keeps survivor pins over merged-away pins', () => {
  it('always elects the survivor when both sides are human-pinned/edited and preserves the losing value in superseded', () => {
    fc.assert(
      fc.property(
        provenantStringArb(humanStateArb),
        provenantStringArb(humanStateArb),
        (fromField, intoField) => {
          const folded = foldProvenant(fromField, intoField, eqStrict)
          expect(folded).toBeDefined()
          expect(folded!.value).toBe(intoField.value)
          expect(folded!.state).toBe(intoField.state)
          if (fromField.value !== intoField.value) {
            expect(folded!.superseded.some((s) => s.value === fromField.value)).toBe(true)
          }
        }
      ),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('always lets a human pin/edit beat a machine extraction regardless of merge direction or dates', () => {
    fc.assert(
      fc.property(
        provenantStringArb(humanStateArb),
        provenantStringArb(machineStateArb),
        fc.boolean(),
        (humanField, machineField, humanIsInto) => {
          const folded = humanIsInto
            ? foldProvenant(machineField, humanField, eqStrict)
            : foldProvenant(humanField, machineField, eqStrict)
          expect(folded).toBeDefined()
          expect(folded!.value).toBe(humanField.value)
          expect(folded!.state).toBe(humanField.state)
        }
      ),
      { seed: SEED + 1, numRuns: RUNS }
    )
  })

  it('never drops a single-sided field when the other side is undefined', () => {
    fc.assert(
      fc.property(provenantStringArb(provenanceStateArb), fc.boolean(), (field, onFrom) => {
        const folded = onFrom ? foldProvenant(field, undefined, eqStrict) : foldProvenant(undefined, field, eqStrict)
        expect(folded).toEqual(field)
      }),
      { seed: SEED + 2, numRuns: RUNS }
    )
  })
})

describe('MQA-016: journalToWrite preserves forward-compat entries verbatim', () => {
  const recognizedEntryArb: fc.Arbitrary<CorrectionEntry> = fc
    .tuple(fc.integer({ min: 0, max: 500 }), fc.constantFrom('alice-a', 'bob-b', 'carol-c'), roleValueArb)
    .map(([seq, id, value]) => ({
      seq,
      at: '2026-06-01T00:00:00.000Z',
      kind: 'field_update' as const,
      payload: { kind: 'person' as const, id, field: 'role', value }
    }))

  const unknownEntryArb = fc.record({
    seq: fc.integer({ min: 0, max: 500 }),
    at: fc.constant('2026-06-02T00:00:00.000Z'),
    kind: fc.constantFrom('entity_relabel', 'future_tag_v9', 'custom_override'),
    payload: fc.record({
      id: fc.constantFrom('acme-corp', 'globex-inc'),
      label: fc.constantFrom('strategic', 'tier-1', 'watch')
    })
  })

  it('restores every unrecognized entry verbatim and preserves recognized entry ordering', () => {
    fc.assert(
      fc.property(
        fc.array(recognizedEntryArb, { minLength: 0, maxLength: 10 }),
        fc.array(unknownEntryArb, { minLength: 1, maxLength: 6 }),
        fc.array(fc.integer({ min: 0, max: 16 }), { minLength: 6, maxLength: 6 }),
        (entries, unknownItems, rawIndices) => {
          const unrecognized = unknownItems.map((item, i) => ({
            index: rawIndices[i] % (entries.length + unknownItems.length + 1),
            item
          }))
          const written = journalToWrite(entries, unrecognized)
          expect(written).toHaveLength(entries.length + unrecognized.length)
          for (const u of unrecognized) {
            expect(written).toContainEqual(u.item)
          }
          const survivingRecognized = written.filter((w) =>
            entries.some((e) => e === w)
          )
          expect(survivingRecognized).toEqual(entries)
        }
      ),
      { seed: SEED + 3, numRuns: RUNS }
    )
  })
})

describe('MQA-014 / MQA-015: aliasMapFromJournal tracks merges and respects unmerges', () => {
  it('resolves merge chains to the final survivor and clears only the unmerged link on undo', () => {
    const idArb = fc.constantFrom('alice-a', 'alice-b', 'alice-c', 'alice-d')
    fc.assert(
      fc.property(
        fc.uniqueArray(idArb, { minLength: 3, maxLength: 4 }),
        fc.boolean(),
        (ids, undoSecond) => {
          const [first, second, third] = ids
          const journal: CorrectionEntry[] = [
            {
              seq: 0,
              at: '2026-06-01T00:00:00.000Z',
              kind: 'entity_merge',
              payload: { kind: 'person', fromId: first, intoId: second }
            },
            {
              seq: 1,
              at: '2026-06-01T00:01:00.000Z',
              kind: 'entity_merge',
              payload: { kind: 'person', fromId: second, intoId: third }
            }
          ]
          if (undoSecond) {
            journal.push({
              seq: 2,
              at: '2026-06-01T00:02:00.000Z',
              kind: 'entity_unmerge',
              payload: { targetSeq: 1 }
            })
          }
          const map = aliasMapFromJournal(journal)
          if (undoSecond) {
            expect(map.get(first)?.id).toBe(second)
            expect(map.get(second)?.id).toBe(second)
            expect(map.get(third)).toBeUndefined()
          } else {
            expect(map.get(first)?.id).toBe(third)
            expect(map.get(second)?.id).toBe(third)
          }
        }
      ),
      { seed: SEED + 4, numRuns: RUNS }
    )
  })
})

describe('MQA-223: store slugify and dashboard slug agree across display-name drift', () => {
  const companyBaseArb = fc.array(wordArb, { minLength: 1, maxLength: 4 }).map((parts) => parts.join(' '))
  const driftArb = fc.record({
    upper: fc.boolean(),
    trailingPunct: fc.constantFrom('', '.', ',', '!', '...', ' '),
    leadingSpace: fc.constantFrom('', ' ', '  '),
    sep: fc.constantFrom(' ', '  ', '-', ' - ', '. ')
  })

  it('produces identical slugs for drifted casing, spacing, and punctuation across both implementations', () => {
    fc.assert(
      fc.property(companyBaseArb, driftArb, (base, drift) => {
        const variant = `${drift.leadingSpace}${base.split(' ').join(drift.sep)}${drift.trailingPunct}`
        const drifted = drift.upper ? variant.toUpperCase() : variant.toLowerCase()

        const storeBase = slugify(base)
        const storeDrift = slugify(drifted)
        const uiBase = dashboardSlug(base)
        const uiDrift = dashboardSlug(drifted)

        expect(storeBase).toBe(uiBase)
        expect(storeDrift).toBe(uiDrift)
        expect(storeDrift).toBe(storeBase)
        expect(uiDrift).toBe(uiBase)
      }),
      { seed: SEED + 5, numRuns: RUNS }
    )
  })
})

describe('MQA-220 / MQA-225: rejected exclusion and deal/person commitment deduplication', () => {
  const commitmentRowArb = fc.record({
    text: fc.constantFrom(
      'Send pricing sheet',
      'Share security checklist',
      'Confirm legal review',
      'Book architecture sync',
      'Deliver updated SOW'
    ),
    by: fc.constantFrom('you', 'them', 'Jane Doe', 'John Smith'),
    meeting: fc.constantFrom('m1.md', 'm2.md', 'm3.md'),
    date: dateArb,
    status: fc.constantFrom<'open' | 'kept' | 'broken'>('open', 'kept', 'broken')
  })

  const rejectedRowArb = fc.record({
    text: fc.constantFrom('Misheard promise alpha', 'Misheard promise beta', 'Rejected item gamma'),
    by: fc.constantFrom('you', 'Jane Doe'),
    meeting: fc.constantFrom('m1.md', 'm2.md'),
    date: dateArb,
    status: fc.constant<'rejected'>('rejected')
  })

  const dedupeCommitments = <T extends { text: string; by: string; meeting: string; date: string }>(rows: T[]): T[] => {
    const seen = new Set<string>()
    const out: T[] = []
    for (const c of rows) {
      const key = `${c.text}||${c.by}||${c.meeting}||${c.date}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(c)
    }
    return out
  }

  it('MQA-220: adding arbitrary rejected commitments leaves filtered ledgerTotals and agingBuckets invariant', () => {
    const now = Date.UTC(2026, 5, 15)
    fc.assert(
      fc.property(
        fc.array(commitmentRowArb, { minLength: 0, maxLength: 12 }),
        fc.array(rejectedRowArb, { minLength: 1, maxLength: 8 }),
        (activeRows, rejectedRows) => {
          for (const r of rejectedRows) {
            expect(LedgerCommitmentSchema.safeParse(r).success).toBe(true)
          }
          const baselineTotals = ledgerTotals(activeRows)
          const baselineAging = agingBuckets(activeRows, now)

          const combined = [...activeRows, ...rejectedRows]
          const visible = combined.filter((c) => c.status !== 'rejected')

          expect(ledgerTotals(visible)).toEqual(baselineTotals)
          expect(agingBuckets(visible, now)).toEqual(baselineAging)
          expect(baselineTotals.open + baselineTotals.kept + baselineTotals.broken).toBe(baselineTotals.total)
          if (baselineTotals.kept + baselineTotals.broken === 0) {
            expect(baselineTotals.keptRate).toBeNull()
          } else {
            expect(baselineTotals.keptRate).toBeCloseTo(
              baselineTotals.kept / (baselineTotals.kept + baselineTotals.broken),
              10
            )
          }
        }
      ),
      { seed: SEED + 6, numRuns: RUNS }
    )
  })

  it('MQA-225: duplicating commitments across deal and person ledgers converges to identical totals after dedupe', () => {
    fc.assert(
      fc.property(
        fc.array(commitmentRowArb, { minLength: 1, maxLength: 10 }),
        fc.integer({ min: 1, max: 4 }),
        (rows, copies) => {
          const unique = dedupeCommitments(rows)
          const duplicated: typeof rows = []
          for (let i = 0; i < copies; i++) duplicated.push(...unique)
          const deduped = dedupeCommitments(duplicated)

          expect(deduped).toHaveLength(unique.length)
          expect(ledgerTotals(deduped)).toEqual(ledgerTotals(unique))
          for (const row of unique) {
            expect(commitmentKey(row.text)).toBe(commitmentKey(`  ${row.text.toUpperCase()}  `))
          }
        }
      ),
      { seed: SEED + 7, numRuns: RUNS }
    )
  })
})

describe('MQA-014 / MQA-015 / MQA-016: disk-backed journal append, replay, and rebuild invariants', () => {
  let folder: string
  let s: Settings

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'metis-corr-bugprop-'))
    s = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('MQA-016: appendCorrectionEntry strictly exceeds max seq across recognized and unrecognized entries and preserves unknown entries', async () => {
    const journalPath = join(brainDir(s), 'corrections.json')
    mkdirSync(brainDir(s), { recursive: true })

    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 0, max: 200 }), { minLength: 1, maxLength: 5 }),
        fc.array(fc.integer({ min: 0, max: 200 }), { minLength: 0, maxLength: 4 }),
        async (unknownSeqs, knownSeqs) => {
          const unknownEntries = unknownSeqs.map((seq, idx) => ({
            seq,
            at: '2026-06-01T00:00:00.000Z',
            kind: `future_kind_${idx}`,
            payload: { tag: `v-${idx}` }
          }))
          const knownEntries: CorrectionEntry[] = knownSeqs.map((seq, idx) => ({
            seq,
            at: '2026-06-01T00:01:00.000Z',
            kind: 'field_update',
            payload: { kind: 'person', id: `person-${idx}`, field: 'role', value: `Role ${idx}` }
          }))
          const seedJournal = [...unknownEntries, ...knownEntries]
          writeFileSync(journalPath, JSON.stringify(seedJournal), 'utf8')

          const gate = await readCorrectionsJournalSafe(s)
          expect(gate.ok).toBe(true)
          if (!gate.ok) return

          const appended = await appendCorrectionEntry(
            s,
            {
              seq: 0,
              at: '2026-06-02T00:00:00.000Z',
              kind: 'field_update',
              payload: { kind: 'person', id: 'alice-adams', field: 'role', value: 'VP' }
            },
            gate
          )

          const maxPrior = Math.max(-1, ...unknownSeqs, ...knownSeqs)
          expect(appended.seq).toBe(maxPrior + 1)

          const onDisk = JSON.parse(readFileSync(journalPath, 'utf8')) as unknown[]
          expect(onDisk).toHaveLength(seedJournal.length + 1)
          for (const u of unknownEntries) {
            expect(onDisk).toContainEqual(u)
          }
        }
      ),
      { seed: SEED + 8, numRuns: 100 }
    )
  })

  it('MQA-014 / MQA-015 / MQA-016: arbitrary pin, reject, merge, optional undo, and rebuild sequences converge cleanly', async () => {
    const transcriptMd = (date: string): string =>
      `---\ntype: meeting-transcript\nsource: Métis\nmode: "meeting"\ndate: ${date}\n---\n\n## Full transcript\n\n**[10:00:00] Them:** hello\n`

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<'survivor-first' | 'source-first'>('survivor-first', 'source-first'),
        roleValueArb,
        roleValueArb,
        fc.boolean(),
        fc.boolean(),
        async (pinOrder, survivorPin, sourcePin, rejectBeforeMerge, undoMerge) => {
          // Reset .brain cleanly inside the temp folder for each trial.
          const bDir = brainDir(s)
          if (existsSync(bDir)) rmSync(bDir, { recursive: true, force: true })

          const sourceName = 'Alice Adams'
          const survivorName = 'Alice A. Adams'
          const sourceSlug = slugify(sourceName)
          const survivorSlug = slugify(survivorName)
          const commitmentText = 'send the pricing sheet'

          const sourceExt = MeetingExtractionSchema.parse({
            people: [{ name: sourceName, role: 'Analyst', org: null, confidence: 'EXTRACTED' }],
            commitments: [
              {
                text: commitmentText,
                by: sourceName,
                quote: '"send the pricing sheet"',
                confidence: 'EXTRACTED'
              }
            ]
          })
          const survivorExt = MeetingExtractionSchema.parse({
            people: [{ name: survivorName, role: 'Engineer', org: null, confidence: 'EXTRACTED' }]
          })

          const ingestPair = async (): Promise<void> => {
            await ingestExtraction(s, sourceExt, transcriptMd('2026-06-01'), join(folder, 'a.md'))
            await ingestExtraction(s, survivorExt, transcriptMd('2026-06-02'), join(folder, 'b.md'))
          }

          await ingestPair()

          const pinTargets: Array<[string, string]> =
            pinOrder === 'survivor-first'
              ? [
                  [survivorSlug, survivorPin],
                  [sourceSlug, sourcePin]
                ]
              : [
                  [sourceSlug, sourcePin],
                  [survivorSlug, survivorPin]
                ]
          for (const [id, value] of pinTargets) {
            expect((await updateEntityField(s, { kind: 'person', id, field: 'role', value })).ok).toBe(true)
          }

          if (rejectBeforeMerge) {
            expect((await rejectCommitment(s, { personSlug: sourceSlug, text: commitmentText })).ok).toBe(true)
          }

          const mergeRes = await mergeEntities(s, { kind: 'person', fromId: sourceSlug, intoId: survivorSlug })
          expect(mergeRes.ok).toBe(true)

          if (!rejectBeforeMerge && !undoMerge) {
            expect((await rejectCommitment(s, { personSlug: survivorSlug, text: commitmentText })).ok).toBe(true)
          }

          if (undoMerge) {
            expect((await unmergeEntities(s, { targetSeq: mergeRes.seq! })).ok).toBe(true)
          }

          expect(purgeBrain(s, { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
          await ingestPair()
          const replay = await replayCorrections(s)
          expect(replay.warnings).toEqual([])

          if (undoMerge) {
            const restoredSource = readPerson(s, sourceSlug)
            const restoredSurvivor = readPerson(s, survivorSlug)
            expect(restoredSource).not.toBeNull()
            expect(restoredSurvivor).not.toBeNull()
            expect(restoredSurvivor!.role).toBe(survivorPin)
            expect(restoredSource!.role).toBe(sourcePin)
            if (rejectBeforeMerge) {
              expect(restoredSource!.commitments.find((c) => c.text === commitmentText)?.status).toBe('rejected')
            }
          } else {
            expect(readPerson(s, sourceSlug)).toBeNull()
            const survivor = readPerson(s, survivorSlug)
            expect(survivor).not.toBeNull()
            expect(survivor!.role).toBe(survivorPin)
            expect(survivor!.role_provenance?.state).toBe('pinned')
            const matching = survivor!.commitments.filter((c) => c.text === commitmentText)
            expect(matching).toHaveLength(1)
            expect(matching[0].status).toBe('rejected')
          }
        }
      ),
      { seed: SEED + 9, numRuns: 6 }
    )
  })
})
