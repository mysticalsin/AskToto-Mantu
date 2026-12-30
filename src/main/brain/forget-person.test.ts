import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import type { Settings } from '@shared/ipc'
import {
  DealEntitySchema,
  MeetingExtractionSchema,
  PersonEntitySchema,
  type MeetingExtraction,
  type MeetingRef
} from '@shared/brain'

const audit = vi.hoisted(() => vi.fn())
vi.mock('./../logger', async (orig) => ({ ...(await orig<typeof import('../logger')>()), auditLog: audit }))
vi.mock('electron')
const wiki = vi.hoisted(() => ({ fail: false, refuse: false }))
const copies = vi.hoisted(() => ({ unreadable: 0 }))
const silentReads = vi.hoisted(() => new Set<string>())
const onRead = vi.hoisted(() => ({ tell: (_path: string): void => undefined }))
vi.mock('../transcripts', async (orig) => {
  const real = await orig<typeof import('../transcripts')>()
  return {
    ...real,
    readSavedFile: (path: string): string => {
      onRead.tell(path)
      if (silentReads.has(path)) throw Object.assign(new Error('no answer'), { code: 'EIO' })
      return real.readSavedFile(path)
    }
  }
})
vi.mock('./retract-copies', async (orig) => {
  const real = await orig<typeof import('./retract-copies')>()
  return {
    ...real,
    scrubCopies: async (...args: Parameters<typeof real.scrubCopies>) => {
      const out = await real.scrubCopies(...args)
      return { ...out, unverifiable: out.unverifiable + copies.unreadable }
    }
  }
})
vi.mock('./publish', async (orig) => {
  const real = await orig<typeof import('./publish')>()
  return {
    ...real,
    removeFromWiki: (...args: Parameters<typeof real.removeFromWiki>) => {
      if (wiki.fail) throw new Error('synthetic wiki failure')
      if (wiki.refuse) return Promise.resolve(false)
      return real.removeFromWiki(...args)
    }
  }
})

import { useStorageForTests } from '../infra/storage/meetings-storage'
import { mergeEntities, readCorrectionsJournal, rejectCommitment, replayCorrections } from './corrections'
import { recordCommitmentMark, readHumanMarks } from './human-marks'
import { readDealDecisions, recordDealDecision } from './deal-decisions'
import type { DealDecision } from '@shared/brain-decision'
import { mergeExtraction } from './merge-extraction'
import { startReorganize } from './foundation/maintain'
import { publishAll, publishEntity, wikiDir } from './publish'
import {
  brainDir,
  listEntities,
  readAccount,
  readDeal,
  readGraph,
  readIndex,
  readMeetingExtraction,
  purgeBrain,
  readPerson,
  slugify,
  writeDeal,
  writeIndex,
  writeMeetingExtraction,
  writePerson
} from './store'
import { forgetPerson, personIdHash, scrubExtractionOf } from './forget-person'
import { makeMatcher } from './forget-scrub'
import { isSuppressed, suppressForgotten } from './forget-suppress'
import { retainExtraction } from './retention-stage'
import { brainPreservedRelDir } from './brain-root'
import { commitmentKey } from './entity-values'

/**
 * BRAIN-S4 "forget a person": a data-subject erasure of ONE person across the entity files, every meeting extraction,
 * the recruiting evidence, the correction journal, the human marks, the copies and the graph and wiki, then a
 * no-resurrection replay. The person is "Quentin Vale"; every string that identifies him carries QUENTIN or VALE.
 */

const A = '2026-06-01_100000-alpha-call.md'
const B = '2026-06-02_100000-bravo-call.md'
const R = '2026-06-03_100000-interview.md'
const NAME = 'Quentin Vale'

const METRICS = {
  talk_ratio_you: 0.5,
  words_you: 40,
  words_others: 60,
  unattributed_share: 0,
  questions_you: 3,
  open_questions_you: 1,
  longest_monologue_you_words: 20,
  longest_monologue_you_seconds: 20,
  interruptions_by_you: null,
  interruptions_of_you: null,
  next_step_agreed: true,
  next_step_dated: true,
  next_step_source: 'none'
}

let folder: string
let s: Settings

const meetingMd = (title: string, date: string): string =>
  [
    '---',
    'type: meeting-transcript',
    'mode: "meeting"',
    `date: ${date}`,
    `title: "${title}"`,
    '---',
    '',
    `# ${title}`,
    ''
  ].join('\n')

const ref = (file: string, date: string): MeetingRef => ({ file, date, title: file })

async function seed(): Promise<void> {
  for (const [f, t, d] of [
    [A, 'alpha', '2026-06-01'],
    [B, 'bravo', '2026-06-02'],
    [R, 'interview', '2026-06-03']
  ] as const)
    writeFileSync(join(folder, f), meetingMd(t, d))
  const xa = MeetingExtractionSchema.parse({
    title24: 'alpha kickoff',
    account: { name: 'Acme', sector: 'banking', confidence: 'EXTRACTED' },
    people: [
      { name: NAME, role: 'Head of QUENTIN-ops', org: 'Acme' },
      { name: 'Q. Vale', role: null, org: 'Acme' },
      { name: 'Dana Roe', role: 'CFO', org: 'Acme' }
    ],
    deal: {
      name: 'Acme Core',
      stage: 'proposal',
      win_likelihood_band: 'good',
      band_evidence: 'Dana is keen',
      velocity: { signal: 'hard-calendar-gate', evidence: 'Friday' }
    },
    signals: [
      {
        kind: 'positive',
        statement: 'Quentin Vale loves the roadmap',
        quote: 'Quentin Vale said the roadmap is great',
        confidence: 'EXTRACTED'
      },
      { kind: 'positive', statement: 'Dana likes the price', quote: 'Dana: the price works', confidence: 'EXTRACTED' }
    ],
    commitments: [
      { text: 'Quentin Vale sends the security pack', by: NAME, quote: '', confidence: 'EXTRACTED' },
      { text: 'Send pricing', by: 'Dana Roe', quote: '', confidence: 'EXTRACTED' }
    ],
    opportunity: {
      run: { status: 'complete', tier: 'full', windows_run: 1, windows_total: 1, omitted: [] },
      objections: [
        {
          objection: 'Too slow',
          quote: 'Quentin Vale: it feels slow',
          response: '',
          response_quote: '',
          resolved: 'unclear',
          confidence: 'INFERRED'
        },
        {
          objection: 'Too dear',
          quote: 'Dana: it is dear',
          response: '',
          response_quote: '',
          resolved: 'unclear',
          confidence: 'INFERRED'
        }
      ]
    },
    call_metrics: {
      talk_ratio_you: 0.4,
      words_you: 40,
      words_others: 60,
      unattributed_share: 0,
      questions_you: 3,
      open_questions_you: 1,
      longest_monologue_you_words: 20,
      longest_monologue_you_seconds: 20,
      interruptions_by_you: null,
      interruptions_of_you: null,
      next_step_agreed: true,
      next_step_dated: true,
      next_step_source: 'none'
    }
  })
  xa.source_file = A
  xa.date = '2026-06-01'
  const xb = MeetingExtractionSchema.parse({
    title24: 'bravo follow-up',
    account: { name: 'Acme', sector: 'banking', confidence: 'EXTRACTED' },
    people: [
      { name: 'Dana Roe', role: 'CFO', org: 'Acme' },
      { name: NAME, role: 'COO', org: 'Acme' }
    ],
    deal: { name: 'Acme Core', stage: 'negotiation' },
    signals: [
      { kind: 'neutral', statement: 'Dana will revert', quote: 'Dana: I will revert', confidence: 'EXTRACTED' }
    ],
    commitments: [{ text: 'Schedule the review', by: 'Dana Roe', quote: '', confidence: 'EXTRACTED' }]
  })
  xb.source_file = B
  xb.date = '2026-06-02'
  const xr = MeetingExtractionSchema.parse({
    title24: 'interview',
    people: [{ name: NAME, role: null, org: null }],
    call_type: { category: 'recruiting', subtype: 'screening', source: 'user', confidence: 1 },
    retain_until: '2027-06-03',
    recruiting: {
      candidate: NAME,
      role: 'Engineer',
      evidence: [{ kind: 'skill', statement: 'Knows Rust', quote: 'I know Rust well', confidence: 'EXTRACTED' }],
      questions: []
    }
  })
  xr.source_file = R
  xr.date = '2026-06-03'
  for (const [x, f, d] of [
    [xa, A, '2026-06-01'],
    [xb, B, '2026-06-02']
  ] as const) {
    await mergeExtraction(s, x, ref(f, d))
    await writeMeetingExtraction(s, slugify(f), x)
  }
  await writeMeetingExtraction(s, slugify(R), xr)
  const idx = readIndex(s)
  for (const f of [A, B, R]) idx.ingested[f] = { at: 1, ok: true }
  await writeIndex(s, idx)
}

async function humanEdits(): Promise<void> {
  expect((await mergeEntities(s, { kind: 'person', fromId: 'q-vale', intoId: 'quentin-vale' })).ok).toBe(true)
  expect(
    (
      await rejectCommitment(s, {
        personSlug: 'quentin-vale',
        dealSlug: 'acme-core',
        text: 'Quentin Vale sends the security pack'
      })
    ).ok
  ).toBe(true)
  expect(
    (await rejectCommitment(s, { personSlug: 'dana-roe', dealSlug: 'acme-core', text: 'Schedule the review' })).ok
  ).toBe(true)
  await recordCommitmentMark(s, 'acme-core', commitmentKey('Quentin Vale sends the security pack'), 'kept')
  await recordCommitmentMark(s, 'acme-core', commitmentKey('Schedule the review'), 'kept')
}

function plantCopies(): void {
  const root = brainDir(s)
  mkdirSync(`${root}.backup-v1/entities/person`, { recursive: true })
  writeFileSync(`${root}.backup-v1/entities/person/quentin-vale.json`, JSON.stringify({ name: NAME }))
  const preserved = join(folder, brainPreservedRelDir())
  mkdirSync(preserved, { recursive: true })
  writeFileSync(
    join(preserved, 'corrections.before-restore.json'),
    JSON.stringify([
      {
        seq: 0,
        at: 'x',
        kind: 'commitment_reject',
        payload: { personSlug: 'quentin-vale', text: 'Quentin Vale sends the security pack' }
      }
    ])
  )
  writeFileSync(
    join(root, 'corrections.corrupt-1.json'),
    '[{"seq":0,"kind":"entity_rename","payload":{"newName":"Quentin Vale"}'
  )
}

/** Every file under the meetings folder, apart from the meeting transcripts themselves, that still names him. */
function filesContaining(...needles: string[]): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (![A, B, R].includes(name)) {
        const text = readFileSync(path, 'utf8').toLowerCase()
        if (needles.some((n) => text.includes(n.toLowerCase()))) out.push(path.replace(folder, ''))
      }
    }
  }
  walk(folder)
  return out
}

beforeEach(async () => {
  audit.mockClear()
  wiki.refuse = false
  copies.unreadable = 0
  wiki.fail = false
  silentReads.clear()
  useStorageForTests()
  folder = mkdtempSync(join(tmpdir(), 'synthetic-forget-'))
  s = { meetingsFolder: folder, encryptTranscripts: false, publishBrainPages: true } as Settings
  await seed()
  await humanEdits()
  await publishAll(s)
  plantCopies()
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

describe('before the erasure (the residue is real)', () => {
  it('the person is spread over many stores', () => {
    expect(filesContaining('quentin', 'vale').length).toBeGreaterThan(8)
  })
})

describe('forgetPerson', () => {
  it('takes the person out of the readable pages Reorganize wrote', async () => {
    expect((await startReorganize(s)).ok).toBe(true)
    const own = join(brainDir(s), 'people', 'quentin-vale.md')
    expect(existsSync(own)).toBe(true)
    const r = await forgetPerson(s, 'quentin-vale')
    expect(r.ok && r.found && r.complete).toBe(true)
    expect(existsSync(own)).toBe(false)
    expect(existsSync(join(brainDir(s), 'people', 'dana-roe.md'))).toBe(true)
    expect(filesContaining('quentin', 'vale')).toEqual([])
  })

  it('QA-2121 reports incomplete and keeps the entity when the wiki removal fails, and a retry finishes the job', async () => {
    wiki.fail = true
    const first = await forgetPerson(s, 'quentin-vale')
    expect(first.ok && first.found && first.complete).toBe(false)
    expect(readPerson(s, 'quentin-vale')).not.toBeNull()
    expect(audit).toHaveBeenLastCalledWith('brain.person_forgotten', expect.objectContaining({ complete: false }))
    wiki.fail = false
    const second = await forgetPerson(s, 'quentin-vale')
    expect(second.ok && second.found && second.complete).toBe(true)
    expect(readPerson(s, 'quentin-vale')).toBeNull()
    expect(filesContaining('quentin', 'vale')).toEqual([])
  })

  it('does not count a page it could not remove as removed', async () => {
    // Publishing off: every page step is then a removal, so each one is refused. A rewritten page would be a real one.
    s.publishBrainPages = false
    wiki.refuse = true
    const r = await forgetPerson(s, 'quentin-vale')
    expect(r).toMatchObject({ complete: false, counts: { wiki_pages: 0 } })
  })

  it('reports how many saved copies it could not read', async () => {
    copies.unreadable = 2
    const r = await forgetPerson(s, 'quentin-vale')
    expect(r).toMatchObject({ complete: true, counts: { unverifiable: 2 } })
  })

  it('leaves no trace of the person in any store, while everyone else survives', async () => {
    const r = await forgetPerson(s, 'quentin-vale')
    expect(r.ok && r.found && r.complete).toBe(true)
    expect(filesContaining('quentin', 'vale')).toEqual([])
    expect(readPerson(s, 'quentin-vale')).toBeNull()
    expect(listEntities(s, 'person')).not.toContain('q-vale')
    const dana = readPerson(s, 'dana-roe')!
    expect(dana.meetings.map((m) => m.file).sort()).toEqual([A, B])
    expect(dana.commitments.map((c) => c.text)).toEqual(['Send pricing', 'Schedule the review'])
    expect(readAccount(s, 'acme')!.people).toEqual(['Dana Roe'])
    const deal = readDeal(s, 'acme-core')!
    expect(deal.signals.map((x) => x.statement)).toEqual(['Dana likes the price', 'Dana will revert'])
    expect(readGraph(s).nodes.some((n) => n.id.includes('quentin'))).toBe(false)
    expect(readGraph(s).nodes.some((n) => n.id === 'person:dana-roe')).toBe(true)
  })

  it('removes the person from stored extractions: people, commitments, quotes, the opportunity items and the recruiting evidence', async () => {
    await forgetPerson(s, 'quentin-vale')
    const a = readMeetingExtraction(s, slugify(A))!
    expect(a.people.map((p) => p.name)).toEqual(['Dana Roe'])
    expect(a.commitments.map((c) => c.by)).toEqual(['Dana Roe'])
    expect(a.signals).toHaveLength(1)
    expect(a.opportunity?.objections.map((o) => o.objection)).toEqual(['Too dear'])
    // Dana is a participant too, so the call metrics (about the user's own talk) stay on a call with someone else
    expect(a.call_metrics).toBeDefined()
    const r = readMeetingExtraction(s, slugify(R))!
    expect(r.recruiting).toBeUndefined()
    expect(r.retain_until).toBeUndefined()
    expect(r.people).toEqual([])
    expect(r.call_type?.category).toBe('recruiting')
  })

  it('drops the call metrics of a call that had the person as its only counterpart', () => {
    const x = MeetingExtractionSchema.parse({
      people: [{ name: NAME, role: null, org: null }],
      call_metrics: METRICS
    })
    const r = scrubExtractionOf(x, makeMatcher([NAME]))
    expect(r.x.call_metrics).toBeUndefined()
    expect(r.x.people).toEqual([])
  })

  it('reads the transcript to drop the metrics of a call that had the person as its only counterpart when the model named nobody', async () => {
    const S = '2026-06-04_100000-solo-call.md'
    const D = '2026-06-05_100000-duo-call.md'
    const turn = (t: string, who: string, text: string): string => `**[${t}] ${who}:** ${text}`
    const opening = [
      turn('10:00:00', 'You', 'What does your approval process look like?'),
      turn('10:00:20', `Them (${NAME})`, 'The price is too high.')
    ]
    writeFileSync(join(folder, S), [meetingMd('solo', '2026-06-04'), ...opening].join('\n'))
    writeFileSync(
      join(folder, D),
      [meetingMd('duo', '2026-06-05'), ...opening, turn('10:00:30', 'Them (Dana Roe)', 'Dana here.')].join('\n')
    )
    for (const [f, d] of [
      [S, '2026-06-04'],
      [D, '2026-06-05']
    ] as const)
      await writeMeetingExtraction(
        s,
        slugify(f),
        MeetingExtractionSchema.parse({ source_file: f, date: d, call_metrics: METRICS })
      )
    expect((await forgetPerson(s, 'quentin-vale')).ok).toBe(true)
    expect(readMeetingExtraction(s, slugify(S))!.call_metrics).toBeUndefined()
    expect(readMeetingExtraction(s, slugify(D))!.call_metrics).toBeDefined()
  })

  it('scrubs the correction journal into content-free tombstones, the marks, and every copy', async () => {
    const before = readCorrectionsJournal(s)
    await forgetPerson(s, 'quentin-vale')
    const text = readFileSync(join(brainDir(s), 'corrections.json'), 'utf8')
    expect(text).not.toMatch(/quentin|vale/i)
    expect(text).toContain('"retracted"')
    const kept = readCorrectionsJournal(s)
    expect(kept.find((e) => e.kind === 'entity_merge')).toBeUndefined()
    expect(kept.filter((e) => e.kind === 'commitment_reject').map((e) => (e.payload as { text: string }).text)).toEqual(
      ['Schedule the review']
    )
    expect(kept.length).toBeLessThan(before.length)
    const marks = await readHumanMarks(s)
    expect(Object.keys(marks.commitmentStatus)).toEqual([`acme-core::${commitmentKey('Schedule the review')}`])
    expect(existsSync(`${brainDir(s)}.backup-v1`)).toBe(false)
    expect(filesContaining('quentin')).toEqual([])
  })

  it('drops a deal decision whose reason names the person and keeps the others, copies included', async () => {
    const base: DealDecision = {
      result: 'lost',
      decided_on: '2026-06-10',
      reason_category: 'authority',
      reason: 'Quentin Vale left the company.',
      evidence: [A],
      at: '2026-06-10T10:00:00.000Z'
    }
    const other: DealDecision = { ...base, reason: 'Budget was frozen.' }
    await recordDealDecision(s, 'acme-core', base)
    await recordDealDecision(s, 'other-deal', other)
    const copy = join(brainDir(s), 'deal-decisions.corrupt-9.json')
    writeFileSync(copy, JSON.stringify({ v: 1, decisions: { 'acme-core': base, 'other-deal': other } }))
    await forgetPerson(s, 'quentin-vale')
    expect(Object.keys((await readDealDecisions(s)).decisions)).toEqual(['other-deal'])
    expect(Object.keys(JSON.parse(readFileSync(copy, 'utf8')).decisions)).toEqual(['other-deal'])
    expect(filesContaining('quentin', 'vale')).toEqual([])
  })

  it('takes the notes that name the person out of the index, and leaves the others', async () => {
    const idx = readIndex(s)
    const others = 'Person "Dana Roe" is linked to multiple accounts: Acme, Bolt'
    await writeIndex(s, {
      ...idx,
      warnings: ['Person "Quentin Vale" is linked to multiple accounts: Acme, Bolt', others]
    })

    expect(await forgetPerson(s, 'quentin-vale')).toMatchObject({ found: true, complete: true })

    expect(readIndex(s).warnings).toEqual([others])
  })

  it('finishes, and says a copy could not be read, when this version cannot read the index at all', async () => {
    const newer = '{"schema_version":999,"warnings":["Person \\"Quentin Vale\\" is linked to multiple accounts"]}'
    writeFileSync(join(brainDir(s), 'index.json'), newer)

    expect(await forgetPerson(s, 'quentin-vale')).toMatchObject({ complete: true, counts: { unverifiable: 1 } })

    expect(readPerson(s, 'quentin-vale')).toBeNull()
    expect(readFileSync(join(brainDir(s), 'index.json'), 'utf8')).toBe(newer)
  })

  it('keeps the receipt content-free: counts and a short id hash, never the name', async () => {
    const r = await forgetPerson(s, 'quentin-vale')
    expect(r.ok && r.found && r.idHash).toBe(personIdHash('quentin-vale'))
    expect(JSON.stringify(r)).not.toMatch(/quentin|vale/i)
    const calls = audit.mock.calls.filter((c) => c[0] === 'brain.person_forgotten')
    expect(calls).toHaveLength(1)
    expect(JSON.stringify(calls)).not.toMatch(/quentin|vale/i)
    expect(calls[0]?.[1]).toMatchObject({ complete: true })
  })

  it('reports an unknown person without touching anything, and is idempotent when repeated', async () => {
    const none = await forgetPerson(s, 'nobody-here')
    expect(none).toMatchObject({ ok: true, found: false })
    await forgetPerson(s, 'quentin-vale')
    const again = await forgetPerson(s, 'quentin-vale')
    expect(again).toMatchObject({ ok: true, found: false })
    expect(readPerson(s, 'dana-roe')).not.toBeNull()
  })

  it('refuses an empty request', async () => {
    expect((await forgetPerson(s, '  ')).ok).toBe(false)
  })
})

describe('forgetPerson while the disk does not answer', () => {
  function noAnswer(silent: (path: string) => boolean, code: 'EIO' | 'EBUSY'): void {
    const ask = (path: string): string => {
      if (silent(path)) throw Object.assign(new Error('no answer'), { code })
      return path
    }
    useStorageForTests({
      fs: {
        readdir: async (path) => readdir(ask(path)),
        readFile: async (path) => readFile(ask(path)),
        readFileBounded: async (path) => readFile(ask(path)),
        realpath: async (path) => realpath(path),
        stat: async (path) => stat(ask(path)),
        lstat: async (path) => {
          const stats = await lstat(ask(path))
          return { isSymbolicLink: stats.isSymbolicLink(), stats }
        }
      }
    })
  }

  /** An entity that has nothing to do with the person, and whose file stays silent. */
  async function silentBystander(): Promise<void> {
    await writePerson(s, 'bo-larsen', PersonEntitySchema.parse({ id: 'bo-larsen', name: 'Bo Larsen' }))
    noAnswer((path) => basename(path) === 'bo-larsen.json', 'EIO')
  }

  it('is not finished while the index is silent: a note in it may name him', async () => {
    noAnswer((path) => basename(path) === 'index.json', 'EIO')
    expect(await forgetPerson(s, 'quentin-vale')).toMatchObject({ found: true, complete: false })

    useStorageForTests()
    expect(await forgetPerson(s, 'quentin-vale')).toMatchObject({ found: true, complete: true })
  })

  /** What still names him, apart from the person files a retry needs. */
  const stillNamed = (): string[] => {
    const entities = join(brainDir(s), 'entities', 'person').replace(folder, '')
    return filesContaining('quentin', 'vale').filter((path) => !path.startsWith(entities))
  }

  it('erases him everywhere it can when an unrelated file is silent, and a later run completes', async () => {
    await silentBystander()

    const first = await forgetPerson(s, 'quentin-vale')

    expect(first).toMatchObject({ ok: true, found: true, complete: false })
    expect(stillNamed()).toEqual([])
    expect(readPerson(s, 'quentin-vale')).not.toBeNull() // still names the forms, for the next run

    useStorageForTests()
    await publishAll(s) // his record is still there: neither his page nor his index line comes back
    expect(stillNamed()).toEqual([])
    expect(await forgetPerson(s, 'quentin-vale')).toMatchObject({ ok: true, found: true, complete: true })
    expect(filesContaining('quentin', 'vale')).toEqual([])
  })

  it('removes the page of a silent record that names him, and keeps the pages of others', async () => {
    const deal = DealEntitySchema.parse({
      id: 'side-deal',
      name: 'Side Deal',
      account: 'Acme',
      stage: '',
      commitments: [{ text: 'Call back', by: NAME, meeting: B }]
    })
    await writeDeal(s, 'side-deal', deal)
    await publishEntity(s, 'deal', 'side-deal')
    const page = join(wikiDir(s), 'deals', 'side-deal.md')
    expect(readFileSync(page, 'utf8')).toContain(NAME)
    // Neither the gateway nor a direct read gets an answer. The old time makes the record be read, not remembered.
    const record = join(brainDir(s), 'entities', 'deal', 'side-deal.json')
    utimesSync(record, new Date(0), new Date(0))
    silentReads.add(record)
    noAnswer((path) => path === record, 'EIO')

    expect(await forgetPerson(s, 'quentin-vale')).toMatchObject({ complete: false })

    expect(existsSync(page)).toBe(false)
    expect(existsSync(join(wikiDir(s), 'people', 'dana-roe.md'))).toBe(true)

    // The disk answers again and the pages are written before the erasure is run again: the record still names him.
    silentReads.clear()
    useStorageForTests()
    await publishAll(s)
    expect(readFileSync(page, 'utf8')).toContain('Side Deal')
    expect(readFileSync(page, 'utf8')).not.toMatch(/quentin|vale/i)
    expect(await forgetPerson(s, 'quentin-vale')).toMatchObject({ complete: true })
    expect(filesContaining('quentin', 'vale')).toEqual([])
  })

  it('is not complete while a stored reading gives no answer, and no card names him from then on', async () => {
    const reading = join(brainDir(s), 'meetings', `${slugify(A)}.json`)
    utimesSync(reading, new Date(0), new Date(0)) // so that it is read, not remembered
    silentReads.add(reading)
    noAnswer((path) => path === reading, 'EIO')

    expect(await forgetPerson(s, 'quentin-vale')).toMatchObject({ ok: true, found: true, complete: false })

    silentReads.clear()
    useStorageForTests()
    await publishAll(s)
    expect(stillNamed()).toEqual([reading.replace(folder, '')])
    expect(await forgetPerson(s, 'quentin-vale')).toMatchObject({ complete: true })
    expect(filesContaining('quentin', 'vale')).toEqual([])
  })

  it('is complete when a stored reading is damaged and nothing can tell where the files are', async () => {
    writeFileSync(join(brainDir(s), 'meetings', `${slugify(A)}.json`), '{"people"')
    useStorageForTests({
      detector: { classify: async (files) => new Map(files.map((file) => [file.path, 'unknown'])) }
    })

    expect(await forgetPerson(s, 'quentin-vale')).toMatchObject({ ok: true, found: true, complete: true })

    useStorageForTests()
    expect(filesContaining('quentin', 'vale')).toEqual([])
  })

  it('leaves someone whose name is one of his aliases on the pages', async () => {
    const his = readPerson(s, 'quentin-vale')
    if (!his) throw new Error('not seeded')
    await writePerson(s, 'quentin-vale', { ...his, aliases: [...his.aliases, 'Robin'] })
    const robin = { id: 'robin', name: 'Robin', meetings: [ref(B, '2026-06-02')] }
    await writePerson(s, 'robin', PersonEntitySchema.parse(robin))
    const listed = (): boolean => readFileSync(join(wikiDir(s), 'index.md'), 'utf8').includes('people/robin.md')

    await silentBystander()
    expect(await forgetPerson(s, 'quentin-vale')).toMatchObject({ complete: false })
    expect(listed()).toBe(true)

    useStorageForTests()
    expect(await forgetPerson(s, 'quentin-vale')).toMatchObject({ complete: true })
    await publishAll(s)
    expect(listed()).toBe(true)
    expect(existsSync(join(wikiDir(s), 'people', 'robin.md'))).toBe(true)
  })

  it('does not call a name unknown while a silent file may be theirs', async () => {
    await silentBystander()
    expect((await forgetPerson(s, 'nobody-here')).ok).toBe(false)
  })

  it('removes his own page when the confidential check gets no answer', async () => {
    const page = join(wikiDir(s), 'people', 'quentin-vale.md')
    expect(existsSync(page)).toBe(true)
    // The meetings folder cannot be listed, so no page can be written again.
    noAnswer((path) => path === folder, 'EBUSY')

    const result = await forgetPerson(s, 'quentin-vale')

    expect(result).toMatchObject({ ok: true, found: true, complete: false })
    expect(existsSync(page)).toBe(false)
    // The index cannot be written again either, and the old one lists him.
    expect(existsSync(join(wikiDir(s), 'index.md'))).toBe(false)
    expect(stillNamed()).toEqual([])
  })
})

describe('no resurrection after the erasure', () => {
  it('a re-extracted meeting naming the person is suppressed before it can reach the merge', async () => {
    await forgetPerson(s, 'quentin-vale')
    expect(isSuppressed(s, NAME)).toBe(true)
    const again = MeetingExtractionSchema.parse({
      people: [
        { name: NAME, role: 'COO', org: 'Acme' },
        { name: 'Dana Roe', role: 'CFO', org: 'Acme' }
      ],
      commitments: [{ text: 'Quentin Vale will call back', by: NAME, quote: '', confidence: 'EXTRACTED' }],
      signals: [{ kind: 'positive', statement: 'good', quote: 'Quentin Vale agreed', confidence: 'EXTRACTED' }]
    })
    const { extraction, changed } = suppressForgotten(s, again)
    expect(changed).toBeGreaterThan(0)
    expect(extraction.people.map((p) => p.name)).toEqual(['Dana Roe'])
    expect(extraction.commitments).toEqual([])
    expect(extraction.signals).toEqual([])
    await mergeExtraction(s, extraction, ref(B, '2026-06-02'))
    expect(listEntities(s, 'person')).not.toContain('quentin-vale')
  })

  it('the suppression list stores salted hashes, not the name, and an unrelated name passes', async () => {
    await forgetPerson(s, 'quentin-vale')
    const text = readFileSync(join(brainDir(s), 'forgotten.json'), 'utf8')
    expect(text).not.toMatch(/quentin|vale/i)
    expect(JSON.parse(text).unfinished).toEqual([]) // pages are written without a second look again
    expect(isSuppressed(s, 'Dana Roe')).toBe(false)
    const clean = MeetingExtractionSchema.parse({ people: [{ name: 'Dana Roe', role: null, org: null }] })
    expect(suppressForgotten(s, clean)).toEqual({ extraction: clean, changed: 0 })
  })

  it('replaying the journal after the erasure does not bring the person back', async () => {
    await forgetPerson(s, 'quentin-vale')
    await replayCorrections(s)
    expect(listEntities(s, 'person')).not.toContain('quentin-vale')
    expect(listEntities(s, 'person')).not.toContain('q-vale')
    expect(filesContaining('quentin', 'vale')).toEqual([])
  })

  it('a rebuild of the brain keeps the person suppressed', async () => {
    await forgetPerson(s, 'quentin-vale')
    expect(isSuppressed(s, NAME)).toBe(true)
    expect(purgeBrain(s, { mode: 'rebuild', preserveCorrections: true }).ok).toBe(true)
    expect(isSuppressed(s, NAME)).toBe(true)
    const again = MeetingExtractionSchema.parse({
      people: [
        { name: NAME, role: 'COO', org: 'Acme' },
        { name: 'Dana Roe', role: 'CFO', org: 'Acme' }
      ],
      commitments: [{ text: 'Quentin Vale will call back', by: NAME, quote: '', confidence: 'EXTRACTED' }],
      signals: [{ kind: 'positive', statement: 'good', quote: 'Quentin Vale agreed', confidence: 'EXTRACTED' }]
    })
    const { extraction, changed } = suppressForgotten(s, again)
    expect(changed).toBeGreaterThan(0)
    await mergeExtraction(s, extraction, ref(B, '2026-06-02'))
    expect(listEntities(s, 'person')).not.toContain('quentin-vale')
  })

  it('a re-extracted call that had the person as its only counterpart or candidate keeps no metrics and no recruiting evidence', async () => {
    await forgetPerson(s, 'quentin-vale')
    const again = MeetingExtractionSchema.parse({
      people: [{ name: NAME, role: 'COO', org: 'Acme' }],
      call_type: { category: 'recruiting', source: 'mode', confidence: 1 },
      call_metrics: METRICS,
      recruiting: { candidate: NAME, role: 'COO', evidence: [], questions: [] },
      retain_until: '2027-01-01'
    })
    const { extraction, changed } = suppressForgotten(s, again)
    expect(changed).toBeGreaterThan(0)
    expect(extraction.people).toEqual([])
    expect(extraction.call_metrics).toBeUndefined()
    expect(extraction.recruiting).toBeUndefined()
    expect(extraction.retain_until).toBeUndefined()
    expect(extraction.call_type?.category).toBe('recruiting')
  })

  it("the ingest gate reads the transcript's counterparts when the model named nobody", async () => {
    await forgetPerson(s, 'quentin-vale')
    const solo = [
      '---',
      'type: meeting-transcript',
      'mode: "sales"',
      'date: 2026-06-04',
      '---',
      '',
      '**[10:00:00] You:** What does your approval process look like?',
      '**[10:00:20] Them (Quentin Vale):** The price is too high.',
      '**[10:00:40] You:** I will send the proposal by Friday.'
    ].join('\n')
    const fresh = MeetingExtractionSchema.parse({ source_file: '2026-06-04_100000-solo.md', date: '2026-06-04' })
    const out = retainExtraction(s, fresh, solo, solo)
    expect(out.retention_skipped).toBeUndefined()
    expect(out.call_metrics).toBeUndefined()
    const pair = solo.replace('**[10:00:40] You:**', '**[10:00:30] Them (Dana Roe):** Dana here.\n**[10:00:40] You:**')
    expect(retainExtraction(s, fresh, pair, pair).call_metrics).toBeDefined()
  })
})

describe("the user's own ledger", () => {
  it("cannot be forgotten: 'you' is a word every record holds", async () => {
    await writePerson(s, 'you', PersonEntitySchema.parse({ id: 'you', name: 'You' }))
    const before = filesContaining('you').length
    const result = await forgetPerson(s, 'you')
    expect(result.ok).toBe(false)
    expect(readPerson(s, 'you')).not.toBeNull()
    expect(filesContaining('you').length).toBe(before)
  })
})

describe('forgetPerson and the first name used alone', () => {
  const HER = 'Nadia Haddad'
  const hers = '2026-06-04_090000-planning.md'
  const namesake = '2026-06-05_090000-review.md'
  const absent = '2026-06-06_090000-standup.md'
  const both = '2026-06-07_090000-workshop.md'

  async function meeting(file: string, day: string, people: string[], promises: string[]): Promise<MeetingExtraction> {
    const md = meetingMd(file, `${day}T09:00:00`)
    writeFileSync(join(folder, file), md)
    const x = MeetingExtractionSchema.parse({
      account: { name: 'Litware', sector: 'banking', confidence: 'EXTRACTED' },
      people: people.map((name) => ({ name, role: null, org: 'Litware' })),
      deal: { name: 'Litware Rollout', stage: 'proposal' },
      signals: promises.map((text) => ({ kind: 'positive', statement: `Agreed: ${text}`, confidence: 'EXTRACTED' })),
      commitments: promises.map((text) => ({ text, by: 'you', quote: '', confidence: 'EXTRACTED' }))
    })
    x.source_file = file
    x.date = day
    await mergeExtraction(s, x, ref(file, day))
    await writeMeetingExtraction(s, slugify(file), x)
    return x
  }

  const scene = async (): Promise<MeetingExtraction> => {
    const first = await meeting(hers, '2026-06-04', [HER], ['send the recap to Nadia by Thursday', 'book a room'])
    await meeting(namesake, '2026-06-05', ['Nadia Benali'], ['ask Nadia for the figures'])
    await meeting(absent, '2026-06-06', ['Dana Roe'], ['thank Nadia for the slides'])
    await meeting(both, '2026-06-07', [HER, 'Nadia Benali'], ['show Nadia the draft'])
    await publishAll(s)
    return first
  }

  const promised = (): string[] =>
    [...readDeal(s, 'litware-rollout')!.commitments, ...(readPerson(s, 'you')?.commitments ?? [])].map((c) => c.text)
  const stored = (file: string): string => JSON.stringify(readMeetingExtraction(s, slugify(file)))

  it('removes a promise that names her by first name from the meetings where it can only mean her', async () => {
    await scene()
    expect(await forgetPerson(s, slugify(HER))).toMatchObject({ ok: true, found: true, complete: true })
    expect(stored(hers)).not.toContain('Nadia')
    expect(stored(hers)).toContain('book a room')
    expect(promised()).not.toContain('send the recap to Nadia by Thursday')
    const account = JSON.stringify(readAccount(s, 'litware'))
    expect(account).not.toContain('recap to Nadia')
    const pages = filesContaining('recap to Nadia')
    expect(pages).toEqual([])
  })

  it('leaves the first name where another person has it, and where she took no part', async () => {
    await scene()
    await forgetPerson(s, slugify(HER))
    expect(stored(namesake)).toContain('ask Nadia for the figures')
    expect(stored(absent)).toContain('thank Nadia for the slides')
    expect(stored(both)).toContain('show Nadia the draft')
    for (const text of ['ask Nadia for the figures', 'thank Nadia for the slides', 'show Nadia the draft']) {
      expect(promised(), text).toContain(text)
    }
    expect(readPerson(s, 'nadia-benali')!.name).toBe('Nadia Benali')
  })

  it('keeps the first name out when that meeting is read again, and nowhere else', async () => {
    const first = await scene()
    await forgetPerson(s, slugify(HER))
    const again = suppressForgotten(s, first, readFileSync(join(folder, hers), 'utf8')).extraction
    expect(again.commitments.map((c) => c.text)).toEqual(['book a room'])
    const other = MeetingExtractionSchema.parse({
      commitments: [{ text: 'thank Nadia for the slides', by: 'you', quote: '', confidence: 'EXTRACTED' }]
    })
    const md = readFileSync(join(folder, absent), 'utf8')
    expect(suppressForgotten(s, other, md).changed).toBe(0)
    // The same date with another person of that first name in it is left alone.
    const shared = MeetingExtractionSchema.parse({
      ...other,
      people: [{ name: 'Nadia Benali', role: null, org: null }]
    })
    expect(suppressForgotten(s, shared, readFileSync(join(folder, hers), 'utf8')).extraction.commitments).toHaveLength(
      1
    )
  })

  it('leaves the first name where somebody else of that name is only mentioned, in full', async () => {
    await meeting(hers, '2026-06-04', [HER], ['send the recap to Nadia by Thursday', 'copy Nadia Benali on it'])
    await forgetPerson(s, slugify(HER))
    expect(stored(hers)).toContain('send the recap to Nadia by Thursday')
    expect(promised()).toContain('copy Nadia Benali on it')
  })

  it('leaves the first name alone when the user has it too', async () => {
    await scene()
    s = { ...s, profile: { name: 'Nadia Roe' } } as Settings
    await forgetPerson(s, slugify(HER))
    expect(stored(hers)).toContain('send the recap to Nadia by Thursday')
  })

  it('never takes a word written small for a first name', async () => {
    await meeting(hers, '2026-06-04', ['Will Turner'], ['we will send the plan', 'thank Will for the plan'])
    await forgetPerson(s, 'will-turner')
    const texts = readMeetingExtraction(s, slugify(hers))!.commitments.map((c) => c.text)
    expect(texts).toEqual(['we will send the plan'])
  })
})

describe('forgetPerson and a first name that could mean something else', () => {
  const file = '2026-06-04_090000-planning.md'

  async function forget(id: string, people: string[], promises: Array<[string, string]>): Promise<string[]> {
    writeFileSync(join(folder, file), meetingMd(file, '2026-06-04T09:00:00'))
    const x = MeetingExtractionSchema.parse({
      people: people.map((name) => ({ name, role: null, org: 'Litware' })),
      deal: { name: 'Litware Rollout', stage: 'proposal' },
      commitments: promises.map(([by, text]) => ({ text, by, quote: '', confidence: 'EXTRACTED' }))
    })
    x.source_file = file
    x.date = '2026-06-04'
    await mergeExtraction(s, x, ref(file, '2026-06-04'))
    await writeMeetingExtraction(s, slugify(file), x)
    expect(await forgetPerson(s, id)).toMatchObject({ ok: true, complete: true })
    return readMeetingExtraction(s, slugify(file))!.commitments.map((c) => c.text)
  }

  it('leaves a word that is the surname of somebody else in the meeting', async () => {
    const order = 'send the signed order on Monday'
    const texts = await forget(
      'martin-dubois',
      ['Martin Dubois', 'Paul Martin'],
      [
        ['Paul Martin', order],
        ['you', 'ask Martin for the figures']
      ]
    )
    expect(texts).toEqual([order, 'ask Martin for the figures'])
    expect(readPerson(s, 'paul-martin')!.commitments.map((c) => c.text)).toEqual([order])
    expect(readDeal(s, 'litware-rollout')!.commitments.map((c) => c.text)).toContain(order)
  })

  it('leaves a word that is the surname of the user', async () => {
    s = { ...s, profile: { name: 'Anne Thomas' } } as Settings
    const texts = await forget('thomas-leroy', ['Thomas Leroy'], [['Anne Thomas', 'prepare the pricing sheet']])
    expect(texts).toEqual(['prepare the pricing sheet'])
  })

  it('leaves a word that follows another name in the text', async () => {
    const texts = await forget('martin-dubois', ['Martin Dubois'], [['you', 'copy the note to Paul Martin']])
    expect(texts).toEqual(['copy the note to Paul Martin'])
  })

  const ordinary: Array<[string, string]> = [
    ['Will Turner', 'Will send the deck by Friday'],
    ['Mark Hill', 'Mark the invoice as paid'],
    ['Grant Cole', 'Grant access to the test system'],
    ['May Lin', 'May need a second workshop'],
    ['Bill Ward', 'Bill the client in March'],
    ['Rose Park', 'Rose to 40 percent in Q3'],
    ['Pierre Blanc', 'Visit the Saint Pierre site']
  ]
  for (const [name, text] of ordinary) {
    it(`leaves "${text}" when ${name} is forgotten`, async () => {
      const texts = await forget(slugify(name), [name], [['you', text]])
      expect(texts).toEqual([text])
    })
  }

  it('still removes an ordinary word written as a name inside a sentence, and another name anywhere', async () => {
    const texts = await forget(
      'will-turner',
      ['Will Turner'],
      [
        ['you', 'thank Will for the plan'],
        ['you', 'send Will the deck'],
        ['you', 'Will owes us a date'],
        ['you', 'book a room']
      ]
    )
    expect(texts).toEqual(['Will owes us a date', 'book a room'])
  })

  it('still removes a name that starts a text', async () => {
    const texts = await forget('nadia-haddad', ['Nadia Haddad'], [['you', 'Nadia sends the recap']])
    expect(texts).toEqual([])
  })
})

describe('forgetPerson over many meetings', () => {
  it('reads each transcript once and gives the windows a turn on the way', async () => {
    const files = Array.from({ length: 25 }, (_, i) => `2026-05-${String(i + 1).padStart(2, '0')}_090000-sync.md`)
    for (const [i, file] of files.entries()) {
      const day = file.slice(0, 10)
      writeFileSync(join(folder, file), meetingMd(file, `${day}T09:00:00`))
      const x = MeetingExtractionSchema.parse({ people: [{ name: i ? 'Dana Roe' : 'Nadia Haddad' }] })
      x.source_file = file
      x.date = day
      if (!i) await mergeExtraction(s, x, ref(file, day))
      await writeMeetingExtraction(s, slugify(file), x)
    }
    let turns = 0
    let done = false
    const tick = (): void => {
      turns += 1
      if (!done) setImmediate(tick)
    }
    setImmediate(tick)
    const reads: Array<{ path: string; turn: number }> = []
    onRead.tell = (path) => {
      if (path.startsWith(folder) && path.endsWith('-sync.md')) reads.push({ path, turn: turns })
    }
    await forgetPerson(s, 'nadia-haddad')
    done = true
    onRead.tell = () => undefined
    const absent = reads.filter((r) => !r.path.endsWith(files[0]))
    expect(absent).toHaveLength(24)
    // The windows got a turn within the walk over them.
    expect(absent[20].turn).toBeGreaterThan(absent[1].turn)
  })
})
