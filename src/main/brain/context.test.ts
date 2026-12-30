import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { PersonEntitySchema, AccountEntitySchema, DealEntitySchema, MeetingExtractionSchema } from '@shared/brain'

vi.mock('electron')

/**
 * MQA-010 — Receipt Mode's relevance pass used to `.map(read)` the WHOLE brain before `.filter(match)`,
 * so every answer-mode ask stat+read+decrypt+Zod-parsed every person/account/deal file on the
 * synchronous IPC handler — hundreds of files on a OneDrive-backed `.brain`, even for a question that
 * named nobody. What these tests measure is therefore not the returned block but the FILES OPENED to
 * produce it, so the store module is wrapped to record each entity read and forward to the real one.
 */
const opened: string[] = []

vi.mock('./store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./store')>()
  return {
    ...actual,
    readPerson: (s: Settings, slug: string) => {
      opened.push(`person/${slug}`)
      return actual.readPerson(s, slug)
    },
    readAccount: (s: Settings, slug: string) => {
      opened.push(`account/${slug}`)
      return actual.readAccount(s, slug)
    },
    readDeal: (s: Settings, slug: string) => {
      opened.push(`deal/${slug}`)
      return actual.readDeal(s, slug)
    },
    // WP04A: matched records are read once through the stable snapshot reader (bytes + digest), so
    // that read is the one that counts as opening the entity file for MQA-010.
    loadMeetingExtraction: (s: Settings, slug: string) => {
      opened.push(`meeting/${slug}`)
      return actual.loadMeetingExtraction(s, slug)
    },
    readBrainEntitySnapshot: ((s: Settings, kind: 'person' | 'account' | 'deal', slug: string) => {
      opened.push(`${kind}/${slug}`)
      return actual.readBrainEntitySnapshot(s, kind, slug)
    }) as typeof actual.readBrainEntitySnapshot
  }
})

import { buildBrainContext, buildBrainContextWithSources, formatDeal, resetMatchKeyCacheForTests } from './context'
import {
  writePerson,
  writeAccount,
  writeDeal,
  readIndex,
  writeIndex,
  writeMeetingExtraction,
  removeMeetingExtraction
} from './store'
import { brainLookupFrom } from '../features/live-coach/coach-brain-context'
import { canonicalSourceRootId, extractionSlug } from './inputs'
import { brainContextFilesCurrent } from './context-dispatch'
import { createBrainContextEnvelope } from './context-envelope'
import { asksAboutRecentMeeting } from './meeting-notes'
import { configureMeetingSpeechReadLimitBytes } from '../features/meetings/meeting-speech'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { useStorageForTests } from '../infra/storage/meetings-storage'

const settingsFor = (folder: string): Settings => ({ meetingsFolder: folder }) as Settings

const ROOT = 'a'.repeat(64)
const digestOf = (file: string): string => createHash('sha256').update(file).digest('hex')

const MEETING = { file: 'm1.md', date: '2026-06-01', title: 'Renewal call', sourceRootId: ROOT }

/** The full WP04A source-reference shape: canonical root identity plus the ingestion-bound digest. */
const refFor = (kind: 'meeting' | 'provenance', source: string, date: string) => ({
  kind,
  source,
  date,
  sourceRootId: ROOT,
  sourceDigest: digestOf(source)
})

const PEOPLE = ['maria-silva', 'nadia-haddad', 'tom-becker', 'priya-raman', 'lars-jensen', 'chen-wei']
const ACCOUNTS = ['northwind-trading', 'initech', 'contoso-group']
const DEALS = ['latam-sap-ams', 'core-banking-refresh', 'nordics-rollout']

/** Display name for a slug — "maria-silva" -> "Maria Silva", so the block is assertable by name. */
const titleCase = (slug: string): string =>
  slug
    .split('-')
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ')

const personFor = (slug: string, aliases: string[] = []): ReturnType<typeof PersonEntitySchema.parse> =>
  PersonEntitySchema.parse({ id: slug, name: titleCase(slug), aliases, meetings: [MEETING] })

describe('buildBrainContext — relevance pass cost (MQA-010)', () => {
  let folder: string
  let s: Settings

  // Seed Main-only ingestion receipts the way ingest stamps them. Settle the index-write lane first so a
  // detached updateIndex from the preceding entity writes cannot land afterwards and clobber `ingested`.
  const seedReceipts = async (files: string[]): Promise<void> => {
    await settleBrainWritesForTests()
    const index = readIndex(s)
    const ingested = { ...index.ingested }
    for (const file of files) ingested[file] = { at: 1, ok: true, sourceRootId: ROOT, sourceDigest: digestOf(file) }
    await writeIndex(s, { ...index, ingested })
  }

  beforeEach(async () => {
    resetMatchKeyCacheForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-brain-context-'))
    s = settingsFor(folder)
    for (const slug of PEOPLE) await writePerson(s, slug, personFor(slug))
    for (const slug of ACCOUNTS) {
      await writeAccount(s, slug, AccountEntitySchema.parse({ id: slug, name: titleCase(slug), meetings: [MEETING] }))
    }
    for (const slug of DEALS) {
      await writeDeal(s, slug, DealEntitySchema.parse({ id: slug, name: titleCase(slug), meetings: [MEETING] }))
    }
    await seedReceipts([MEETING.file])
    opened.length = 0
  })
  // MQA-007: settle the index-write lane BEFORE removing the profile. updateIndex writes
  // index.json through a tmp+rename, and a detached one can still be in flight here — under
  // parallel load the rename then lands on a directory this line already deleted, failing an
  // unrelated test in whichever file happened to be running.
  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  it('MQA-010 — a question that names no entity opens no entity file at all', async () => {
    await buildBrainContext(s, 'what is the weather in Paris today') // first ask builds the match index
    opened.length = 0

    const { block, matched } = await buildBrainContext(s, 'what is the weather in Paris today')
    expect(matched).toBe(false)
    expect(block).toBe('')
    expect(opened).toEqual([])
  })

  it('MQA-010 — a question naming one person opens only that person, not the corpus', async () => {
    await buildBrainContext(s, 'what is the weather in Paris today')
    opened.length = 0

    const { block, matched } = await buildBrainContext(s, 'what did Maria Silva promise on pricing?')
    expect(matched).toBe(true)
    expect(block).toContain('Maria Silva')
    expect(opened).toEqual(['person/maria-silva'])
  })

  it('names the latest meeting, reason and remarks by date, whatever order the meetings were read in', async () => {
    const meeting = (file: string, date: string, title: string) => ({ file, date, title, sourceRootId: ROOT })
    // Read order: the newer meeting first, then an old recording imported later.
    const meetings = [
      meeting('2026-07-20_090000-new.md', '2026-07-20', 'Fresh call'),
      meeting('2026-06-10_090000-old.md', '2026-06-10', 'Old call')
    ]
    const [fresh, old] = [meetings[0].file, meetings[1].file]
    await writePerson(s, 'dana-ortiz', PersonEntitySchema.parse({ id: 'dana-ortiz', name: 'Dana Ortiz', meetings }))
    await writeAccount(
      s,
      'fabrikam',
      AccountEntitySchema.parse({
        id: 'fabrikam',
        name: 'Fabrikam',
        meetings,
        loss_reasons: [
          { statement: 'fresh risk', meeting: fresh },
          { statement: 'old risk', meeting: old }
        ],
        win_reasons: [
          { statement: 'fresh strength', meeting: fresh },
          { statement: 'old strength', meeting: old }
        ]
      })
    )
    const said = (statement: string, file: string) => ({ kind: 'neutral' as const, statement, meeting: file })
    await writeDeal(
      s,
      'harbor-upgrade',
      DealEntitySchema.parse({
        id: 'harbor-upgrade',
        name: 'Harbor Upgrade',
        meetings,
        signals: [
          said('fresh one', fresh),
          said('fresh two', fresh),
          said('fresh three', fresh),
          said('old remark', old)
        ]
      })
    )
    await seedReceipts([fresh, old])

    const { block } = await buildBrainContext(s, 'When did we last meet Dana Ortiz about Fabrikam Harbor Upgrade?')
    expect(block.match(/most recent "[^"]+"/g)).toEqual(Array(3).fill('most recent "Fresh call"'))
    expect(block).toContain('Risk: fresh risk')
    expect(block).toContain('Strength: fresh strength')
    expect(block).toContain('Said: fresh three')
    expect(block).not.toContain('old remark')
  })

  it('returns bounded local source references alongside the existing cited context', async () => {
    await buildBrainContext(s, 'what is the weather in Paris today')
    const result = await buildBrainContextWithSources(s, 'what did Maria Silva promise?')
    expect(result.block).toContain('Renewal call')
    expect(result.sourceReferences).toContainEqual(refFor('meeting', MEETING.file, MEETING.date))
    expect(result.sourceReferencesComplete).toBe(true)
    expect(result.sourceReferences.length).toBeLessThanOrEqual(64)
  })

  it('gives the live coach the meeting title and date of a fact, whatever the title holds', async () => {
    const long = 'Planning '.repeat(20).trim()
    const titles: [slug: string, title: string, source: string][] = [
      ['cite-alpha', 'Kickoff, phase 2', 'Kickoff, phase 2'],
      ['cite-bravo', '[Acme] weekly', '(Acme) weekly'],
      ['cite-carol', 'Release 2.22', 'Release 2.22'],
      ['cite-delta', 'Q1/Q2 review', 'Q1/Q2 review'],
      ['cite-echo', 'Sync with Dr. Lee', 'Sync with Dr. Lee'],
      ['cite-foxtrot', 'The """ call\nnotes', "The ''' call notes"],
      ['cite-golf', long, long.slice(0, 100).trim()]
    ]
    for (const [slug, title, source] of titles) {
      const file = `${slug}.md`
      const person = PersonEntitySchema.parse({
        id: slug,
        name: titleCase(slug),
        meetings: [{ file, date: '2026-05-20', title, sourceRootId: ROOT }],
        commitments: [{ text: 'send the plan', by: titleCase(slug), meeting: file, date: '2026-05-20' }]
      })
      await writePerson(s, slug, person)
      await seedReceipts([file])
      const lookup = brainLookupFrom(await buildBrainContextWithSources(s, `What does ${titleCase(slug)} owe?`))
      const owed = lookup.ok ? lookup.hits.find((hit) => hit.text.includes('owes:')) : undefined
      expect([owed?.source, owed?.date], title).toEqual([source, '2026-05-20'])
    }
  })

  it('gates person, account, and deal fields by provenance and records verified field sources', async () => {
    const person = PersonEntitySchema.parse({
      id: 'provenance-person',
      name: 'Provenance Person',
      role: 'Legacy Role',
      account: 'Legacy Organization',
      meetings: [MEETING, { file: 'person-role.md', date: '2026-05-20', title: 'Role review', sourceRootId: ROOT }],
      role_provenance: {
        value: 'Verified Role',
        source_file: 'person-role.md',
        date: '2026-05-20',
        confidence: 'EXTRACTED',
        state: 'verified'
      },
      org_provenance: {
        value: 'Pinned Organization',
        source_file: '',
        date: '',
        confidence: 'INFERRED',
        state: 'pinned'
      }
    })
    await writePerson(s, person.id, person)

    const account = AccountEntitySchema.parse({
      id: 'provenance-account',
      name: 'Provenance Account',
      sector: 'retail',
      strategic: true,
      meetings: [
        MEETING,
        { file: 'account-sector.md', date: '2026-05-21', title: 'Sector review', sourceRootId: ROOT }
      ],
      sector_provenance: {
        value: 'banking',
        source_file: 'account-sector.md',
        date: '2026-05-21',
        confidence: 'EXTRACTED',
        state: 'verified'
      }
    })
    await writeAccount(s, account.id, account)

    const deal = DealEntitySchema.parse({
      id: 'provenance-deal',
      name: 'Provenance Deal',
      account: 'Unproven Deal Account',
      stage: 'legacy stage',
      win_likelihood_band: 'good',
      meetings: [MEETING, { file: 'deal-outlook.md', date: '2026-05-22', title: 'Outlook review', sourceRootId: ROOT }],
      stage_provenance: {
        value: 'contract',
        source_file: '',
        date: '',
        confidence: 'INFERRED',
        state: 'edited'
      },
      win_likelihood_band_provenance: {
        value: 'concerning',
        source_file: 'deal-outlook.md',
        date: '2026-05-22',
        confidence: 'EXTRACTED',
        state: 'verified'
      }
    })
    await writeDeal(s, deal.id, deal)

    await seedReceipts(['person-role.md', 'account-sector.md', 'deal-outlook.md'])

    const result = await buildBrainContextWithSources(
      s,
      'Summarize Provenance Person Provenance Account Provenance Deal.'
    )
    expect(result.block).toContain('Verified Role [Role review, 2026-05-20]')
    expect(result.block).toContain('Pinned Organization (edited by you)')
    expect(result.block).not.toContain('Legacy Role')
    expect(result.block).not.toContain('Legacy Organization')
    expect(result.block).toContain('banking [Sector review, 2026-05-21]')
    expect(result.block).not.toContain('retail')
    expect(result.block).not.toContain('strategic')
    expect(result.block).toContain('contract (edited by you)')
    expect(result.block).toContain('concerning likelihood [Outlook review, 2026-05-22]')
    // The answer is told to repeat these cites, so they name the meeting, never its file.
    expect(result.block).not.toMatch(/\[[^\]]*\.md/)
    expect(result.block).not.toContain('Unproven Deal Account')
    expect(result.block).not.toContain('legacy stage')
    expect(result.block).not.toContain('good likelihood')
    expect(result.sourceReferences).toContainEqual(refFor('provenance', 'person-role.md', '2026-05-20'))
    expect(result.sourceReferences).toContainEqual(refFor('provenance', 'account-sector.md', '2026-05-21'))
    expect(result.sourceReferences).toContainEqual(refFor('provenance', 'deal-outlook.md', '2026-05-22'))
    expect(result.sourceReferences.filter((r) => r.source === 'person-role.md')).toHaveLength(1)
    expect(result.sourceReferences.filter((r) => r.source === 'account-sector.md')).toHaveLength(1)
    expect(result.sourceReferences.filter((r) => r.source === 'deal-outlook.md')).toHaveLength(1)
    expect(result.sourceReferencesComplete).toBe(true)
  })

  it('preserves rendered role provenance when a later account contributes the same source', async () => {
    const source = 'shared-role-sector.md'
    const fieldDate = '2026-05-20'
    const genericDate = '2026-06-01'
    const sharedMeeting = { file: source, date: genericDate, title: 'Shared review', sourceRootId: ROOT }
    const person = PersonEntitySchema.parse({
      id: 'collision-person-first',
      name: 'Collision Person First',
      meetings: [sharedMeeting],
      role_provenance: {
        value: 'Verified role',
        source_file: source,
        date: fieldDate,
        confidence: 'EXTRACTED',
        state: 'verified'
      }
    })
    const account = AccountEntitySchema.parse({
      id: 'collision-account-later',
      name: 'Collision Account Later',
      meetings: [sharedMeeting]
    })
    await writePerson(s, person.id, person)
    await writeAccount(s, account.id, account)
    await seedReceipts([source])

    const result = await buildBrainContextWithSources(
      s,
      'Summarize Collision Person First and Collision Account Later.'
    )
    expect(result.block).toContain('Verified role [Shared review, ' + fieldDate + ']')
    expect(
      result.sourceReferences.filter((reference) => reference.source === source && reference.sourceRootId === ROOT)
    ).toEqual([refFor('provenance', source, fieldDate)])
    expect(result.sourceReferencesComplete).toBe(true)
  })

  it('promotes an earlier person meeting contributor when an account renders verified sector provenance', async () => {
    const source = 'shared-person-account.md'
    const fieldDate = '2026-05-21'
    const genericDate = '2026-06-02'
    const sharedMeeting = { file: source, date: genericDate, title: 'Shared review', sourceRootId: ROOT }
    const person = PersonEntitySchema.parse({
      id: 'collision-person-generic',
      name: 'Collision Person Generic',
      meetings: [sharedMeeting]
    })
    const account = AccountEntitySchema.parse({
      id: 'collision-account-verified',
      name: 'Collision Account Verified',
      sector_provenance: {
        value: 'banking',
        source_file: source,
        date: fieldDate,
        confidence: 'EXTRACTED',
        state: 'verified'
      },
      meetings: [MEETING]
    })
    await writePerson(s, person.id, person)
    await writeAccount(s, account.id, account)
    await seedReceipts([source, MEETING.file])

    const result = await buildBrainContextWithSources(
      s,
      'Summarize Collision Person Generic and Collision Account Verified.'
    )
    expect(result.block).toContain('banking [Shared review, ' + fieldDate + ']')
    expect(
      result.sourceReferences.filter((reference) => reference.source === source && reference.sourceRootId === ROOT)
    ).toEqual([refFor('provenance', source, fieldDate)])
    expect(result.sourceReferencesComplete).toBe(true)
  })

  it('promotes an existing source reference at the 64-source limit without taking another slot', async () => {
    const fieldDate = '2026-05-22'
    const meetings = Array.from({ length: 64 }, (_, index) => ({
      file: 'budget-source-' + index + '.md',
      date: '2026-06-03',
      title: 'Budget review ' + index,
      sourceRootId: ROOT
    }))
    const source = meetings[0].file
    const person = PersonEntitySchema.parse({
      id: 'budget-person-64',
      name: 'Budget Person Sixty Four',
      meetings,
      role_provenance: {
        value: 'Verified budget role',
        source_file: source,
        date: fieldDate,
        confidence: 'EXTRACTED',
        state: 'verified'
      }
    })
    await writePerson(s, person.id, person)
    await seedReceipts(meetings.map((meeting) => meeting.file))

    const result = await buildBrainContextWithSources(s, 'Summarize Budget Person 64.')
    expect(result.block).toContain('Verified budget role [Budget review 0, ' + fieldDate + ']')
    expect(result.sourceReferences).toHaveLength(64)
    expect(
      result.sourceReferences.filter((reference) => reference.source === source && reference.sourceRootId === ROOT)
    ).toEqual([refFor('provenance', source, fieldDate)])
    expect(result.sourceReferencesComplete).toBe(true)
  })

  it('keeps the genuine 65th contributor incomplete while promoting a source inside the 64-slot budget', async () => {
    const fieldDate = '2026-05-23'
    const meetings = Array.from({ length: 65 }, (_, index) => ({
      file: 'budget-overflow-source-' + index + '.md',
      date: '2026-06-04',
      title: 'Budget overflow review ' + index,
      sourceRootId: ROOT
    }))
    const source = meetings[0].file
    const person = PersonEntitySchema.parse({
      id: 'budget-person-65',
      name: 'Budget Person Sixty Five',
      meetings,
      role_provenance: {
        value: 'Verified overflow role',
        source_file: source,
        date: fieldDate,
        confidence: 'EXTRACTED',
        state: 'verified'
      }
    })
    await writePerson(s, person.id, person)
    await seedReceipts(meetings.map((meeting) => meeting.file))

    const result = await buildBrainContextWithSources(s, 'Summarize Budget Person 65.')
    expect(result.block).toContain('Verified overflow role [Budget overflow review 0, ' + fieldDate + ']')
    expect(result.sourceReferences).toHaveLength(64)
    expect(result.sourceReferences.length).toBeLessThanOrEqual(64)
    expect(
      result.sourceReferences.filter((reference) => reference.source === source && reference.sourceRootId === ROOT)
    ).toEqual([refFor('provenance', source, fieldDate)])
    expect(result.sourceReferencesComplete).toBe(false)
  })

  it('omits plain role, organization, sector, stage, and band values without renderable provenance', async () => {
    const person = PersonEntitySchema.parse({
      id: 'unproven-person',
      name: 'Unproven Person',
      role: 'Unverified Role',
      account: 'Unverified Org',
      meetings: [MEETING],
      role_provenance: { value: 'Unverified Role', source_file: 'm1.md', date: MEETING.date, state: 'extracted' },
      org_provenance: { value: 'Unverified Org', source_file: 'm1.md', date: MEETING.date, state: 'extracted' }
    })
    await writePerson(s, person.id, person)
    const account = AccountEntitySchema.parse({
      id: 'unproven-account',
      name: 'Unproven Account',
      sector: 'retail',
      strategic: true,
      meetings: [MEETING],
      sector_provenance: { value: 'retail', source_file: 'm1.md', date: MEETING.date, state: 'extracted' }
    })
    await writeAccount(s, account.id, account)
    const deal = DealEntitySchema.parse({
      id: 'unproven-deal',
      name: 'Unproven Deal',
      stage: 'unverified stage',
      win_likelihood_band: 'good',
      meetings: [MEETING],
      stage_provenance: { value: 'unverified stage', source_file: 'm1.md', date: MEETING.date, state: 'extracted' },
      win_likelihood_band_provenance: { value: 'good', source_file: 'm1.md', date: MEETING.date, state: 'extracted' }
    })
    await writeDeal(s, deal.id, deal)

    const result = await buildBrainContextWithSources(s, 'Summarize Unproven Person Unproven Account Unproven Deal.')
    expect(result.block).not.toContain('Unverified Role')
    expect(result.block).not.toContain('Unverified Org')
    expect(result.block).not.toContain('(retail)')
    expect(result.block).not.toContain('strategic')
    expect(result.block).not.toContain('unverified stage')
    expect(result.block).not.toContain('good likelihood')
  })

  it('does not report provenance sources for amount or close-date fields that are omitted for missing files', async () => {
    const deal = DealEntitySchema.parse({
      id: 'missing-source-deal',
      name: 'Missing Source Deal',
      meetings: [],
      amount: {
        value: { value: 125000, currency: 'USD' },
        source_file: '',
        date: '2026-05-23',
        confidence: 'EXTRACTED',
        state: 'verified'
      },
      close_date: {
        value: '2026-06-30',
        source_file: '',
        date: '2026-05-24',
        confidence: 'EXTRACTED',
        state: 'verified'
      }
    })
    await writeDeal(s, deal.id, deal)

    const result = await buildBrainContextWithSources(s, 'Summarize Missing Source Deal.')
    expect(result.block).not.toContain('Amount:')
    expect(result.block).not.toContain('Close date:')
    expect(result.sourceReferences).toEqual([])
    expect(result.sourceReferencesComplete).toBe(true)
  })

  it('includes velocity only when a renderable provenance record grounds the displayed evidence', async () => {
    const value = { signal: 'soft-organizational-gate' as const, evidence: 'sponsor wants a decision next month' }
    const grounded = DealEntitySchema.parse({
      id: 'velocity-deal',
      name: 'Velocity Deal',
      meetings: [MEETING],
      velocity: value,
      velocity_provenance: {
        value,
        source_file: MEETING.file,
        date: MEETING.date,
        confidence: 'EXTRACTED',
        state: 'verified'
      }
    })
    await writeDeal(s, grounded.id, grounded)

    const result = await buildBrainContextWithSources(s, 'What is happening with the Velocity Deal?')
    expect(result.block).toContain(`Velocity ${value.signal}: ${value.evidence} [${MEETING.title}, ${MEETING.date}].`)
    expect(result.sourceReferences).toContainEqual(refFor('provenance', MEETING.file, MEETING.date))
    expect(result.sourceReferences.filter((r) => r.source === MEETING.file)).toHaveLength(1)
    expect(result.sourceReferencesComplete).toBe(true)

    const ungrounded = DealEntitySchema.parse({
      id: 'ungrounded-deal',
      name: 'Ungrounded Deal',
      velocity: value
    })
    expect(formatDeal(ungrounded)).not.toContain('Velocity ')
  })

  it('MQA-010 — an alias-only match still hits the canonical record without reopening the corpus', async () => {
    // The pre-filter must not shrink what CAN match: aliases[] live inside the entity file, so a
    // slug-only filter would silently drop this hit (Task MI-5's corrected-away surface form).
    await writePerson(s, 'acme-co', personFor('acme-co', ['Acme Corp']))
    await buildBrainContext(s, 'what is the weather in Paris today')
    opened.length = 0

    const { block, matched } = await buildBrainContext(s, 'what did Acme Corp say on the renewal call?')
    expect(matched).toBe(true)
    expect(block).toContain('Acme Co') // the CURRENT canonical name, not the alias itself
    expect(opened).toEqual(['person/acme-co'])
  })

  it('MQA-010 — an alias added to an existing entity after the index was built still matches', async () => {
    expect((await buildBrainContext(s, 'what did Globex Holdings say?')).matched).toBe(false)

    await writePerson(s, 'nadia-haddad', personFor('nadia-haddad', ['Globex Holdings']))

    const { block, matched } = await buildBrainContext(s, 'what did Globex Holdings say?')
    expect(matched).toBe(true)
    expect(block).toContain('Nadia Haddad')
  })

  it('MQA-010 — a question naming an account and a deal opens only those two files', async () => {
    await buildBrainContext(s, 'what is the weather in Paris today')
    opened.length = 0

    const { block, matched } = await buildBrainContext(s, 'where is the Initech Nordics Rollout heading?')
    expect(matched).toBe(true)
    expect(block).toContain('Initech')
    expect(block).toContain('Nordics Rollout')
    expect(opened).toEqual(['account/initech', 'deal/nordics-rollout'])
  })
})

describe('buildBrainContext: what was agreed reaches the model (walk F7)', () => {
  let folder: string
  let s: Settings
  const FILE = 'northwind-call.md'
  const SAVED = [
    '---',
    'title: Northwind pilot',
    'date: 2026-06-01',
    '---',
    '# Northwind pilot',
    '',
    '## Notes & follow-ups',
    '',
    '## Decisions',
    '- Budget of 120,000 euros',
    '- Hosting stays in the EU',
    '',
    '## Action items',
    '- Send the proposal | Owner: Sam | Due: Friday',
    '',
    '## Open questions',
    '- Which region holds the backups',
    ''
  ].join('\n')

  /** Meetings that were read and stored: their files, what was read in them and their rows in the ingest log. */
  async function ingest(
    texts: Record<string, string>,
    root = folder,
    category = 'sales',
    title = 'Synthetic'
  ): Promise<void> {
    const sourceRootId = (await canonicalSourceRootId(root))!
    const index = readIndex(s)
    const ingested = { ...index.ingested }
    for (const [file, text] of Object.entries(texts)) {
      writeFileSync(join(root, file), text)
      const key = root === folder ? file : `team/${basename(root)}/${file}`
      const stored = MeetingExtractionSchema.parse({ title24: title, call_type: { category } })
      await writeMeetingExtraction(s, extractionSlug(key), { ...stored, source_file: key })
      const sourceDigest = createHash('sha256').update(text).digest('hex')
      ingested[key] = { at: 1, ok: true, sourceRootId, sourceDigest, sourceVersion: `${Date.now()}:1` }
    }
    await writeIndex(s, { ...index, ingested })
  }

  beforeEach(async () => {
    resetMatchKeyCacheForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-brain-notes-'))
    // These notes are on this device. The real probe is the platform's (a helper this checkout has not built on
    // macOS), and an unanswered probe reads as cloud-only, which is never opened.
    useStorageForTests()
    configureMeetingSpeechReadLimitBytes(1024 * 1024)
    s = settingsFor(folder)
    const rootId = (await canonicalSourceRootId(folder))!
    const meeting = { file: FILE, date: '2026-06-01', title: 'Northwind pilot', sourceRootId: rootId }
    await writeAccount(
      s,
      'northwind',
      AccountEntitySchema.parse({ id: 'northwind', name: 'Northwind', meetings: [meeting] })
    )
    await settleBrainWritesForTests()
    await ingest({ [FILE]: SAVED })
  })
  afterEach(async () => {
    await settleBrainWritesForTests()
    configureMeetingSpeechReadLimitBytes(undefined)
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('sends the decisions and action items of the named account, and forbids claiming an absence', async () => {
    const { block } = await buildBrainContextWithSources(s, 'What did we agree with Northwind in past meetings?', 8000)
    expect(block).toContain('Budget of 120,000 euros')
    expect(block).toContain('Hosting stays in the EU')
    expect(block).toContain('Send the proposal (Sam, due Friday)')
    expect(block).toContain('never say that nothing was agreed')
  })

  const typed = (prompt: string) => ({ inputOrigin: 'user-typed', prompt })
  const owner = {
    authSessionGeneration: 1,
    contextRevision: 1,
    brainRevision: 1,
    profileKey: 'b'.repeat(64)
  }

  it('answers a typed question about the last meeting with its notes, proven by the meeting alone', async () => {
    const asked = typed('What was decided in my last meeting?')
    const hit = await buildBrainContextWithSources(s, asked.prompt, 8000, asked)
    expect(hit.block).toContain('Notes of "Northwind pilot" (2026-06-01)')
    expect(hit.block).toContain('Budget of 120,000 euros')
    expect(hit.block).toContain('The latest meeting may be missing')
    expect(hit.recordFingerprints).toEqual([])
    expect(hit.sourceReferences.map((ref) => ref.source)).toEqual([FILE])
    // The proof made right before sending must hold for a block that rests on no entity record.
    expect(await brainContextFilesCurrent(() => s, createBrainContextEnvelope(owner, hit))).toBe(true)
    writeFileSync(join(folder, FILE), `${SAVED}changed\n`)
    expect(await brainContextFilesCurrent(() => s, createBrainContextEnvelope(owner, hit))).toBe(false)
  })

  it('reads at most the three newest meetings and never a confidential one', async () => {
    const days = [1, 2, 3, 4, 5].map((day) => {
      const flag = day === 5 ? 'confidential: true\n' : ''
      const head = `---\ntitle: Sync ${day}\ndate: 2026-07-0${day}\n${flag}---\n`
      return [`2026-07-0${day}_100000-sync.md`, `${head}## Decisions\n- Decision number ${day}\n`]
    })
    await ingest(Object.fromEntries(days))
    const asked = typed('Sum up my recent calls')
    const { block } = await buildBrainContextWithSources(s, asked.prompt, 8000, asked)
    expect(block.match(/Decision number \d/g)).toEqual(['Decision number 4', 'Decision number 3', 'Decision number 2'])
  })

  it('never takes a team folder meeting for the last meeting', async () => {
    const team = mkdtempSync(join(tmpdir(), 'asktoto-team-notes-'))
    const text = '---\ntitle: Colleague sync\n---\n## Decisions\n- Colleague decision\n'
    await ingest({ '2026-07-09_100000-colleague.md': text }, team)
    const asked = typed('What was decided in my last meeting?')
    const shared = { ...s, teamTranscriptFolders: [team] }
    const { block } = await buildBrainContextWithSources(shared, asked.prompt, 8000, asked)
    expect(block).toContain('Budget of 120,000 euros')
    expect(block).not.toContain('Colleague decision')
    rmSync(team, { recursive: true, force: true })
  })

  it('does not take a note without a time stamp, rewritten today, for one of the last meetings', async () => {
    const names = ['old-note.md', ...[1, 2, 3].map((day) => `2026-07-0${day}_100000-sync.md`)]
    await ingest(Object.fromEntries(names.map((file) => [file, `## Decisions\n- Decision in ${file}\n`])))
    const asked = typed('Sum up my recent calls')
    const { block } = await buildBrainContextWithSources(s, asked.prompt, 8000, asked)
    expect(block).toContain('Decision in 2026-07-01_100000-sync.md')
    expect(block).not.toContain('Decision in old-note.md')
  })

  it('during a call, a name said aloud does not stand in for one the question names', async () => {
    const text = '---\ntitle: Internal sync\n---\n## Decisions\n- Freeze the scope\n'
    await ingest({ '2026-07-02_100000-internal.md': text })
    const lookup = 'What was decided in my last meeting?\nThem: Northwind wants a date.'
    const asked = { ...typed(lookup), routeOn: 'What was decided in my last meeting?' }
    const hit = await buildBrainContextWithSources(s, lookup, 8000, asked)
    expect(hit.block).toContain('Freeze the scope')
    expect(hit.block.match(/Budget of 120,000 euros/g)).toHaveLength(1)
    expect(await brainContextFilesCurrent(() => s, createBrainContextEnvelope(owner, hit))).toBe(true)
  })

  it('never takes an interview for the last meeting, nor one of which nobody can say what it was', async () => {
    const text = '---\ntitle: First talk\n---\n## Decisions\n- Invite to a second round\n'
    await ingest({ '2026-07-09_100000-first-talk.md': text }, folder, 'recruiting')
    const asked = typed('What was decided in my last meeting?')
    const { block } = await buildBrainContextWithSources(s, asked.prompt, 8000, asked)
    expect(block).toContain('Budget of 120,000 euros')
    expect(block).not.toContain('second round')
    removeMeetingExtraction(s, extractionSlug(FILE))
    expect((await buildBrainContextWithSources(s, asked.prompt, 8000, asked)).block).toBe('')
  })

  it('reads no meeting for words the owner did not type', async () => {
    const prompt = 'What was decided in my last meeting?'
    expect((await buildBrainContextWithSources(s, prompt, 8000, { prompt })).block).toBe('')
  })

  it.each([
    'What was decided in my last meeting?',
    'Sum up the latest call',
    'What came out of the previous client meeting?',
    'What was decided in our last weekly team meeting?',
    'What did we decide at the last steering committee meeting?',
    'What did we decide in the meeting last week?',
    'Qu’est-ce qu’on a dit à la réunion de la semaine dernière ?',
    "Actions from yesterday's meeting",
    'What did we say on the call yesterday?',
    'Que s’est-il dit à la dernière réunion ?',
    'Résume les derniers appels',
    'Qu’a-t-on décidé à la réunion précédente ?',
    'La réunion d’hier, c’était à propos de quoi ?'
  ])('is a question about a recent meeting: %s', (prompt) => {
    expect(asksAboutRecentMeeting(typed(prompt))).toBe(true)
  })

  it.each([
    'Who sends the proposal and when?',
    'How do I run a good meeting?',
    'What is the last thing to call out?',
    'Explain the latest version of the standard',
    'Rédige une réponse au dernier appel d’offres',
    'Draft a reply to the latest call for tenders',
    'Write questions for a recent hire meeting'
  ])('is not a question about a recent meeting: %s', (prompt) => {
    expect(asksAboutRecentMeeting(typed(prompt))).toBe(false)
  })

  describe('a question that names a saved meeting', () => {
    const DAYS = ['2026-07-01', '2026-07-08', '2026-07-14']
    const fileOf = (day: string): string => `${day}_100000-${day}.md`
    const note = (day: string, flag = ''): string => `---\ndate: ${day}\n${flag}---\n## Decisions\n- Agreed on ${day}\n`
    const ask = async (prompt: string) => {
      const hit = await buildBrainContextWithSources(s, prompt, 8000, typed(prompt))
      return { hit, sent: hit.block.match(/Agreed on \d{4}-\d{2}-\d{2}/g)?.map((x) => x.slice(-10)) ?? [] }
    }
    const weekly = (title: string, days = DAYS, flag = ''): Promise<void> =>
      ingest(Object.fromEntries(days.map((day) => [fileOf(day), note(day, flag)])), folder, 'sales', title)

    beforeEach(() => {
      // A Wednesday.
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 6, 15, 12) })
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('by its title, newest first, and by week, weekday or date within that title', async () => {
      await weekly('Weekly pipeline')
      const all = [...DAYS].reverse()
      expect((await ask('What was decided in the Weekly pipeline?')).sent).toEqual(all)
      expect((await ask("What was decided in last week's Weekly pipeline?")).sent).toEqual(['2026-07-08'])
      expect((await ask('What did we decide in the Weekly pipeline on July 1?')).sent).toEqual(['2026-07-01'])
      expect((await ask('What did we decide in the meeting on Tuesday?')).sent).toEqual(['2026-07-14'])
      expect((await ask('Qu’a-t-on décidé à la réunion du 8 juillet ?')).sent).toEqual(['2026-07-08'])
      const { hit } = await ask('What was said in the call on 2026-07-01?')
      expect(hit.block).toContain('never say that there was no such meeting')
      expect(await brainContextFilesCurrent(() => s, createBrainContextEnvelope(owner, hit))).toBe(true)
    })

    it('by the title its file carries, when the extraction named it in other words', async () => {
      const file = fileOf('2026-07-08')
      const text = note('2026-07-08').replace('---\n', '---\ntitle: "Harbor review"\n')
      await ingest({ [file]: text }, folder, 'sales', 'Forecast of the pipeline')
      expect((await ask('What was decided in the Harbor review?')).sent).toEqual(['2026-07-08'])
      expect((await ask('What was decided about the forecast of the pipeline?')).sent).toEqual(['2026-07-08'])
    })

    it('not by a day alone when the words ask for something still to come', async () => {
      await weekly('Weekly pipeline')
      for (const prompt of [
        'Draft an email to propose a call on Tuesday',
        'Remind me to call the dentist on Tuesday',
        'Write an invite for a meeting on Tuesday',
        'Can we move the meeting to July 8?'
      ])
        expect((await ask(prompt)).hit.block).toBe('')
    })

    it('keeps the last meeting when the day may be what was talked about', async () => {
      await weekly('Weekly pipeline')
      const { sent } = await ask('In our last meeting, what did we plan for July 1?')
      expect(sent).toEqual(['2026-07-14', '2026-07-01', '2026-07-08'])
      expect((await ask("What was decided in last week's meeting?")).sent).toEqual(['2026-07-08'])
    })

    it('by a date together with a company name, past the three newest of that company', async () => {
      const days = ['2026-06-10', '2026-06-17', '2026-06-24', ...DAYS]
      await weekly('Synthetic', days)
      const { ingested } = readIndex(s)
      const meetings = days.map((day) => {
        const { sourceRootId } = ingested[fileOf(day)]!
        return { file: fileOf(day), date: day, title: 'Synthetic', sourceRootId }
      })
      await writeAccount(s, 'fabrikam', AccountEntitySchema.parse({ id: 'fabrikam', name: 'Fabrikam', meetings }))
      const { sent } = await ask('What did we decide with Fabrikam on June 17?')
      expect(sent).toEqual(['2026-06-17', '2026-07-14', '2026-07-08'])
    })

    it('not by a title made of general words alone', async () => {
      await weekly('Weekly sync')
      expect((await ask('What did we say about the weekly sync?')).sent).toEqual([])
    })

    it('a confidential one sends the fixed sentence alone, which still goes out', async () => {
      await weekly('Harbor plan', ['2026-07-08'], 'confidential: true\n')
      for (const prompt of ['What was decided in the Harbor plan?', 'What was decided in the meeting on July 8?']) {
        const { hit, sent } = await ask(prompt)
        expect(sent).toEqual([])
        expect(hit.block).toContain('never say that there was no such meeting')
        expect(hit.block).not.toContain('Harbor')
        expect(hit.sourceReferences).toEqual([])
        const envelope = createBrainContextEnvelope(owner, hit)
        expect(envelope.status).toBe('ready')
        expect(await brainContextFilesCurrent(() => s, envelope)).toBe(true)
      }
    })

    it('opens no stored meeting for a question that is about none', async () => {
      await weekly('Weekly pipeline')
      opened.length = 0
      expect((await ask('How do I write a short email?')).hit.block).toBe('')
      expect(opened).toEqual([])
    })
  })

  it('sends what a named account asked for: its deal remarks and the open questions', async () => {
    const meetings = readIndex(s).ingested
    const meeting = {
      file: FILE,
      date: '2026-06-01',
      title: 'Northwind pilot',
      sourceRootId: meetings[FILE]!.sourceRootId
    }
    await writeAccount(
      s,
      'northwind',
      AccountEntitySchema.parse({ id: 'northwind', name: 'Northwind', deals: ['Pilot'], meetings: [meeting] })
    )
    await writeDeal(
      s,
      'pilot',
      DealEntitySchema.parse({
        id: 'pilot',
        name: 'Pilot',
        meetings: [meeting],
        signals: [{ kind: 'neutral', statement: 'Northwind asked for a second reference', meeting: FILE }]
      })
    )
    await settleBrainWritesForTests()
    resetMatchKeyCacheForTests()
    const hit = await buildBrainContextWithSources(s, 'What did Northwind ask for?', 8000)
    expect(hit.block).toContain('Said: Northwind asked for a second reference')
    expect(hit.block).toContain('Open questions: Which region holds the backups.')
    expect(hit.sourceReferencesComplete).toBe(true)
  })

  it('names the day the person lived, not the UTC day of the saved timestamp', async () => {
    const before = process.env.TZ
    process.env.TZ = 'America/Toronto'
    try {
      const evening = '2026-06-02T01:30:00.000Z' // June 1, 21:30 in Toronto
      const rootId = (await canonicalSourceRootId(folder))!
      await writeAccount(
        s,
        'northwind',
        AccountEntitySchema.parse({
          id: 'northwind',
          name: 'Northwind',
          meetings: [{ file: FILE, date: evening, title: 'Northwind pilot', sourceRootId: rootId }]
        })
      )
      await settleBrainWritesForTests()
      const { block } = await buildBrainContextWithSources(s, 'What did we agree with Northwind?', 8000)
      expect(block).toContain('"Northwind pilot" (2026-06-01)')
      expect(block).not.toContain('2026-06-02')
    } finally {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
  })

  it('keeps a live suggestion small: no saved notes are read for it', async () => {
    const result = await buildBrainContextWithSources(s, 'Northwind', 4000)
    expect(result.block).not.toContain('Budget of 120,000 euros')
  })
})
