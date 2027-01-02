import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema, PersonEntitySchema, type MeetingExtraction, type MeetingRef } from '@shared/brain'
import { readDownloading } from '../infra/storage/background-download'
import type { StorageFs } from '../infra/storage/gateway'
import { storageAt, useStorageForTests } from '../infra/storage/meetings-storage'
import { exciseDeletedMeeting, updateIndex } from './ingest'
import { mergeExtraction } from './merge-extraction'
import { deadFp, scrubDealDecisions, type JournalScope } from './retract-journal'
import {
  mergeEntities,
  readCorrectionsJournal,
  rejectCommitment,
  replayCorrections,
  updateEntityField
} from './corrections'
import { startReorganize } from './foundation/maintain'
import { writeMeeting } from './foundation/writer'
import { resumeRemovals } from './published-removal'
import { recordCommitmentMark, readHumanMarks } from './human-marks'
import { readDealDecisions, recordDealDecision } from './deal-decisions'
import type { DealDecision } from '@shared/brain-decision'
import { publishAll, wikiDir } from './publish'
import {
  callOffConfidentialRetraction,
  pendingRetractions,
  resumePendingRetractions,
  retractMeeting,
  type UpdateIndex
} from './retract-meeting'
import {
  brainDir,
  listEntities,
  purgeBrain,
  readAccount,
  readDeal,
  readGraph,
  readIndex,
  readMeetingExtraction,
  readPerson,
  setDealOutcome,
  slugify,
  writeIndex,
  writeMeetingExtraction,
  writePerson
} from './store'
import { commitmentKey } from './entity-values'
import { brainPreservedRelDir } from './brain-root'

vi.mock('electron')

/**
 * BRAIN-S1 — deleting one meeting removes everything derived from it, with no provider and no LLM. Two meetings are
 * merged into one synthetic brain; every string that identifies meeting A carries the ALPHA marker, meeting B's the
 * BRAVO marker. After A is deleted, no file in the meetings folder may contain ALPHA while B's data survives.
 */

const A = '2026-06-01_100000-alpha-call.md'
const B = '2026-06-02_100000-bravo-call.md'
const MARK = 'ALPHA'

let folder: string
let s: Settings

const settingsFor = (dir: string): Settings =>
  ({ meetingsFolder: dir, encryptTranscripts: false, publishBrainPages: true }) as Settings

function meetingMd(title: string, date: string, confidential = false): string {
  return [
    '---',
    'type: meeting-transcript',
    'mode: "meeting"',
    `date: ${date}`,
    `title: "${title}"`,
    ...(confidential ? ['confidential: true'] : []),
    '---',
    '',
    `# ${title}`,
    '',
    '## Notes & follow-ups',
    '',
    'Short note.',
    '',
    '## Full transcript',
    '',
    '**[10:00:00] Them:** hello',
    ''
  ].join('\n')
}

const ref = (file: string, date: string): MeetingRef => ({ file, date, title: file })

const extractionA = (): MeetingExtraction =>
  MeetingExtractionSchema.parse({
    title24: `${MARK} kickoff`,
    account: { name: 'Acme', sector: 'banking', confidence: 'EXTRACTED' },
    people: [
      { name: 'Alice', role: `${MARK} CFO`, org: 'Acme' },
      { name: 'Al Smith', role: null, org: 'Acme' },
      { name: 'Zed', role: null, org: 'Zeta' }
    ],
    deal: {
      name: 'Acme Core',
      stage: `${MARK}-proposal`,
      win_likelihood_band: 'good',
      band_evidence: `${MARK} band evidence`,
      velocity: { signal: 'hard-calendar-gate', evidence: `${MARK} gate Friday` }
    },
    signals: [
      { kind: 'positive', statement: `${MARK} loves it`, quote: `${MARK} quote one`, confidence: 'EXTRACTED' },
      { kind: 'objection', statement: `${MARK} price worry`, quote: `${MARK} quote two`, confidence: 'EXTRACTED' }
    ],
    missed_signals: [{ statement: `${MARK} missed`, why_it_matters: `${MARK} why`, quote: '' }],
    commitments: [{ text: `${MARK} send the pricing deck`, by: 'Alice', quote: '', confidence: 'EXTRACTED' }],
    feedback: [{ note: `${MARK} coaching`, quote: '', confidence: 'INFERRED' }],
    numeric_facts: [{ kind: 'amount', value: 100, unit: 'EUR', quote: `${MARK} one hundred euros` }]
  })

const extractionB = (): MeetingExtraction =>
  MeetingExtractionSchema.parse({
    title24: 'BRAVO follow-up',
    account: { name: 'Acme', sector: 'banking', confidence: 'EXTRACTED' },
    people: [
      { name: 'Alice', role: 'BRAVO VP Finance', org: 'Acme' },
      { name: 'Bob', role: null, org: 'Acme' }
    ],
    deal: { name: 'Acme Core', stage: 'BRAVO-negotiation', win_likelihood_band: 'mixed', band_evidence: 'BRAVO band' },
    signals: [{ kind: 'positive', statement: 'BRAVO likes it', quote: 'BRAVO quote', confidence: 'EXTRACTED' }],
    commitments: [{ text: 'BRAVO schedule the review', by: 'Bob', quote: '', confidence: 'EXTRACTED' }],
    feedback: [{ note: 'BRAVO coaching', quote: '', confidence: 'INFERRED' }]
  })

/** A second meeting-A-only branch: an account and a deal that nothing else supports. */
const extractionAZeta = (): MeetingExtraction =>
  MeetingExtractionSchema.parse({
    title24: `${MARK} zeta`,
    account: { name: 'Zeta', sector: 'retail', confidence: 'EXTRACTED' },
    people: [{ name: 'Zed', role: null, org: 'Zeta' }],
    deal: { name: 'Zeta Pilot', stage: `${MARK}-pilot` },
    commitments: [{ text: `${MARK} zeta promise`, by: 'you', quote: '', confidence: 'EXTRACTED' }]
  })

async function seed(): Promise<void> {
  writeFileSync(join(folder, A), meetingMd(`${MARK} call`, '2026-06-01'))
  writeFileSync(join(folder, B), meetingMd('BRAVO call', '2026-06-02'))
  const xa = extractionA()
  xa.source_file = A
  xa.date = '2026-06-01'
  const xz = extractionAZeta()
  xz.source_file = A
  xz.date = '2026-06-01'
  const xb = extractionB()
  xb.source_file = B
  xb.date = '2026-06-02'
  await mergeExtraction(s, xa, ref(A, '2026-06-01'))
  await mergeExtraction(s, xz, ref(A, '2026-06-01'))
  await mergeExtraction(s, xb, ref(B, '2026-06-02'))
  await writeMeetingExtraction(s, slugify(A), xa)
  await writeMeetingExtraction(s, slugify(B), xb)
  const idx = readIndex(s)
  idx.ingested[A] = { at: 1, ok: true }
  idx.ingested[B] = { at: 2, ok: true }
  idx.warnings = [`${MARK} contradiction on Zeta Pilot`, 'BRAVO stale deal Bob']
  await writeIndex(s, idx)
}

/** Corrections and marks a human made on top of the derived data. */
async function humanEdits(): Promise<void> {
  expect((await mergeEntities(s, { kind: 'person', fromId: 'al-smith', intoId: 'alice' })).ok).toBe(true)
  expect(
    (await rejectCommitment(s, { personSlug: 'alice', dealSlug: 'acme-core', text: `${MARK} send the pricing deck` }))
      .ok
  ).toBe(true)
  expect(
    (await rejectCommitment(s, { personSlug: 'bob', dealSlug: 'acme-core', text: 'BRAVO schedule the review' })).ok
  ).toBe(true)
  expect((await updateEntityField(s, { kind: 'account', id: 'zeta', field: 'sector', value: 'media' })).ok).toBe(true)
  await setDealOutcome(s, 'acme-core', 'won')
  await recordCommitmentMark(s, 'zeta-pilot', commitmentKey(`${MARK} zeta promise`), 'kept')
  await recordCommitmentMark(s, 'acme-core', commitmentKey('BRAVO schedule the review'), 'kept')
}

/** Copies a rebuild, a restore or a migration leaves behind. */
function plantCopies(): void {
  const root = brainDir(s)
  mkdirSync(`${root}.backup-v1/entities/deal`, { recursive: true })
  writeFileSync(`${root}.backup-v1/entities/deal/acme-core.json`, JSON.stringify({ meeting: A, quote: `${MARK} q` }))
  const preserved = join(folder, brainPreservedRelDir())
  mkdirSync(preserved, { recursive: true })
  writeFileSync(
    join(preserved, 'index.before-restore-x.json'),
    JSON.stringify({
      schema_version: 2,
      ingested: { [A]: { at: 1, ok: true }, [B]: { at: 2, ok: true } },
      warnings: []
    })
  )
  writeFileSync(
    join(root, 'corrections.corrupt-1.json'),
    '[{"seq":0,"at":"x","kind":"commitment_reject","payload":{"personSlug":"alice","text":"ALPHA send the pricing deck"}}'
  )
}

/** Every file under the meetings folder (not the meeting markdown itself) that still contains `needle`. */
function filesContaining(needle: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (name !== A && name !== B && readFileSync(path, 'utf8').includes(needle))
        out.push(path.replace(folder, ''))
    }
  }
  walk(folder)
  return out
}

beforeEach(async () => {
  useStorageForTests()
  folder = mkdtempSync(join(tmpdir(), 'synthetic-retract-'))
  s = settingsFor(folder)
  await seed()
  await humanEdits()
  await publishAll(s)
  plantCopies()
})

afterEach(() => {
  rmSync(folder, { recursive: true, force: true })
})

/** The disk, asked about a path before each call; `read` stands in for the content of a file. */
const disk = (ask: (path: string) => string, read: (path: string) => Promise<Buffer> = readFile): StorageFs => ({
  readdir: async (path) => readdir(ask(path)),
  readFile: async (path) => read(ask(path)),
  readFileBounded: async (path) => read(ask(path)),
  realpath: async (path) => realpath(path),
  stat: async (path) => stat(ask(path)),
  lstat: async (path) => {
    const stats = await lstat(ask(path))
    return { isSymbolicLink: stats.isSymbolicLink(), stats }
  }
})

/** A disk that gives no answer about the paths `silent` picks, or refuses them (EPERM). */
function noAnswer(silent: (path: string) => boolean, code: 'EIO' | 'EBUSY' | 'EPERM'): void {
  const ask = (path: string): string => {
    if (silent(path)) throw Object.assign(new Error('no answer'), { code })
    return path
  }
  useStorageForTests({ fs: disk(ask) })
}

/** Whether the bytes of a file are on this device. */
const placed = (presence: (path: string) => 'local' | 'dataless' | 'unknown') => ({
  classify: async (files: ReadonlyArray<{ path: string }>) =>
    new Map(files.map((file) => [file.path, presence(file.path)]))
})

describe('residue before retraction (the bug)', () => {
  it('every store carries the meeting A marker before the delete', () => {
    expect(filesContaining(MARK).length).toBeGreaterThan(8)
  })
})

describe('deleting meeting A (BRAIN-S1)', () => {
  it('leaves no trace of A in any store while B survives, with no provider', async () => {
    rmSync(join(folder, A))
    expect(await exciseDeletedMeeting(s, A)).toEqual({ gone: true, complete: true })
    expect(readIndex(s).sourceRefreshRequested).toBeFalsy() // B is not read again
    expect(filesContaining(MARK)).toEqual([])
    expect(filesContaining(A)).toEqual([])
    // B's data is intact.
    const alice = readPerson(s, 'alice')!
    expect(alice.meetings.map((m) => m.file)).toEqual([B])
    expect(alice.role).toBe('BRAVO VP Finance')
    expect(readDeal(s, 'acme-core')!.signals.map((x) => x.statement)).toEqual(['BRAVO likes it'])
    expect(readDeal(s, 'acme-core')!.commitments.map((c) => c.text)).toEqual(['BRAVO schedule the review'])
    expect(readDeal(s, 'acme-core')!.stage).toBe('BRAVO-negotiation')
    expect(readPerson(s, 'bob')).not.toBeNull()
    expect(readMeetingExtraction(s, slugify(B))).not.toBeNull()
    expect(readIndex(s).ingested[A]).toBeUndefined()
    expect(readIndex(s).ingested[B]).toBeDefined()
    expect(readIndex(s).warnings).toEqual(['BRAVO stale deal Bob'])
  })

  it('keeps the row of a meeting whose stored reading could not be removed, so that the reconcile tick cleans up', async () => {
    rmSync(join(folder, A))
    const stored = join(brainDir(s), 'meetings', `${slugify(A)}.json`)
    rmSync(stored)
    mkdirSync(join(stored, 'held'), { recursive: true }) // a folder stands for a file another program holds
    expect(await exciseDeletedMeeting(s, A)).toMatchObject({ gone: false, complete: false })
    expect(readIndex(s).ingested[A]).toBeDefined()
    expect(readIndex(s).ingested[B]).toBeDefined()
  })

  it('deletes entities no surviving meeting supports, and keeps only the human fields of a pinned one', async () => {
    rmSync(join(folder, A))
    await exciseDeletedMeeting(s, A)
    expect(readPerson(s, 'zed')).toBeNull()
    expect(readDeal(s, 'zeta-pilot')).toBeNull()
    expect(listEntities(s, 'person')).not.toContain('al-smith') // the merged-away tombstone is gone too
    // The human pinned Zeta's sector: the account stays, reduced to what the human entered.
    const zeta = readAccount(s, 'zeta')!
    expect(zeta.sector).toBe('media')
    expect(zeta.meetings).toEqual([])
    expect(zeta.win_reasons).toEqual([])
    expect(zeta.people).toEqual([])
    // A deal won by a human on a surviving deal keeps its outcome.
    expect(readDeal(s, 'acme-core')!.outcome).toBe('won')
  })

  it('restores the field value an older meeting set, and drops the deleted citation from the history', async () => {
    // B is later than A, so B won role/stage; delete B instead and A's value must come back where A supplied one.
    rmSync(join(folder, B))
    await exciseDeletedMeeting(s, B)
    const alice = readPerson(s, 'alice')!
    expect(alice.role).toBe(`${MARK} CFO`)
    expect(alice.role_provenance!.source_file).toBe(A)
    expect(alice.role_provenance!.superseded.every((e) => e.source_file !== B)).toBe(true)
    expect(readDeal(s, 'acme-core')!.stage).toBe(`${MARK}-proposal`)
    expect(filesContaining('BRAVO')).toEqual([])
  })

  it('scrubs the journal into content-free tombstones and keeps its sequencing', async () => {
    const before = readCorrectionsJournal(s)
    rmSync(join(folder, A))
    await exciseDeletedMeeting(s, A)
    const text = readFileSync(join(brainDir(s), 'corrections.json'), 'utf8')
    expect(text).not.toContain(MARK)
    expect(text).not.toContain('al-smith')
    expect(text).toContain('"retracted"')
    const kept = readCorrectionsJournal(s)
    // The A-only merge and reject are tombstoned; B's reject and the pins on surviving or kept entities remain.
    expect(kept.filter((e) => e.kind === 'commitment_reject').map((e) => (e.payload as { text: string }).text)).toEqual(
      ['BRAVO schedule the review']
    )
    expect(kept.find((e) => e.kind === 'entity_merge')).toBeUndefined()
    expect(kept.length).toBeLessThan(before.length)
    // A new correction still gets a fresh, higher seq (the tombstones count).
    const raw = JSON.parse(text) as Array<{ seq: number }>
    const maxSeq = Math.max(...raw.map((e) => e.seq))
    expect(maxSeq).toBeGreaterThanOrEqual(before.length - 1)
  })

  it('tombstones survive later journal rewrites and a new correction takes the next free seq (no resurrection)', async () => {
    rmSync(join(folder, A))
    await exciseDeletedMeeting(s, A)
    const before = JSON.parse(readFileSync(join(brainDir(s), 'corrections.json'), 'utf8')) as Array<{
      seq: number
      kind: string
    }>
    const tombSeqs = before.filter((e) => e.kind === 'retracted').map((e) => e.seq)
    expect(tombSeqs.length).toBeGreaterThan(0)
    expect((await updateEntityField(s, { kind: 'person', id: 'bob', field: 'role', value: 'Buyer' })).ok).toBe(true)
    const after = JSON.parse(readFileSync(join(brainDir(s), 'corrections.json'), 'utf8')) as Array<{
      seq: number
      kind: string
    }>
    expect(after.filter((e) => e.kind === 'retracted').map((e) => e.seq)).toEqual(tombSeqs)
    const seqs = after.map((e) => e.seq)
    expect(new Set(seqs).size).toBe(seqs.length)
    expect(filesContaining(MARK)).toEqual([])
  })

  it('drops human marks that belong to the meeting and keeps the others', async () => {
    rmSync(join(folder, A))
    await exciseDeletedMeeting(s, A)
    const marks = await readHumanMarks(s)
    expect(Object.keys(marks.commitmentStatus)).toEqual([`acme-core::${commitmentKey('BRAVO schedule the review')}`])
    expect(marks.dealOutcomes['acme-core']?.outcome).toBe('won')
  })

  const decisionOf = (evidence: string[]): DealDecision => ({
    result: 'won',
    decided_on: '2026-06-10',
    reason_category: 'price',
    reason: 'Signed after the second call.',
    evidence,
    at: '2026-06-10T10:00:00.000Z'
  })

  it('removes the meeting from decision evidence and drops decisions of deleted deals, live file and copies', async () => {
    await recordDealDecision(s, 'acme-core', decisionOf([A, B]))
    await recordDealDecision(s, 'zeta-pilot', decisionOf([A]))
    const copy = JSON.stringify({ v: 1, decisions: { 'acme-core': decisionOf([A, B]), 'zeta-pilot': decisionOf([A]) } })
    const root = brainDir(s)
    writeFileSync(join(root, 'deal-decisions.corrupt-9.json'), copy)
    writeFileSync(`${root}.deal-decisions-preserve.json`, copy)
    rmSync(join(folder, A))
    await exciseDeletedMeeting(s, A)
    const live = (await readDealDecisions(s)).decisions
    expect(Object.keys(live)).toEqual(['acme-core'])
    expect(live['acme-core']?.evidence).toEqual([B])
    for (const path of [join(root, 'deal-decisions.corrupt-9.json'), `${root}.deal-decisions-preserve.json`]) {
      const stored = JSON.parse(readFileSync(path, 'utf8')) as { decisions: Record<string, DealDecision> }
      expect(Object.keys(stored.decisions)).toEqual(['acme-core'])
      expect(stored.decisions['acme-core']?.evidence).toEqual([B])
    }
  })

  it('drops a decision stored under a merged-away deal key when the surviving deal is deleted', async () => {
    const xl = MeetingExtractionSchema.parse({
      title24: `${MARK} legacy`,
      account: { name: 'Zeta', sector: 'retail', confidence: 'EXTRACTED' },
      people: [{ name: 'Zed', role: null, org: 'Zeta' }],
      deal: { name: 'Zeta Legacy', stage: `${MARK}-pilot` }
    })
    xl.source_file = A
    xl.date = '2026-06-01'
    await mergeExtraction(s, xl, ref(A, '2026-06-01'))
    expect((await mergeEntities(s, { kind: 'deal', fromId: 'zeta-legacy', intoId: 'zeta-pilot' })).ok).toBe(true)
    await recordDealDecision(s, 'zeta-legacy', decisionOf([B]))
    await recordDealDecision(s, 'acme-core', decisionOf([A, B]))
    rmSync(join(folder, A))
    await exciseDeletedMeeting(s, A)
    expect(Object.keys((await readDealDecisions(s)).decisions)).toEqual(['acme-core'])
  })

  it('scrubDealDecisions resolves each key through the alias resolver before the dead-deal check', () => {
    const scope: JournalScope = {
      file: A,
      dead: new Set([deadFp('deal', 'survivor')]),
      removedKeys: new Set(),
      survivingKeys: new Set(),
      resolveDeal: (key) => (key === 'merged-away' ? 'survivor' : key)
    }
    const file = { v: 1 as const, decisions: { 'merged-away': decisionOf([B]), kept: decisionOf([B]) } }
    const r = scrubDealDecisions(file, scope)
    expect(Object.keys(r.decisions.decisions)).toEqual(['kept'])
    expect(r.removed).toBe(1)
  })

  it('prunes the brain graph and republishes the wiki', async () => {
    rmSync(join(folder, A))
    await exciseDeletedMeeting(s, A)
    const graph = readGraph(s)
    expect(JSON.stringify(graph)).not.toContain('zeta-pilot')
    expect(graph.nodes.some((n) => n.id === `meeting:${slugify(A)}`)).toBe(false)
    expect(graph.nodes.some((n) => n.id === `meeting:${slugify(B)}`)).toBe(true)
    expect(existsSync(join(wikiDir(s), 'deals', 'zeta-pilot.md'))).toBe(false)
    expect(readFileSync(join(wikiDir(s), 'people', 'alice.md'), 'utf8')).not.toContain(MARK)
    expect(readFileSync(join(wikiDir(s), 'index.md'), 'utf8')).not.toContain(MARK)
  })

  it('scrubs or removes the backup, preserved and quarantine copies', async () => {
    rmSync(join(folder, A))
    await exciseDeletedMeeting(s, A)
    expect(existsSync(`${brainDir(s)}.backup-v1`)).toBe(false)
    const preserved = JSON.parse(
      readFileSync(join(folder, brainPreservedRelDir(), 'index.before-restore-x.json'), 'utf8')
    )
    expect(Object.keys(preserved.ingested)).toEqual([B])
    expect(existsSync(join(brainDir(s), 'corrections.corrupt-1.json'))).toBe(false)
  })

  it('is idempotent: a second retraction changes nothing', async () => {
    rmSync(join(folder, A))
    await exciseDeletedMeeting(s, A)
    const snapshot = (): string =>
      JSON.stringify(
        readdirSync(brainDir(s), { recursive: true })
          .map(String)
          .filter((n) => n.endsWith('.json'))
          .sort()
          .map((n) => [n, readFileSync(join(brainDir(s), n), 'utf8')])
      )
    const first = snapshot()
    const again = await retractMeeting(s, A)
    expect(again.complete).toBe(true)
    expect(again.counts.items + again.counts.entities_deleted + again.counts.journal_tombstoned).toBe(0)
    expect(snapshot()).toBe(first)
  })

  it('a later rebuild and replay cannot resurrect anything from A', async () => {
    rmSync(join(folder, A))
    await exciseDeletedMeeting(s, A)
    // Rebuild: wipe the derived store (the journal and marks escrow across), re-merge the surviving meeting, replay.
    expect(purgeBrain(s, { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
    const xb = extractionB()
    xb.source_file = B
    await mergeExtraction(s, xb, ref(B, '2026-06-02'))
    const replay = await replayCorrections(s)
    expect(replay.error).toBeUndefined()
    expect(filesContaining(MARK)).toEqual([])
    expect(readPerson(s, 'zed')).toBeNull()
    expect(readDeal(s, 'zeta-pilot')).toBeNull()
    expect(readPerson(s, 'alice')!.role).toBe('BRAVO VP Finance')
  })

  it('writes a content-free receipt of counts per store', async () => {
    rmSync(join(folder, A))
    const receipt = await retractMeeting(s, A)
    expect(receipt.complete).toBe(true)
    const c = receipt.counts
    expect(c.items).toBeGreaterThan(5)
    expect(c.entities_deleted).toBeGreaterThanOrEqual(2)
    expect(c.tombstones_removed).toBeGreaterThanOrEqual(1)
    expect(c.journal_tombstoned).toBeGreaterThanOrEqual(2)
    expect(c.copies_scrubbed + c.copies_deleted).toBeGreaterThanOrEqual(3)
    expect(c.marks_removed).toBe(1)
  })
})

describe('confidential flag (plan D3) and crash safety', () => {
  it('retracting for a confidential flag keeps the transcript and the ledger row but removes the derived data', async () => {
    writeFileSync(join(folder, A), meetingMd(`${MARK} call`, '2026-06-01', true))
    await retractMeeting(s, A, { reason: 'confidential' })
    expect(readPerson(s, 'zed')).toBeNull()
    expect(readIndex(s).ingested[A]).toBeDefined()
    expect(existsSync(join(folder, A))).toBe(true)
    expect(existsSync(join(wikiDir(s), 'meetings', `${slugify(A)}.md`))).toBe(false)
  })

  it.each([
    'reclassify',
    'policy'
  ] as const)('the %s reason retracts exactly like a delete and is resumed by the boot path', async (reason) => {
    rmSync(join(folder, A))
    await retractMeeting(s, A, { reason })
    expect(readPerson(s, 'zed')).toBeNull()
    expect(readAccount(s, 'zeta')?.meetings ?? []).toEqual([]) // a human-pinned entity keeps only its human fields
    expect(readDeal(s, 'zeta-pilot')?.meetings ?? []).toEqual([])
    expect(readIndex(s).ingested[A]).toBeDefined() // the ledger row and the extraction file are the caller's to drop
  })

  it('a half-done reclassify retraction is finished at boot without touching the ledger row', async () => {
    rmSync(join(folder, A))
    const marks = await import('./human-marks')
    const boom = vi.spyOn(marks, 'writeMarks').mockRejectedValueOnce(new Error('disk gone'))
    const first = await retractMeeting(s, A, { reason: 'reclassify' })
    boom.mockRestore()
    expect(first.complete).toBe(false)
    expect(pendingRetractions(s)).toEqual([{ file: A, reason: 'reclassify' }])
    const excise = vi.fn()
    expect(await resumePendingRetractions(s, excise, updateIndex)).toBe(1)
    expect(excise).not.toHaveBeenCalled() // reclassify keeps the meeting, so the extraction and ledger row stay
    expect(pendingRetractions(s)).toEqual([])
  })

  it('has a meeting that was read again since its reclassify began filed once more, from the stored reading', async () => {
    const marks = await import('./human-marks')
    const boom = vi.spyOn(marks, 'writeMarks').mockRejectedValueOnce(new Error('disk gone'))
    await retractMeeting(s, A, { reason: 'reclassify' })
    boom.mockRestore()
    const idx = readIndex(s)
    idx.ingested[A] = { at: Date.now() + 1000, ok: true }
    await writeIndex(s, idx)

    const excise = vi.fn(exciseDeletedMeeting)
    await resumePendingRetractions(s, excise, updateIndex)

    // Taking only the new facts back out would leave a meeting that counts as read and has none.
    expect(excise).not.toHaveBeenCalled()
    expect(readMeetingExtraction(s, slugify(A))).not.toBeNull()
    expect(readIndex(s).ingested[A]).toBeUndefined()
    expect(readIndex(s).backfillRequested).toBe(true)
    expect(pendingRetractions(s)).toEqual([])
  })

  /** A retraction that begins and does not finish: the marks cannot be written. */
  async function beginRetraction(reason: 'delete' | 'confidential' | 'reclassify'): Promise<void> {
    const marks = await import('./human-marks')
    const boom = vi.spyOn(marks, 'writeMarks').mockRejectedValueOnce(new Error('disk gone'))
    await retractMeeting(s, A, { reason })
    boom.mockRestore()
    expect(pendingRetractions(s)).toEqual([{ file: A, reason }])
  }

  /** A retraction that stopped half way, the meeting read again, and what a person entered on that reading. */
  async function readAgainAndEdited(begun: 'confidential' | 'reclassify' = 'reclassify'): Promise<void> {
    await beginRetraction(begun)
    const again = MeetingExtractionSchema.parse({
      account: { name: 'Nova', sector: 'retail', confidence: 'EXTRACTED' },
      people: [
        { name: 'Carol Chen', role: `${MARK} buyer`, org: 'Nova' },
        { name: 'Dina Dorn', role: `${MARK} lead`, org: 'Nova' }
      ],
      deal: { name: 'Nova Pilot', stage: `${MARK}-pilot` },
      commitments: [
        { text: `${MARK} send the minutes`, by: 'Carol Chen', quote: '', confidence: 'EXTRACTED' },
        { text: `${MARK} book the room`, by: 'Carol Chen', quote: '', confidence: 'EXTRACTED' }
      ]
    })
    again.source_file = A
    again.date = '2026-06-01'
    await mergeExtraction(s, again, ref(A, '2026-06-01'))
    await writeMeetingExtraction(s, slugify(A), again)
    const idx = readIndex(s)
    idx.ingested[A] = { at: Date.now() + 1000, ok: true }
    await writeIndex(s, idx)
    const rejected = { personSlug: 'carol-chen', dealSlug: 'nova-pilot', text: `${MARK} send the minutes` }
    expect((await rejectCommitment(s, rejected)).ok).toBe(true)
    const edit = { kind: 'person', id: 'carol-chen', field: 'role', value: 'Sponsor' } as const
    expect((await updateEntityField(s, edit)).ok).toBe(true)
    await recordCommitmentMark(s, 'nova-pilot', commitmentKey(`${MARK} book the room`), 'kept')
  }

  it('keeps what a person entered since that reading, and drops its facts from records nobody edited', async () => {
    await readAgainAndEdited()
    expect(readPerson(s, 'dina-dorn')).not.toBeNull()

    await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)

    expect(readPerson(s, 'carol-chen')?.role).toBe('Sponsor')
    expect(Object.keys((await readHumanMarks(s)).commitmentStatus)).toContain(
      `nova-pilot::${commitmentKey(`${MARK} book the room`)}`
    )
    const rejected = readCorrectionsJournal(s).flatMap((e) => (e.kind === 'commitment_reject' ? [e.payload.text] : []))
    expect(rejected).toContain(`${MARK} send the minutes`)
    expect(readPerson(s, 'dina-dorn')).toBeNull()
    expect(readPerson(s, 'bob')?.meetings.map((m) => m.file)).toEqual([B])
    expect(readDeal(s, 'acme-core')?.meetings.map((m) => m.file)).toContain(B)
    expect(readIndex(s).ingested[A]).toBeUndefined()
    expect(readMeetingExtraction(s, slugify(A))).not.toBeNull()
  })

  it('takes nothing out of a meeting read again while one record gives no answer', async () => {
    await readAgainAndEdited()
    // A new record, so the names are read from the disk again.
    await writePerson(s, 'sam-sample', PersonEntitySchema.parse({ id: 'sam-sample', name: 'Sam Sample' }))
    const records = (): unknown[] => [
      readPerson(s, 'dina-dorn'),
      readPerson(s, 'carol-chen'),
      readDeal(s, 'nova-pilot'),
      readMeetingExtraction(s, slugify(A))
    ]
    const before = records()
    noAnswer((path) => basename(path) === 'bob.json', 'EIO')

    await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)

    useStorageForTests()
    expect(records()).toEqual(before)
    expect(readIndex(s).ingested[A]).toBeDefined()
    expect(pendingRetractions(s)).toEqual([{ file: A, reason: 'reclassify' }])
  })

  /** The index gives no answer from the moment it is to be changed. */
  const silentIndex: UpdateIndex = (settings, mutate) => {
    noAnswer((path) => basename(path) === 'index.json', 'EIO')
    return updateIndex(settings, mutate)
  }

  it('keeps the record of a meeting read again when the index stops answering before its row is dropped', async () => {
    await readAgainAndEdited()

    await resumePendingRetractions(s, exciseDeletedMeeting, silentIndex)

    useStorageForTests()
    expect(readIndex(s).ingested[A]).toBeDefined()
    expect(pendingRetractions(s)).toEqual([{ file: A, reason: 'reclassify' }])

    await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)
    expect(readIndex(s).ingested[A]).toBeUndefined()
    expect(readIndex(s).backfillRequested).toBe(true)
    expect(pendingRetractions(s)).toEqual([])
  })

  it('calls off a removal the confidential flag began, and has the meeting filed again', async () => {
    writeFileSync(join(folder, A), meetingMd(`${MARK} call`, '2026-06-01', true))
    await beginRetraction('confidential')

    expect(await callOffConfidentialRetraction(s, A, updateIndex)).toBe(true)

    expect(pendingRetractions(s)).toEqual([])
    // Asked for on the disk: a quit right after this must not leave it counted as read and without its facts.
    expect(readIndex(s).ingested[A]).toBeUndefined()
    expect(readIndex(s).backfillRequested).toBe(true)
    expect(await callOffConfidentialRetraction(s, A, updateIndex)).toBe(false)
  })

  /** The meeting is on its way to be filed again from its last reading, with what a person entered since. */
  function expectFiledAgain(): void {
    expect(readPerson(s, 'carol-chen')?.role).toBe('Sponsor')
    expect(readMeetingExtraction(s, slugify(A))).not.toBeNull()
    expect(readIndex(s).ingested[A]).toBeUndefined()
    expect(readIndex(s).backfillRequested).toBe(true)
    expect(pendingRetractions(s)).toEqual([])
  }

  it('files an unflagged meeting again at the next start when the index does not take that at once', async () => {
    await readAgainAndEdited('confidential')

    expect(await callOffConfidentialRetraction(s, A, silentIndex)).toBe(true)

    useStorageForTests()
    expect(readIndex(s).ingested[A]).toBeDefined()
    expect(pendingRetractions(s)).toEqual([{ file: A, reason: 'reclassify' }])
    await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)
    expectFiledAgain()
  })

  it('finishes a removal that was called off when another computer has flagged the meeting again', async () => {
    await readAgainAndEdited('confidential')
    await callOffConfidentialRetraction(s, A, silentIndex)
    useStorageForTests()
    writeFileSync(join(folder, A), meetingMd(`${MARK} call`, '2026-06-01', true))

    await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)

    expect(pendingRetractions(s)).toEqual([])
    expect(readMeetingExtraction(s, slugify(A))).toBeNull()
    expect(readPerson(s, 'dina-dorn')).toBeNull()
  })

  it.each([
    'gives no answer',
    'may not be read here',
    'is damaged',
    'is not there'
  ])('leaves a removal that was called off as it is while the meeting %s', async (state) => {
    await readAgainAndEdited('confidential')
    await callOffConfidentialRetraction(s, A, silentIndex)
    useStorageForTests()
    const meeting = readFileSync(join(folder, A))
    if (state === 'is damaged') writeFileSync(join(folder, A), '')
    else if (state === 'is not there') rmSync(join(folder, A))
    else noAnswer((path) => basename(path) === A, state === 'gives no answer' ? 'EIO' : 'EPERM')

    await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)

    useStorageForTests()
    writeFileSync(join(folder, A), meeting)
    expect(readMeetingExtraction(s, slugify(A))).not.toBeNull()
    expect(readIndex(s).ingested[A]).toBeDefined()
    expect(pendingRetractions(s)).toEqual([{ file: A, reason: 'reclassify' }])
    await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)
    expectFiledAgain()
  })

  it.each([
    'unknown',
    'dataless'
  ] as const)('files an unflagged meeting again whose place on this device is %s', async (presence) => {
    await readAgainAndEdited('confidential')
    await callOffConfidentialRetraction(s, A, silentIndex)
    useStorageForTests({ detector: placed((path) => (basename(path) === A ? presence : 'local')) })

    await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)

    useStorageForTests()
    expectFiledAgain()
  })

  it.each([
    'was called off',
    'was only begun'
  ])('asks a meeting on this device while the download of another hangs, when its removal %s', async (state) => {
    await readAgainAndEdited('confidential')
    if (state === 'was called off') await callOffConfidentialRetraction(s, A, silentIndex)
    let arrive = (): void => {}
    const arrived = new Promise<void>((resolve) => (arrive = resolve))
    const read = async (path: string): Promise<Buffer> => {
      if (basename(path) === B) await arrived
      return readFile(path)
    }
    useStorageForTests({
      detector: placed((path) => (basename(path) === B ? 'dataless' : 'local')),
      fs: disk((path) => path, read)
    })
    const other = readDownloading(storageAt(folder), B)

    const resumed = resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)
    const ended = resumed.then(() => 'at once')
    const when = await Promise.race([ended, pause(10_000, 'after the download', { ref: false })]).finally(arrive)
    await Promise.all([resumed, other])

    expect(when).toBe('at once')
    useStorageForTests()
    expectFiledAgain()
  })

  it.each([
    'the meeting',
    'the check whether it is on this device'
  ])('gives %s more time than an ordinary read has, before a removal is finished', async (slow) => {
    await readAgainAndEdited('confidential')
    let answer = (): void => {}
    const answered = new Promise<void>((resolve) => (answer = resolve))
    let waiting = false
    const wait = async (path: string, what: string): Promise<void> => {
      if (basename(path) !== A || what !== slow) return
      waiting = true
      await answered
    }
    useStorageForTests({
      detector: {
        classify: async (files) => {
          for (const { path } of files) await wait(path, 'the check whether it is on this device')
          return placed(() => 'local').classify(files)
        }
      },
      fs: disk(
        (path) => path,
        async (path) => {
          await wait(path, 'the meeting')
          return readFile(path)
        }
      )
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const resumed = resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)
    await vi.waitFor(() => expect(waiting).toBe(true), { timeout: 10_000 })
    await vi.advanceTimersByTimeAsync(10_000) // the time of two ordinary reads: before the lock and inside it
    vi.useRealTimers()
    answer()

    await resumed

    useStorageForTests()
    expectFiledAgain()
  })

  it('goes by the file as it is when the removal is about to be finished', async () => {
    await readAgainAndEdited('confidential')
    await callOffConfidentialRetraction(s, A, silentIndex)
    useStorageForTests()
    const flags = await import('./confidential-flags')
    // Another computer had flagged it when it was looked at, and took that back.
    const look = vi.spyOn(flags, 'readMeetingFlag').mockResolvedValueOnce(true)

    await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)

    look.mockRestore()
    expectFiledAgain()
  })

  it('takes nothing out when the flag is taken away while the meeting is looked at', async () => {
    writeFileSync(join(folder, A), meetingMd(`${MARK} call`, '2026-06-01', true))
    await readAgainAndEdited('confidential')
    const flags = await import('./confidential-flags')
    const look = vi.spyOn(flags, 'readMeetingFlag').mockImplementationOnce(async () => {
      writeFileSync(join(folder, A), meetingMd(`${MARK} call`, '2026-06-01'))
      expect(await callOffConfidentialRetraction(s, A, updateIndex)).toBe(true)
      return true // as it was when the look began
    })

    await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)

    expect(look).toHaveBeenCalledTimes(1)
    look.mockRestore()
    expect(readMeetingExtraction(s, slugify(A))).not.toBeNull()
    expect(readIndex(s).ingested[A]).toBeUndefined()
    expect(pendingRetractions(s)).toEqual([])
  })

  it('does not finish a removal whose flag was taken away right before a quit', async () => {
    await readAgainAndEdited('confidential')

    await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)

    expectFiledAgain()
  })

  it.each([
    'is still flagged',
    'gives no answer',
    'may not be read here'
  ])('finishes at the next start the removal of a meeting whose file %s', async (state) => {
    writeFileSync(join(folder, A), meetingMd(`${MARK} call`, '2026-06-01', state === 'is still flagged'))
    await beginRetraction('confidential')
    if (state !== 'is still flagged')
      noAnswer((path) => basename(path) === A, state === 'gives no answer' ? 'EIO' : 'EPERM')

    await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)

    expect(pendingRetractions(s)).toEqual([])
    expect(readMeetingExtraction(s, slugify(A))).toBeNull()
    expect(readIndex(s).ingested[A]).toBeDefined()
  })

  it('does not call off the removal of a deleted meeting', async () => {
    rmSync(join(folder, A))
    await beginRetraction('delete')

    expect(await callOffConfidentialRetraction(s, A, updateIndex)).toBe(false)

    expect(pendingRetractions(s)).toEqual([{ file: A, reason: 'delete' }])
    expect(readIndex(s).ingested[A]).toBeDefined()
  })

  it('leaves a half-done reclassify as it is while the index gives no answer', async () => {
    const marks = await import('./human-marks')
    const boom = vi.spyOn(marks, 'writeMarks').mockRejectedValueOnce(new Error('disk gone'))
    await retractMeeting(s, A, { reason: 'reclassify' })
    boom.mockRestore()
    noAnswer((path) => basename(path) === 'index.json', 'EIO')

    await resumePendingRetractions(s, vi.fn(), updateIndex)

    useStorageForTests()
    expect(readIndex(s).ingested[A]).toBeDefined()
    expect(pendingRetractions(s)).toEqual([{ file: A, reason: 'reclassify' }])
  })

  it('takes a deleted meeting out of every record that answers when an unrelated file does not', async () => {
    rmSync(join(folder, A))
    noAnswer((path) => basename(path) === 'bob.json', 'EIO')

    const first = await retractMeeting(s, A)

    expect(first.complete).toBe(false)
    expect(readPerson(s, 'zed')).toBeNull()
    expect(readPerson(s, 'alice')!.meetings.map((m) => m.file)).toEqual([B])
    expect(readAccount(s, 'acme')!.meetings.map((m) => m.file)).toEqual([B])
    expect(pendingRetractions(s)).toEqual([{ file: A, reason: 'delete' }])

    useStorageForTests()
    expect(await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)).toBe(1)
    expect(pendingRetractions(s)).toEqual([])
  })

  it('removes the pages that cite a deleted meeting even when the confidential check gets no answer', async () => {
    rmSync(join(folder, A))
    const citing = (): string[] => [
      ...filesContaining(`meetings/${slugify(A)}.md)`),
      ...filesContaining(`(../../${A})`)
    ]
    expect(citing().length).toBeGreaterThan(0)
    // The meetings folder cannot be listed, so the pages cannot be written again.
    noAnswer((path) => path === folder, 'EBUSY')

    const first = await retractMeeting(s, A)

    expect(first.complete).toBe(false)
    expect(citing()).toEqual([])
    expect(pendingRetractions(s)).toEqual([{ file: A, reason: 'delete' }])

    useStorageForTests()
    expect(await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)).toBe(1)
    expect(pendingRetractions(s)).toEqual([])
  })

  it('a crash between steps is finished by running the retraction again', async () => {
    rmSync(join(folder, A))
    // Half done: the pending record is written, the entity pass has run, the journal has not been touched.
    const writeMarksSpy = await import('./human-marks')
    const boom = vi.spyOn(writeMarksSpy, 'writeMarks').mockRejectedValueOnce(new Error('disk gone'))
    const first = await retractMeeting(s, A)
    boom.mockRestore()
    expect(first.complete).toBe(false)
    expect(pendingRetractions(s).map((p) => p.file)).toEqual([A])
    expect(await resumePendingRetractions(s, exciseDeletedMeeting, updateIndex)).toBe(1) // the boot path (resumeBackfillIfPending)
    expect(pendingRetractions(s)).toEqual([])
    expect(filesContaining(MARK).filter((f) => !f.endsWith('retract-pending.json'))).toEqual([])
  })
})

describe('readable pages follow their record', () => {
  const page = (rel: string): string => join(brainDir(s), rel)
  const read = (rel: string): string => readFileSync(page(rel), 'utf8')
  const OLD_BACKUP = '20260101T000000Z'

  async function reorganized(): Promise<void> {
    expect((await startReorganize(s)).ok).toBe(true)
    // With encryption on a readable page holds no more than a name.
    expect(read('people/alice.md')).toContain(s.encryptTranscripts ? '# alice' : MARK)
    // An account page a person wrote into is theirs from then on.
    writeFileSync(page('organizations/acme.md'), `${read('organizations/acme.md')}\nMy own note.\n`)
    // What an earlier Reorganize copied before it moved anything.
    mkdirSync(`${brainDir(s)}.backup-${OLD_BACKUP}/people`, { recursive: true })
    writeFileSync(`${brainDir(s)}.backup-${OLD_BACKUP}/people/alice.md`, `${MARK} old copy\n`)
  }

  function expectFollowed(): void {
    // The index keeps lint notes until the next reading; its caller drops them.
    expect(filesContaining(MARK).filter((path) => !path.endsWith('index.json'))).toEqual([])
    expect(existsSync(page('people/zed.md'))).toBe(false)
    expect(read('people/bob.md')).toContain('BRAVO schedule the review')
    expect(read('people/alice.md')).toContain('# Alice')
    expect(read('organizations/acme.md')).toContain('My own note.')
    expect(existsSync(`${brainDir(s)}.backup-${OLD_BACKUP}`)).toBe(false)
  }

  it('after a meeting is deleted', async () => {
    await reorganized()
    rmSync(join(folder, A))
    await exciseDeletedMeeting(s, A)
    expectFollowed()
  })

  it('after a meeting is marked confidential', async () => {
    await reorganized()
    writeFileSync(join(folder, A), meetingMd(`${MARK} call`, '2026-06-01', true))
    await retractMeeting(s, A, { reason: 'confidential' })
    expectFollowed()
  })

  it('at the next start for pages an earlier version left behind', async () => {
    expect((await startReorganize(s)).ok).toBe(true)
    rmSync(page('entities/person/zed.json'))
    const title = 'TITLEMARK said "first"'
    const wrote = await writeMeeting(brainDir(s), {
      title,
      date: '2026-06-03',
      summary: title,
      people: [{ name: 'You' }],
      now: '2026-06-03T10:00:00.000Z'
    })
    expect(wrote.ok).toBe(true)
    writeFileSync(
      page('meetings/2026-06-04-own.md'),
      '---\ntype: meeting\ntitle: Own\n---\n\n# Own\n\nTyped by hand.\n'
    )
    await resumeRemovals(s, exciseDeletedMeeting, updateIndex)
    expect(filesContaining('TITLEMARK')).toEqual([])
    expect(filesContaining('titlemark')).toEqual([])
    expect(read('meetings/2026-06-04-own.md')).toContain('Typed by hand.')
    expect(existsSync(page('people/zed.md'))).toBe(false)
    expect(existsSync(page('people/bob.md'))).toBe(true)
    expect(JSON.parse(read('.metis/migration-map.json')).follows).toBe(1)
  })

  it('removes an old title page that two meetings of one day shared', async () => {
    for (const title of ['TITLEMARK sync', 'TITLEMARK: sync.'])
      await writeMeeting(brainDir(s), { title, date: '2026-06-03', summary: title, people: [{ name: 'You' }] })
    expect(filesContaining('TITLEMARK: sync.')).not.toEqual([])
    await resumeRemovals(s, exciseDeletedMeeting, updateIndex)
    expect(filesContaining('TITLEMARK')).toEqual([])
    expect(filesContaining('titlemark')).toEqual([])
  })

  it('finishes the lines of title pages at the next start when removing one of them fails', async () => {
    for (const title of ['TITLEMARK one', 'TITLEMARK two'])
      await writeMeeting(brainDir(s), {
        title,
        date: '2026-06-03',
        summary: title,
        people: [{ name: 'You' }],
        now: '2026-06-03T10:00:00.000Z'
      })
    const contain = await import('./foundation/contain')
    const real = contain.removeBounded
    let calls = 0
    const spy = vi.spyOn(contain, 'removeBounded').mockImplementation(async (path) => {
      calls += 1
      if (calls === 2) throw Object.assign(new Error('held'), { code: 'EPERM' })
      return real(path)
    })
    await resumeRemovals(s, exciseDeletedMeeting, updateIndex)
    spy.mockRestore()
    await resumeRemovals(s, exciseDeletedMeeting, updateIndex)
    expect(filesContaining('TITLEMARK')).toEqual([])
    expect(filesContaining('titlemark')).toEqual([])
  })

  const C = '2026-06-05_100000-bravo-again.md'
  const datedCopy = (): string => `${brainDir(s)}.backup-${OLD_BACKUP}`

  /** A second meeting that says what B says: without it every record still has a meeting behind it. */
  async function twiceStated(): Promise<void> {
    writeFileSync(join(folder, C), meetingMd('BRAVO again', '2026-06-05'))
    await mergeExtraction(s, extractionB(), ref(C, '2026-06-05'))
    await writeMeetingExtraction(s, slugify(C), extractionB())
  }

  it.each([
    ['delete', false],
    ['delete', true],
    ['confidential', false],
    ['confidential', true]
  ] as const)('takes the dated copy when every record lives on (%s, encrypted %s)', async (reason, encrypted) => {
    s.encryptTranscripts = encrypted
    await twiceStated()
    await reorganized()
    if (reason === 'delete') rmSync(join(folder, C))
    else writeFileSync(join(folder, C), meetingMd('BRAVO again', '2026-06-05', true))
    const receipt = await retractMeeting(s, C, { reason })
    expect(receipt).toMatchObject({ complete: true, counts: { entities_deleted: 0 } })
    expect(existsSync(datedCopy())).toBe(false)
  })

  it('keeps the dated copy when a meeting is only read again', async () => {
    await twiceStated()
    await reorganized()
    await retractMeeting(s, C, { reason: 'reclassify' })
    expect(existsSync(datedCopy())).toBe(true)
  })

  it('is not complete while an unfinished Reorganize still needs its copy, and finishes afterwards', async () => {
    await reorganized()
    const map = JSON.parse(read('.metis/migration-map.json'))
    const unfinished = { ...map, completed: false, backup: basename(datedCopy()) }
    writeFileSync(page('.metis/migration-map.json'), JSON.stringify(unfinished))
    rmSync(join(folder, A))
    expect((await retractMeeting(s, A)).complete).toBe(false)
    expect(existsSync(datedCopy())).toBe(true)
    expect(pendingRetractions(s).map((p) => p.file)).toEqual([A])
    writeFileSync(page('.metis/migration-map.json'), JSON.stringify({ ...unfinished, completed: true }))
    expect((await retractMeeting(s, A)).complete).toBe(true)
    expect(existsSync(datedCopy())).toBe(false)
  })

  it('are not written by Reorganize while publishing is off', async () => {
    s.publishBrainPages = false
    expect((await startReorganize(s)).ok).toBe(true)
    expect(existsSync(page('people/alice.md'))).toBe(false)
    expect(existsSync(page('projects/acme-core.md'))).toBe(false)
  })
})
