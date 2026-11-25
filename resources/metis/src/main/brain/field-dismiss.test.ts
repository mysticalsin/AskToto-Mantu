// Feature 001 (specs/001-dismiss-field-suggestion): dismissing a field suggestion in the Intelligence dashboard.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { DealEntitySchema, MeetingExtractionSchema, provenantFieldSchema, type MeetingExtraction } from '@shared/brain'
import { isDismissedSuggestion } from '@shared/provenance-dismiss'
import { z } from 'zod'
import { ingestExtraction } from './ingest'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { brainDir, slugify, readDeal, readPerson, listEntities, purgeBrain } from './store'
import { dismissEntityField } from './field-dismiss'
import {
  mergeEntities,
  readCorrectionsJournal,
  readFieldProvenance,
  replayCorrections,
  updateEntityField
} from './corrections'
import { renderNonNumeric } from './publish-provenance'
import { deadFp, scrubRawItem, type JournalScope } from './retract-journal'

vi.mock('electron')

const settingsFor = (folder: string): Settings => ({ meetingsFolder: folder, encryptTranscripts: false }) as Settings
const transcriptMd = (date: string): string =>
  [
    '---',
    'type: meeting-transcript',
    'source: Métis',
    'mode: "meeting"',
    `date: ${date}`,
    '---',
    '',
    '## Full transcript',
    '',
    '**[10:00:00] Them:** hello',
    ''
  ].join('\n')

const dealMeeting = (stage: string, role = 'CFO', person = 'Maria Silva'): MeetingExtraction =>
  MeetingExtractionSchema.parse({
    account: { name: 'Acme Corp', sector: 'banking', confidence: 'EXTRACTED' },
    people: [{ name: person, role, org: null, confidence: 'EXTRACTED' }],
    deal: { name: 'Acme Core Banking', stage }
  })

const DEAL = slugify('Acme Core Banking')
const MARIA = slugify('Maria Silva')

function snapshotEntities(s: Settings): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const kind of ['person', 'account', 'deal'] as const) {
    for (const slug of listEntities(s, kind)) {
      out[`${kind}/${slug}`] = JSON.parse(readFileSync(join(brainDir(s), 'entities', kind, `${slug}.json`), 'utf8'))
    }
  }
  return out
}

describe('dismiss a field suggestion (feature 001)', () => {
  let folder: string
  let s: Settings

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-field-dismiss-test-'))
    s = settingsFor(folder)
  })
  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  const ingest = (x: MeetingExtraction, date: string, file: string): Promise<unknown> =>
    ingestExtraction(s, x, transcriptMd(date), join(folder, file))

  it('US1-1: a pending suggestion is dismissed, blanked, journaled, and no longer pending', async () => {
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    const before = readFieldProvenance(s, { kind: 'deal', id: DEAL, field: 'stage' })!
    expect(before.state).toBe('extracted')
    expect(isDismissedSuggestion(before)).toBe(false)

    const r = await dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, 'discovery')
    expect(r).toEqual({ ok: true })

    const deal = readDeal(s, DEAL)!
    expect(deal.stage).toBe('')
    expect(deal.stage_provenance!.dismissed).toHaveLength(1)
    expect(JSON.stringify(deal.stage_provenance!.dismissed)).not.toContain('discovery')
    expect(isDismissedSuggestion(deal.stage_provenance)).toBe(true)
    const journal = readCorrectionsJournal(s)
    expect(journal.at(-1)).toMatchObject({
      kind: 'field_dismiss',
      payload: { kind: 'deal', id: DEAL, field: 'stage', fp: expect.stringMatching(/^fp1:[0-9a-f]{24}$/) }
    })
  })

  it('US1-1: a dismissed suggestion is not published', async () => {
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    await dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, 'discovery')
    expect(renderNonNumeric(readDeal(s, DEAL)!.stage_provenance, new Set()).renders).toBe(false)
  })

  it('US1-1: dismissing a person role blanks the plain role', async () => {
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    expect((await dismissEntityField(s, { kind: 'person', id: MARIA, field: 'role' }, 'CFO')).ok).toBe(true)
    expect(readPerson(s, MARIA)!.role).toBeNull()
  })

  it('US1-3: refuses when the value changed since it was reviewed, and writes nothing', async () => {
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    const journalBefore = readCorrectionsJournal(s).length
    const r = await dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, 'something else')
    expect(r).toEqual({ ok: false, error: 'This value changed. Review it again.' })
    expect(readDeal(s, DEAL)!.stage).toBe('discovery')
    expect(readCorrectionsJournal(s)).toHaveLength(journalBefore)
  })

  it('edge: refuses a field that is not pending (pinned by a human)', async () => {
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    expect((await updateEntityField(s, { kind: 'deal', id: DEAL, field: 'stage', value: 'contract' })).ok).toBe(true)
    const r = await dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, 'contract')
    expect(r).toEqual({ ok: false, error: 'This field is not pending review.' })
  })

  it('edge: a second dismissal of the same value is a no-op success with no new journal entry', async () => {
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    await dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, 'discovery')
    const n = readCorrectionsJournal(s).length
    expect(await dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, 'discovery')).toEqual({ ok: true })
    expect(readCorrectionsJournal(s)).toHaveLength(n)
  })

  it('edge: Accept is refused once a suggestion is dismissed', async () => {
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    await dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, 'discovery')
    const r = await updateEntityField(
      s,
      { kind: 'deal', id: DEAL, field: 'stage', value: 'discovery' },
      { expectedValue: 'discovery' }
    )
    expect(r.ok).toBe(false)
  })

  it('US2-1: a later extraction of the dismissed value does not make the field pending again', async () => {
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    await dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, 'discovery')
    await ingest(dealMeeting('discovery'), '2026-06-05', 'm2.md')
    await ingest(dealMeeting('discovery'), '2026-06-06', 'm3.md')
    const deal = readDeal(s, DEAL)!
    expect(isDismissedSuggestion(deal.stage_provenance)).toBe(true)
    expect(deal.stage).toBe('')
  })

  it('US2-2: a different later value becomes a normal pending suggestion', async () => {
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    await dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, 'discovery')
    await ingest(dealMeeting('proposal'), '2026-06-05', 'm2.md')
    const deal = readDeal(s, DEAL)!
    expect(deal.stage_provenance!.value).toBe('proposal')
    expect(deal.stage_provenance!.state).toBe('extracted')
    expect(isDismissedSuggestion(deal.stage_provenance)).toBe(false)
    expect(deal.stage).toBe('proposal')
    // The earlier dismissal is still remembered.
    expect(deal.stage_provenance!.dismissed).toHaveLength(1)
  })

  it('US3-1: a rebuild replays the dismissal and converges to the live state', async () => {
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    await dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, 'discovery')
    const live = snapshotEntities(s)

    expect(purgeBrain(s, { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    const replay = await replayCorrections(s)
    expect(replay.warnings).toEqual([])
    expect(isDismissedSuggestion(readDeal(s, DEAL)!.stage_provenance)).toBe(true)
    expect(readDeal(s, DEAL)!.stage).toBe('')
    expect(snapshotEntities(s)).toEqual(live)

    // Idempotent: replaying again changes nothing.
    await replayCorrections(s)
    expect(snapshotEntities(s)).toEqual(live)
  })

  it('US3-2: a dismissal survives merging its entity into another', async () => {
    await ingest(dealMeeting('discovery', 'CFO', 'Maria Silva'), '2026-06-01', 'm1.md')
    await ingest(dealMeeting('discovery', 'CFO', 'M Silva'), '2026-06-02', 'm2.md')
    await dismissEntityField(s, { kind: 'person', id: MARIA, field: 'role' }, 'CFO')
    expect((await mergeEntities(s, { kind: 'person', fromId: slugify('M Silva'), intoId: MARIA })).ok).toBe(true)
    const maria = readPerson(s, MARIA)!
    expect(isDismissedSuggestion(maria.role_provenance)).toBe(true)
    expect(maria.role).toBeNull()
  })
})

describe('provenant field schema (feature 001)', () => {
  const schema = provenantFieldSchema(z.string())
  it('parses a field written before `dismissed` existed without adding the key', () => {
    const parsed = schema.parse({ value: 'CFO', state: 'extracted' })
    expect('dismissed' in parsed).toBe(false)
  })
  it('keeps a stored dismissed list', () => {
    expect(schema.parse({ value: 'CFO', dismissed: ['fp1:0123456789abcdef01234567'] }).dismissed).toHaveLength(1)
    const superseded = [{ value: 'A', date: '', source_file: 'm', dismissed: true }]
    const kept = schema.parse({ value: 'CFO', suppressed: true, superseded })
    expect(kept.suppressed).toBe(true)
    expect(kept.superseded[0]!.dismissed).toBe(true)
  })
})

describe('dismissals survive a reload, a human pin and the eraser (FRI-02)', () => {
  let folder: string
  let s: Settings
  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-field-dismiss-reload-'))
    s = settingsFor(folder)
  })
  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  const ingest = (x: MeetingExtraction, date: string, file: string): Promise<unknown> =>
    ingestExtraction(s, x, transcriptMd(date), join(folder, file))

  it('reload: the dismissal is on disk, parses through the entity schema and stays hidden', async () => {
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    await dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, 'discovery')
    const raw = JSON.parse(readFileSync(join(brainDir(s), 'entities', 'deal', `${DEAL}.json`), 'utf8'))
    const reloaded = DealEntitySchema.parse(raw)
    expect(reloaded.stage_provenance!.dismissed).toHaveLength(1)
    expect(isDismissedSuggestion(reloaded.stage_provenance)).toBe(true)
    expect(reloaded.stage).toBe('')
    expect(renderNonNumeric(reloaded.stage_provenance, new Set()).renders).toBe(false)
  })

  it('replay: wiping the entities and replaying the journal alone keeps the value hidden', async () => {
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    await dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, 'discovery')
    expect(purgeBrain(s, { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    // The re-extraction landed before replay: pending again, until the journal is replayed.
    await replayCorrections(s)
    const deal = readDeal(s, DEAL)!
    expect(isDismissedSuggestion(deal.stage_provenance)).toBe(true)
    expect(deal.stage).toBe('')
    // A later pass repeating the value changes nothing.
    await ingest(dealMeeting('discovery'), '2026-06-09', 'm9.md')
    expect(isDismissedSuggestion(readDeal(s, DEAL)!.stage_provenance)).toBe(true)
  })

  it('a human pin of the dismissed value wins over the dismissal', async () => {
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    await dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, 'discovery')
    expect((await updateEntityField(s, { kind: 'deal', id: DEAL, field: 'stage', value: 'discovery' })).ok).toBe(true)
    const deal = readDeal(s, DEAL)!
    expect(deal.stage_provenance!.state).toBe('pinned')
    expect(isDismissedSuggestion(deal.stage_provenance)).toBe(false)
    expect(deal.stage).toBe('discovery')
  })

  it('the eraser: a full erase removes the entities and the journal that hold dismissals', async () => {
    await ingest(dealMeeting('discovery'), '2026-06-01', 'm1.md')
    await dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, 'discovery')
    expect(readCorrectionsJournal(s).some((e) => e.kind === 'field_dismiss')).toBe(true)
    expect(purgeBrain(s, { mode: 'erase' }).ok).toBe(true)
    expect(existsSync(brainDir(s))).toBe(false)
    expect(readCorrectionsJournal(s)).toEqual([])
  })

  describe('retraction and person erasure scrub the journal entry', () => {
    const entry = {
      seq: 3,
      at: '2026-06-02T00:00:00.000Z',
      kind: 'field_dismiss' as const,
      payload: { kind: 'person' as const, id: 'maria-silva', field: 'role', fp: 'fp1:0123456789abcdef01234567' }
    }
    const scope = (over: Partial<JournalScope> = {}): JournalScope => ({
      file: 'm1.md',
      dead: new Set<string>(),
      removedKeys: new Set<string>(),
      survivingKeys: new Set<string>(),
      ...over
    })

    it('keeps the dismissal while its entity lives, so a rebuild does not suggest the value again', () => {
      const r = scrubRawItem(entry, scope(), entry)
      expect(r.tombstoned).toBe(false)
      expect(r.item).toBe(entry)
    })
    it('tombstones it with its entity', () => {
      const r = scrubRawItem(entry, scope({ dead: new Set([deadFp('person', 'maria-silva')]) }), entry)
      expect(r.tombstoned).toBe(true)
      expect(JSON.stringify(r.item)).not.toContain('fp1:')
    })
    it('tombstones it when a person erasure names the person', () => {
      const r = scrubRawItem(entry, scope({ matches: (json) => json.includes('maria-silva') }), entry)
      expect(r.tombstoned).toBe(true)
      expect(JSON.stringify(r.item)).not.toContain('fp1:')
    })
  })
})
