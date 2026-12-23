// FRI-02 review round (B1-B4): dismissals are order independent, validated, content free and never shown.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema, PersonEntitySchema, type MeetingExtraction } from '@shared/brain'
import { isDismissedSuggestion } from '@shared/provenance-dismiss'
import { exciseDeletedMeeting, ingestExtraction } from './ingest'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { brainDir, listEntities, purgeBrain, readAccount, readDeal, readPerson, slugify } from './store'
import { dismissEntityField } from './field-dismiss'
import { readCorrectionsJournal, replayCorrections, updateEntityField } from './corrections'
import { retractMeeting } from './retract-meeting'
import { computeAttention } from './attention'
import { lintPerson } from './lint'
import { addSuppressedForms } from './forget-suppress'
import { mainLog } from '../logger'

vi.mock('electron')

const settingsFor = (folder: string): Settings => ({ meetingsFolder: folder, encryptTranscripts: false }) as Settings
const md = (date: string): string =>
  [
    '---',
    'type: meeting-transcript',
    'mode: "meeting"',
    `date: ${date}`,
    '---',
    '',
    '## Full transcript',
    '',
    '**[10:00:00] Them:** hello',
    ''
  ].join('\n')

const SECRET = 'zzq-secret-stage'
const DEAL = slugify('Acme Core Banking')
const MARIA = slugify('Maria Silva')
const FP_RE = /^fp1:[0-9a-f]{24}$/

const meeting = (
  stage: string,
  opts: { role?: string; org?: string | null; conf?: 'EXTRACTED' | 'AMBIGUOUS'; person?: string } = {}
): MeetingExtraction =>
  MeetingExtractionSchema.parse({
    account: { name: 'Acme Corp', sector: 'banking', confidence: 'EXTRACTED' },
    people: [
      {
        name: opts.person ?? 'Maria Silva',
        role: opts.role ?? 'CFO',
        org: opts.org ?? null,
        confidence: opts.conf ?? 'EXTRACTED'
      }
    ],
    deal: { name: 'Acme Core Banking', stage }
  })

/** Every file under the brain directory, as text. */
function brainFiles(s: Settings): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walk(p)
      else out.push({ path: p, text: readFileSync(p, 'utf8') })
    }
  }
  if (existsSync(brainDir(s))) walk(brainDir(s))
  return out
}

describe('field dismiss review round', () => {
  let folder: string
  let s: Settings

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-field-dismiss-integrity-'))
    s = settingsFor(folder)
  })
  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  const ingest = async (x: MeetingExtraction, date: string, file: string): Promise<void> => {
    writeFileSync(join(folder, file), md(date))
    await ingestExtraction(s, x, md(date), join(folder, file))
  }
  const stageState = (): unknown => {
    const d = readDeal(s, DEAL)!
    return { stage: d.stage, p: d.stage_provenance }
  }
  const dismissStage = (value: string) => dismissEntityField(s, { kind: 'deal', id: DEAL, field: 'stage' }, value)

  describe('B1 the state does not depend on arrival order', () => {
    const SEQ = [
      ['m1.md', '2026-06-01', 'X'],
      ['m2.md', '2026-06-02', 'Y'],
      ['m3.md', '2026-06-03', 'X']
    ] as const

    const rebuild = async (order: ReadonlyArray<readonly [string, string, string]>): Promise<unknown> => {
      expect(purgeBrain(s, { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
      for (const [f, d, v] of order) await ingest(meeting(v), d, f)
      const r = await replayCorrections(s)
      expect(r.warnings).toEqual([])
      return stageState()
    }

    it('X, dismiss X, Y, X again: live state equals the rebuild in either arrival order', async () => {
      await ingest(meeting('X'), '2026-06-01', 'm1.md')
      expect((await dismissStage('X')).ok).toBe(true)
      await ingest(meeting('Y'), '2026-06-02', 'm2.md')
      await ingest(meeting('X'), '2026-06-03', 'm3.md')
      const live = stageState()
      expect(readDeal(s, DEAL)!.stage).toBe('Y')
      expect(isDismissedSuggestion(readDeal(s, DEAL)!.stage_provenance)).toBe(false)
      expect(await rebuild(SEQ)).toEqual(live)
      expect(await rebuild([SEQ[2], SEQ[0], SEQ[1]])).toEqual(live)
      expect(await rebuild([SEQ[1], SEQ[2], SEQ[0]])).toEqual(live)
    }, 120_000) // Twelve ingests and three rebuilds on real disk: over 30 s on a loaded Windows runner.

    it('a different value that is older than the dismissed one still becomes pending', async () => {
      await ingest(meeting('X'), '2026-06-05', 'm1.md')
      await dismissStage('X')
      await ingest(meeting('Y'), '2026-06-01', 'm2.md')
      const d = readDeal(s, DEAL)!
      expect(d.stage).toBe('Y')
      expect(d.stage_provenance!.state).toBe('extracted')
      expect(isDismissedSuggestion(d.stage_provenance)).toBe(false)
      const live = stageState()
      expect(
        await rebuild([
          ['m1.md', '2026-06-05', 'X'],
          ['m2.md', '2026-06-01', 'Y']
        ])
      ).toEqual(live)
    })

    it('retracting an unrelated meeting of the deal never brings a dismissed stage back', async () => {
      await ingest(meeting('X'), '2026-06-01', 'm1.md')
      await dismissStage('X')
      await ingest(meeting(''), '2026-06-02', 'm2.md')
      await retractMeeting(s, 'm2.md')
      const d = readDeal(s, DEAL)!
      expect(d.stage).toBe('')
      expect(isDismissedSuggestion(d.stage_provenance)).toBe(true)
    })

    it('retracting the meeting that holds the current value keeps a dismissed older value hidden', async () => {
      await ingest(meeting('X'), '2026-06-01', 'm1.md')
      await dismissStage('X')
      await ingest(meeting('Y'), '2026-06-02', 'm2.md')
      expect(readDeal(s, DEAL)!.stage).toBe('Y')
      await retractMeeting(s, 'm2.md')
      const d = readDeal(s, DEAL)!
      expect(d.stage).toBe('')
      expect(isDismissedSuggestion(d.stage_provenance)).toBe(true)
      expect(d.stage_provenance!.dismissed).toHaveLength(1)
    })
  })

  describe('B2 a malformed field_dismiss entry never corrupts an entity or loses a pin', () => {
    const rewriteJournal = (extra: unknown[]): void => {
      const path = join(brainDir(s), 'corrections.json')
      const entries = JSON.parse(readFileSync(path, 'utf8')) as Array<{ seq: number }>
      const base = entries.length
      const at = '2026-06-09T00:00:00.000Z'
      const added = extra.map((e, i) => ({ seq: base + i, at, kind: 'field_dismiss', ...(e as object) }))
      writeFileSync(path, JSON.stringify([...entries, ...added]))
    }

    it('skips entries with no usable value and replays the rest', async () => {
      await ingest(meeting('discovery', { role: 'CFO' }), '2026-06-01', 'm1.md')
      await dismissStage('discovery')
      expect((await updateEntityField(s, { kind: 'person', id: MARIA, field: 'role', value: 'Chief' })).ok).toBe(true)
      const person = (id: string, field: string, rest: object) => ({ payload: { kind: 'person', id, field, ...rest } })
      rewriteJournal([
        { payload: { kind: 'deal', id: DEAL, field: 'stage' } },
        person(MARIA, 'role', { value: 5 }),
        person(MARIA, 'role', { fp: 'not-a-fingerprint' }),
        person(MARIA, 'role', { fp: 5 }),
        { payload: { kind: 'account', id: slugify('Acme Corp'), field: 'sector', value: 'not-a-sector' } },
        person(MARIA, 'nickname', { fp: 'fp1:0123456789abcdef01234567' })
      ])
      expect(purgeBrain(s, { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
      await ingest(meeting('discovery', { role: 'CFO' }), '2026-06-01', 'm1.md')
      await replayCorrections(s)
      const maria = readPerson(s, MARIA)
      expect(maria).not.toBeNull()
      expect(PersonEntitySchema.safeParse(maria).success).toBe(true)
      expect(maria!.role).toBe('Chief') // the pin survives
      expect(readAccount(s, slugify('Acme Corp'))).not.toBeNull()
      for (const kind of ['person', 'account', 'deal'] as const) {
        for (const slug of listEntities(s, kind)) {
          const raw = readFileSync(join(brainDir(s), 'entities', kind, `${slug}.json`), 'utf8')
          const lists = [...raw.matchAll(/"dismissed":\s*\[([^\]]*)\]/g)]
          const dismissed = lists.flatMap((m) => m[1]!.match(/"[^"]*"/g) ?? [])
          for (const d of dismissed) expect(d.slice(1, -1)).toMatch(FP_RE)
        }
      }
      expect(isDismissedSuggestion(readDeal(s, DEAL)!.stage_provenance)).toBe(true)
    })

    it('a legacy entry that carries the raw value is validated per field and migrated to a fingerprint', async () => {
      await ingest(meeting('discovery'), '2026-06-01', 'm1.md')
      await dismissStage('discovery') // creates the journal and the salt
      rewriteJournal([{ payload: { kind: 'person', id: MARIA, field: 'role', value: 'CFO' } }])
      expect(purgeBrain(s, { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
      await ingest(meeting('discovery'), '2026-06-01', 'm1.md')
      await replayCorrections(s)
      const maria = readPerson(s, MARIA)!
      expect(isDismissedSuggestion(maria.role_provenance)).toBe(true)
      expect(maria.role_provenance!.dismissed).toHaveLength(1)
      expect(JSON.stringify(maria.role_provenance!.dismissed)).not.toContain('CFO')
    })
  })

  describe('B3 no dismissed content is stored', () => {
    it('writes only a salted fingerprint, to the journal and to the entity', async () => {
      await ingest(meeting(SECRET), '2026-06-01', 'm1.md')
      await dismissStage(SECRET)
      const journal = readFileSync(join(brainDir(s), 'corrections.json'), 'utf8')
      expect(journal).not.toContain(SECRET)
      expect(readCorrectionsJournal(s).at(-1)).toMatchObject({
        kind: 'field_dismiss',
        payload: { fp: expect.stringMatching(FP_RE) }
      })
      const deal = readDeal(s, DEAL)!
      expect(deal.stage_provenance!.dismissed).toEqual([expect.stringMatching(FP_RE)])
    })

    it('still matches after a reload and after a rebuild, with no raw value kept in the list', async () => {
      await ingest(meeting(SECRET), '2026-06-01', 'm1.md')
      await dismissStage(SECRET)
      await ingest(meeting(SECRET), '2026-06-04', 'm2.md')
      expect(isDismissedSuggestion(readDeal(s, DEAL)!.stage_provenance)).toBe(true)
      expect(purgeBrain(s, { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
      await ingest(meeting(SECRET), '2026-06-01', 'm1.md')
      await replayCorrections(s)
      await ingest(meeting(SECRET), '2026-06-04', 'm2.md')
      expect(isDismissedSuggestion(readDeal(s, DEAL)!.stage_provenance)).toBe(true)
      expect(readDeal(s, DEAL)!.stage).toBe('')
    })

    it('retracting the meeting it came from leaves no dismissed content anywhere in the brain', async () => {
      await ingest(meeting(SECRET), '2026-06-01', 'm1.md')
      await dismissStage(SECRET)
      await ingest(meeting('other-stage'), '2026-06-02', 'm2.md')
      rmSync(join(folder, 'm1.md'))
      await exciseDeletedMeeting(s, 'm1.md')
      const leaks = brainFiles(s).filter((f) => f.text.includes(SECRET))
      expect(leaks.map((f) => f.path)).toEqual([])
      // ... and the value is still not suggested again if another meeting repeats it.
      await ingest(meeting(SECRET), '2026-06-03', 'm3.md')
      expect(readDeal(s, DEAL)!.stage).not.toBe(SECRET)
    })

    it('a confidential retraction leaves no dismissed content outside the meeting extractions', async () => {
      await ingest(meeting(SECRET), '2026-06-01', 'm1.md')
      await dismissStage(SECRET)
      await ingest(meeting('other-stage'), '2026-06-02', 'm2.md')
      writeFileSync(join(folder, 'm1.md'), md('2026-06-01').replace('---\n\n', 'confidential: true\n---\n\n'))
      await retractMeeting(s, 'm1.md', { reason: 'confidential' })
      const leaks = brainFiles(s).filter(
        (f) => !f.path.replace(/\\/g, '/').includes('/meetings/') && f.text.includes(SECRET)
      )
      expect(leaks.map((f) => f.path)).toEqual([])
    })

    it('reuses the erasure suppression list salt, whichever of the two created it', async () => {
      await ingest(meeting(SECRET), '2026-06-01', 'm1.md')
      await dismissStage(SECRET)
      const saltPath = join(brainDir(s), 'forgotten.json')
      const salt = (JSON.parse(readFileSync(saltPath, 'utf8')) as { salt: string }).salt
      expect(salt).toMatch(/^[0-9a-f]{32}$/)
      await addSuppressedForms(s, ['Someone Else'])
      expect((JSON.parse(readFileSync(saltPath, 'utf8')) as { salt: string }).salt).toBe(salt)
      expect(isDismissedSuggestion(readDeal(s, DEAL)!.stage_provenance)).toBe(true)
    })

    it('migrates a raw dismissed value found on an older entity file when the field is next written', async () => {
      await ingest(meeting(SECRET), '2026-06-01', 'm1.md')
      await dismissStage(SECRET)
      const path = join(brainDir(s), 'entities', 'deal', `${DEAL}.json`)
      const deal = JSON.parse(readFileSync(path, 'utf8'))
      deal.stage_provenance.dismissed = [SECRET]
      delete deal.stage_provenance.suppressed
      writeFileSync(path, JSON.stringify(deal))
      await ingest(meeting(SECRET), '2026-06-03', 'm2.md')
      const after = readDeal(s, DEAL)!
      expect(isDismissedSuggestion(after.stage_provenance)).toBe(true)
      expect(JSON.stringify(after.stage_provenance!.dismissed)).not.toContain(SECRET)
    })
  })

  describe('NB1 an unreadable suppression list is never overwritten', () => {
    const TORN = '{"v":1,"salt":"0123456789abcdef0123456789abcdef","hashes":["aa11bb22","cc33dd44"'
    const listPath = (): string => join(brainDir(s), 'forgotten.json')

    it('a dismissal is refused and writes nothing while forgotten.json cannot be read', async () => {
      await ingest(meeting('discovery', { role: 'CFO' }), '2026-06-01', 'm1.md')
      await addSuppressedForms(s, ['Someone Else'])
      writeFileSync(listPath(), TORN)
      const r = await dismissEntityField(s, { kind: 'person', id: MARIA, field: 'role' }, 'CFO')
      expect(r.ok).toBe(false)
      expect(readFileSync(listPath(), 'utf8')).toBe(TORN)
      expect(readCorrectionsJournal(s).some((e) => e.kind === 'field_dismiss')).toBe(false)
    })

    it('replay warns and leaves the list and the entities alone', async () => {
      await ingest(meeting('discovery'), '2026-06-01', 'm1.md')
      await dismissStage('discovery')
      await addSuppressedForms(s, ['Someone Else'])
      const good = readFileSync(listPath(), 'utf8')
      writeFileSync(listPath(), TORN)
      expect(purgeBrain(s, { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
      await ingest(meeting('discovery'), '2026-06-01', 'm1.md')
      const r = await replayCorrections(s)
      expect(r.warnings.length).toBeGreaterThan(0)
      expect(readFileSync(listPath(), 'utf8')).toBe(TORN)
      expect(good).toContain('hashes')
    })

    it('a later sighting does not turn a dismissed value back into a pending one', async () => {
      await ingest(meeting('discovery'), '2026-06-01', 'm1.md')
      await dismissStage('discovery')
      writeFileSync(listPath(), TORN)
      await ingest(meeting('discovery'), '2026-06-03', 'm2.md')
      const d = readDeal(s, DEAL)!
      expect(isDismissedSuggestion(d.stage_provenance)).toBe(true)
      expect(d.stage).toBe('')
      expect(readFileSync(listPath(), 'utf8')).toBe(TORN)
    })
  })

  describe('a replayed fingerprint that matches nothing is logged', () => {
    it('warns once without printing the fingerprint', async () => {
      await ingest(meeting('discovery'), '2026-06-01', 'm1.md')
      await dismissStage('discovery')
      expect(purgeBrain(s, { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
      await ingest(meeting('another-stage'), '2026-06-01', 'm1.md')
      const warn = vi.spyOn(mainLog, 'warn').mockImplementation(() => {})
      await replayCorrections(s)
      const calls = warn.mock.calls.map((c) => String(c[0]))
      warn.mockRestore()
      expect(calls.filter((m) => m.includes('matched no value'))).toHaveLength(1)
      expect(calls.join('\n')).not.toMatch(/fp1:/)
    })
  })

  describe('B4 a dismissed value is never shown by the other readers', () => {
    it('the attention queue raises nothing for a dismissed ambiguous value', async () => {
      await ingest(meeting('', { role: 'Maybe CFO', conf: 'AMBIGUOUS' }), '2026-06-01', 'm1.md')
      const roleItems = async () =>
        (await computeAttention(s)).filter((i) => i.kind === 'ambiguous' && i.detail.startsWith('Role'))
      expect(await roleItems()).toHaveLength(1)
      expect((await dismissEntityField(s, { kind: 'person', id: MARIA, field: 'role' }, 'Maybe CFO')).ok).toBe(true)
      expect(await roleItems()).toEqual([])
    })

    it('the multi-account lint ignores a dismissed organization', async () => {
      await ingest(meeting('', { org: 'Acme' }), '2026-06-01', 'm1.md')
      await ingest(meeting('', { org: 'Globex' }), '2026-06-02', 'm2.md')
      expect(lintPerson(MARIA, readPerson(s, MARIA)!)).toHaveLength(1)
      expect((await dismissEntityField(s, { kind: 'person', id: MARIA, field: 'org' }, 'Globex')).ok).toBe(true)
      expect(lintPerson(MARIA, readPerson(s, MARIA)!)).toEqual([])
    })
  })
})
