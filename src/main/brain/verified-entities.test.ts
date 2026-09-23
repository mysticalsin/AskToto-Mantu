import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema } from '@shared/brain'
import type { StreamHandlers, StreamOptions, StreamHandle } from '../llm/shared'
import { setApiKey, setSettings } from '../store'
import { enqueueIngest, ingestExtraction, verifyExtraction, whenIndexWritesSettle } from './ingest'
import { readAccount, readDeal, readGraph, readIndex, readPerson, slugify } from './store'

vi.mock('electron')
vi.mock('../llm', () => ({
  createStream: vi.fn((opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
    queueMicrotask(() => {
      opts.handlers.onDelta('{}')
      opts.handlers.onDone({})
    })
    return { abort: () => {} }
  })
}))

describe('MQA-364 — nonnumeric Brain claims must be grounded in the meeting', () => {
  it('quarantines provider-invented people, accounts, deals, stages, and decisions', () => {
    const transcript = 'Alice Chen: We discussed the rollout and will meet again next week.'
    const extracted = MeetingExtractionSchema.parse({
      account: { name: 'Contoso', sector: 'banking', confidence: 'EXTRACTED', sector_confidence: 'EXTRACTED' },
      people: [{ name: 'Bob Martin', role: 'CFO', org: 'Contoso', confidence: 'EXTRACTED' }],
      deal: { name: 'Secret Merger', stage: 'Signed', velocity: { signal: 'hard-calendar-gate', evidence: 'Board approval tomorrow' } },
      commitments: [{ text: 'The board approved the merger', by: 'them', quote: 'The board approved the merger', confidence: 'EXTRACTED' }],
      signals: [{ kind: 'positive', statement: 'Board approval', quote: 'The board approved the merger', confidence: 'EXTRACTED' }]
    })

    const verified = verifyExtraction(extracted, transcript)
    expect(verified.account).toBeNull()
    expect(verified.people).toEqual([])
    expect(verified.deal).toBeNull()
    expect(verified.commitments[0].confidence).toBe('AMBIGUOUS')
    expect(verified.signals[0].confidence).toBe('AMBIGUOUS')
  })

  it('keeps directly mentioned identities and stage, but never manufactures role, org, or a hard gate', () => {
    const transcript = 'Alice Chen: The Acme Renewal proposal is ready. I will send the pack Friday.'
    const extracted = MeetingExtractionSchema.parse({
      account: { name: 'Acme', sector: 'banking', confidence: 'EXTRACTED', sector_confidence: 'EXTRACTED' },
      people: [{ name: 'Alice Chen', role: 'CFO', org: 'Contoso', confidence: 'EXTRACTED' }],
      deal: { name: 'Acme Renewal', stage: 'proposal', velocity: { signal: 'hard-calendar-gate', evidence: 'Board approval tomorrow' } },
      commitments: [{ text: 'Send the pack Friday', by: 'Alice Chen', quote: 'I will send the pack Friday', confidence: 'EXTRACTED' }]
    })

    const verified = verifyExtraction(extracted, transcript)
    expect(verified.account?.name).toBe('Acme')
    expect(verified.account?.sector_confidence).not.toBe('EXTRACTED')
    expect(verified.people).toEqual([{ name: 'Alice Chen', role: null, org: null, confidence: 'EXTRACTED' }])
    expect(verified.deal?.name).toBe('Acme Renewal')
    expect(verified.deal?.stage).toBe('proposal')
    expect(verified.deal?.velocity.signal).toBe('no-hard-date-found')
    expect(verified.commitments[0].confidence).toBe('EXTRACTED')
  })

  it('does not call a quote-less decision or signal verified', () => {
    const verified = verifyExtraction(MeetingExtractionSchema.parse({
      commitments: [{ text: 'Approve the budget', by: 'them', quote: '', confidence: 'EXTRACTED' }],
      signals: [{ kind: 'positive', statement: 'Budget approved', quote: '', confidence: 'EXTRACTED' }]
    }), 'Them: We discussed the budget but made no decision.')
    expect(verified.commitments[0].confidence).not.toBe('EXTRACTED')
    expect(verified.signals[0].confidence).not.toBe('EXTRACTED')
  })

  it('requires whole identity tokens and never promotes a stage merely because a deal was named', () => {
    const verified = verifyExtraction(MeetingExtractionSchema.parse({
      account: { name: 'Globex' },
      deal: { name: 'Acme Renewal', stage: 'Signed' }
    }), 'Alice: Globexville was mentioned. The Acme Renewal discussion continues.')
    expect(verified.account).toBeNull()
    expect(verified.deal?.name).toBe('Acme Renewal')
    expect(verified.deal?.stage).toBe('')
  })

  it('keeps safe accent and acronym ASR variants without accepting partial words', () => {
    const verified = verifyExtraction(MeetingExtractionSchema.parse({
      account: { name: "L'Étoile Imaginaire" },
      people: [{ name: 'José Martin' }],
      deal: { name: 'IBM Renewal', stage: 'proposal' }
    }), 'Jose Martin: Letoile Imaginaire and I.B.M. Renewal proposal are on the agenda.')
    expect(verified.account?.name).toBe("L'Étoile Imaginaire")
    expect(verified.people.map((p) => p.name)).toEqual(['José Martin'])
    expect(verified.deal?.name).toBe('IBM Renewal')
    expect(verified.deal?.stage).toBe('proposal')
  })

  it('does not mint a person named May when the transcript only mentions the month', () => {
    const verified = verifyExtraction(MeetingExtractionSchema.parse({
      people: [{ name: 'May', confidence: 'EXTRACTED' }]
    }), 'Alice: The rollout is scheduled for May 2027.')
    expect(verified.people).toEqual([])
  })

  it('retains May when she is explicitly identified as a speaker', () => {
    const extracted = MeetingExtractionSchema.parse({ people: [{ name: 'May', confidence: 'EXTRACTED' }] })
    expect(verifyExtraction(extracted, 'May: I will send the rollout pack.').people).toHaveLength(1)
    expect(verifyExtraction(extracted, '**[00:00:01] Them (May):** I will send the rollout pack.').people).toHaveLength(1)
  })
})

describe('MQA-364 — an empty extraction cannot become an indexed meeting', () => {
  let folder: string
  let userData: string
  let settings: Settings

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'metis-brain-empty-meeting-'))
    userData = mkdtempSync(join(tmpdir(), 'metis-brain-empty-profile-'))
    settings = { meetingsFolder: folder } as Settings
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name))
  })

  afterEach(async () => {
    await whenIndexWritesSettle()
    rmSync(folder, { recursive: true, force: true })
    rmSync(userData, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('refuses a schema-valid {} before writing ok:true to the Intelligence index', async () => {
    const file = join(folder, 'meeting.md')
    const md = '---\ndate: 2026-09-23\n---\n\nAlice: We discussed the rollout.'
    await expect(ingestExtraction(settings, MeetingExtractionSchema.parse({}), md, file, 'Alice: We discussed the rollout.'))
      .rejects.toThrow(/no .*facts|empty extraction/i)
    expect(readIndex(settings).ingested['meeting.md']?.ok).not.toBe(true)
  })

  it('records a visible failed index result when the live provider responds with {}', async () => {
    setSettings({ meetingsFolder: folder, provider: 'anthropic' })
    setApiKey('anthropic', 'fake-test-key')
    const file = join(folder, 'provider-empty.md')
    const md = '---\ndate: 2026-09-23\n---\n\nAlice: We discussed the rollout.'
    writeFileSync(file, md, 'utf8')
    enqueueIngest(file)
    // enqueueIngest first writes an in-progress ok:false record without an error. Wait for the
    // completed failure instead of racing that initial state under parallel Brain suites.
    await vi.waitFor(() => expect(readIndex(settings).ingested['provider-empty.md']?.error).toMatch(/no meeting facts/i), { timeout: 10_000 })
    expect(readIndex(settings).ingested['provider-empty.md']?.ok).toBe(false)
  })

  it('also refuses a provider response containing only unsupported facts', async () => {
    const file = join(folder, 'invented.md')
    const transcript = 'Alice Chen: We discussed the rollout.'
    const extracted = MeetingExtractionSchema.parse({
      account: { name: 'Contoso' },
      people: [{ name: 'Bob Martin' }],
      deal: { name: 'Secret Merger', stage: 'Signed' },
      commitments: [{ text: 'Approve the merger', by: 'them', quote: 'The board approved the merger' }]
    })
    await expect(ingestExtraction(settings, extracted, `---\ndate: 2026-09-23\n---\n${transcript}`, file, transcript))
      .rejects.toThrow(/no .*facts/i)
    expect(readIndex(settings).ingested['invented.md']?.ok).not.toBe(true)
  })

  it('does not merge invented entities or an unsupported promise into the durable Brain', async () => {
    const file = join(folder, 'real.md')
    const transcript = 'Alice Chen: We discussed the rollout and will meet again next week.'
    const extracted = MeetingExtractionSchema.parse({
      title24: 'Rollout discussion',
      account: { name: 'Contoso' },
      people: [{ name: 'Bob Martin', role: 'CFO', org: 'Contoso' }],
      deal: { name: 'Secret Merger', stage: 'Signed' },
      commitments: [{ text: 'Approve the merger', by: 'them', quote: 'The board approved the merger', confidence: 'EXTRACTED' }]
    })
    await expect(ingestExtraction(settings, extracted, `---\ndate: 2026-09-23\n---\n${transcript}`, file, transcript))
      .rejects.toThrow(/no meeting facts/i)

    expect(readAccount(settings, slugify('Contoso'))).toBeNull()
    expect(readPerson(settings, slugify('Bob Martin'))).toBeNull()
    expect(readDeal(settings, slugify('Secret Merger'))).toBeNull()
    expect(readPerson(settings, 'you')?.commitments ?? []).toEqual([])
  })

  it('does not infer employment from co-mentioning a participant and an account', async () => {
    const file = join(folder, 'meeting.md')
    const transcript = 'Alice Chen: We discussed the Acme Renewal proposal.'
    const extracted = MeetingExtractionSchema.parse({
      title24: 'Acme renewal',
      account: { name: 'Acme' },
      people: [{ name: 'Alice Chen', role: null, org: null }],
      deal: { name: 'Acme Renewal', stage: 'proposal' }
    })
    await ingestExtraction(settings, extracted, `---\ndate: 2026-09-23\n---\n${transcript}`, file, transcript)

    expect(readPerson(settings, slugify('Alice Chen'))?.account).toBeNull()
    expect(readGraph(settings).edges.some((edge) => edge.from === 'person:alice-chen' && edge.rel === 'works-at')).toBe(false)
  })

  it('does not write an unsupported signal into an unbadged person stance trail', async () => {
    const file = join(folder, 'stance.md')
    const transcript = 'Alice Chen: We discussed the rollout.'
    const extracted = MeetingExtractionSchema.parse({
      people: [{ name: 'Alice Chen' }],
      signals: [{ kind: 'positive', statement: 'Board approved the merger', quote: 'Board approved the merger', confidence: 'EXTRACTED' }]
    })
    await ingestExtraction(settings, extracted, `---\ndate: 2026-09-23\n---\n${transcript}`, file, transcript)

    expect(readPerson(settings, slugify('Alice Chen'))?.stance_trail).toEqual([])
  })

  it('keeps a directly spoken signal in the person stance trail', async () => {
    const file = join(folder, 'spoken-stance.md')
    const transcript = 'Alice Chen: The Acme rollout is on track.'
    const extracted = MeetingExtractionSchema.parse({
      people: [{ name: 'Alice Chen' }],
      signals: [{ kind: 'positive', statement: 'The Acme rollout is on track', quote: 'The Acme rollout is on track', confidence: 'EXTRACTED' }]
    })
    await ingestExtraction(settings, extracted, `---\ndate: 2026-09-23\n---\n${transcript}`, file, transcript)

    expect(readPerson(settings, slugify('Alice Chen'))?.stance_trail).toEqual([
      { meeting: 'spoken-stance.md', kind: 'positive', statement: 'The Acme rollout is on track' }
    ])
  })

  it('does not mark a title-and-topics-only provider response as a successful index', async () => {
    const file = join(folder, 'title-only.md')
    const transcript = 'Alice Chen: We discussed the rollout.'
    const extracted = MeetingExtractionSchema.parse({ title24: 'Secret merger approved', topics: ['Signed deal'] })
    await expect(ingestExtraction(settings, extracted, `---\ndate: 2026-09-23\n---\n${transcript}`, file, transcript))
      .rejects.toThrow(/no meeting facts/i)
    expect(readIndex(settings).ingested['title-only.md']?.ok).not.toBe(true)
  })

  it('does not treat a speaker label as proof of that speaker\'s role or employer', async () => {
    const file = join(folder, 'other-person.md')
    const transcript = 'Alice Chen: Bob is CFO at Acme.'
    const extracted = MeetingExtractionSchema.parse({
      people: [{ name: 'Alice Chen', role: 'CFO', org: 'Acme' }],
      account: { name: 'Acme' }
    })
    await ingestExtraction(settings, extracted, `---\ndate: 2026-09-23\n---\n${transcript}`, file, transcript)

    const alice = readPerson(settings, slugify('Alice Chen'))
    expect(alice?.role).toBeNull()
    expect(alice?.account).toBeNull()
    expect(readGraph(settings).edges.some((edge) => edge.from === 'person:alice-chen' && edge.rel === 'works-at')).toBe(false)
  })
})
