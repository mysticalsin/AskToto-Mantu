import { describe, expect, it, vi } from 'vitest'
import { AccountEntitySchema, DealEntitySchema, PersonEntitySchema } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import type { RecallStatus } from '@shared/contracts/memory-partition'
import { createBrainBriefPort, type BrainBriefIo } from './brief-brain-port'

const SETTINGS = { meetingsFolder: 'synthetic' } as unknown as Settings
const KICKOFF = { file: 'kickoff.md', date: '2026-11-10', title: 'Acme kickoff' }
const SECRET = { file: 'secret.md', date: '2026-11-12', title: 'Acme board talk' }

const account = AccountEntitySchema.parse({
  id: 'acme',
  name: 'Acme Corp',
  aliases: ['Acme'],
  people: ['dana'],
  deals: ['renewal'],
  meetings: [KICKOFF, SECRET]
})
const dana = PersonEntitySchema.parse({
  id: 'dana',
  name: 'Dana Reyes',
  role: 'VP Operations',
  meetings: [KICKOFF, SECRET],
  commitments: [
    { text: 'Send the security questionnaire', by: 'them', date: '2026-11-10', meeting: 'kickoff.md', status: 'open' },
    { text: 'Share the board numbers', by: 'them', date: '2026-11-12', meeting: 'secret.md', status: 'open' },
    { text: 'Already done', by: 'them', date: '2026-11-10', meeting: 'kickoff.md', status: 'kept' }
  ],
  stance_trail: [
    { meeting: 'kickoff.md', kind: 'objection', statement: 'Worried about rollout speed' },
    { meeting: 'secret.md', kind: 'objection', statement: 'Board doubts the budget' }
  ]
})
const renewal = DealEntitySchema.parse({
  id: 'renewal',
  name: 'Acme renewal',
  meetings: [KICKOFF, SECRET],
  commitments: [
    { text: 'Send the renewal draft', by: 'you', date: '2026-11-12', meeting: 'secret.md', status: 'open' }
  ],
  signals: [{ kind: 'objection', statement: 'Price is too high', quote: '', meeting: 'secret.md' }]
})

function io(overrides: Partial<BrainBriefIo> = {}) {
  const base = {
    settings: vi.fn(() => SETTINGS as Settings | null),
    recallStatus: vi.fn(async (): Promise<RecallStatus> => 'ok'),
    confidential: vi.fn(async (): Promise<ReadonlySet<string>> => new Set<string>()),
    accounts: vi.fn(async () => [account]),
    person: vi.fn(async () => dana),
    deal: vi.fn(async () => renewal)
  }
  return { ...base, ...overrides } satisfies BrainBriefIo
}
const QUERY = { meetingKey: '1700000600000', title: 'Acme weekly sync', orgs: [] as string[] }

describe('brain brief port', () => {
  it('builds the input from the matched account, with a source on every fact', async () => {
    const port = createBrainBriefPort(io())
    const read = await port.read(QUERY)
    expect(read.kind).toBe('ready')
    if (read.kind !== 'ready') return
    expect(read.input.company).toBe('Acme Corp')
    expect(read.input.lastMeeting).toEqual({ text: 'Acme board talk', source: 'Acme board talk', date: '2026-11-12' })
    expect(read.input.people).toEqual([{ name: 'Dana Reyes', role: 'VP Operations' }])
    expect(read.input.commitments.map((c) => [c.by, c.fact.text])).toEqual([
      ['them', 'Send the security questionnaire'],
      ['them', 'Share the board numbers'],
      ['you', 'Send the renewal draft']
    ])
    expect(read.input.commitments[0]!.fact).toEqual({
      text: 'Send the security questionnaire',
      source: 'Acme kickoff',
      date: '2026-11-10'
    })
    expect(read.input.objections.map((o) => o.text)).toEqual([
      'Worried about rollout speed',
      'Board doubts the budget',
      'Price is too high'
    ])
  })

  it('matches on an attendee organisation when the title does not name the company', async () => {
    const read = await createBrainBriefPort(io()).read({ ...QUERY, title: 'Quarterly review', orgs: ['acme'] })
    expect(read.kind).toBe('ready')
  })

  it('is empty when no account matches', async () => {
    expect(await createBrainBriefPort(io()).read({ ...QUERY, title: 'Dentist', orgs: [] })).toEqual({ kind: 'empty' })
  })

  describe('a confidential meeting never reaches the brief', () => {
    const mention = (value: unknown): boolean =>
      JSON.stringify(value).includes('secret') || JSON.stringify(value).includes('board')

    it('through the account', async () => {
      const read = await createBrainBriefPort(io({ confidential: async () => new Set(['secret.md']) })).read(QUERY)
      expect(read.kind).toBe('ready')
      if (read.kind !== 'ready') return
      expect(read.input.lastMeeting?.source).toBe('Acme kickoff')
      expect(read.input.lastMeeting?.date).toBe('2026-11-10')
    })

    it('through a person: their commitments and objections from that meeting are gone', async () => {
      const read = await createBrainBriefPort(io({ confidential: async () => new Set(['secret.md']) })).read(QUERY)
      expect(read.kind).toBe('ready')
      if (read.kind !== 'ready') return
      expect(mention(read.input)).toBe(false)
      expect(read.input.commitments.map((c) => c.fact.text)).not.toContain('Share the board numbers')
      expect(read.input.objections.map((o) => o.text)).not.toContain('Board doubts the budget')
    })

    it('through a deal: its commitments and signals from that meeting are gone', async () => {
      const read = await createBrainBriefPort(io({ confidential: async () => new Set(['secret.md']) })).read(QUERY)
      expect(read.kind).toBe('ready')
      if (read.kind !== 'ready') return
      expect(read.input.commitments.map((c) => c.fact.text)).not.toContain('Send the renewal draft')
      expect(read.input.objections.map((o) => o.text)).not.toContain('Price is too high')
    })

    it('an account whose every meeting is confidential gives no brief at all', async () => {
      const port = createBrainBriefPort(io({ confidential: async () => new Set(['kickoff.md', 'secret.md']) }))
      expect(await port.read(QUERY)).toEqual({ kind: 'empty' })
    })

    it('reads the confidential set once per brief', async () => {
      const deps = io()
      await createBrainBriefPort(deps).read(QUERY)
      expect(deps.confidential).toHaveBeenCalledTimes(1)
    })

    it('an unreadable confidential set is unavailable, never an unfiltered brief', async () => {
      const port = createBrainBriefPort(
        io({
          confidential: async () => {
            throw new Error('disk')
          }
        })
      )
      expect(await port.read(QUERY)).toEqual({ kind: 'unavailable' })
    })
  })

  describe('only the verified owner partition is read', () => {
    const refused: RecallStatus[] = ['locked', 'unavailable', 'signed-out', 'stale']
    it.each(refused)('recall status %s is unavailable and nothing else is read', async (status) => {
      const deps = io({ recallStatus: async () => status })
      expect(await createBrainBriefPort(deps).read(QUERY)).toEqual({ kind: 'unavailable' })
      expect(deps.confidential).not.toHaveBeenCalled()
      expect(deps.accounts).not.toHaveBeenCalled()
      expect(deps.person).not.toHaveBeenCalled()
    })

    it('partition-empty is allowed and gives an empty brief', async () => {
      const deps = io({ recallStatus: async () => 'partition-empty' })
      expect(await createBrainBriefPort(deps).read(QUERY)).toEqual({ kind: 'empty' })
    })

    it('no readable settings is unavailable', async () => {
      const deps = io({ settings: () => null })
      expect(await createBrainBriefPort(deps).read(QUERY)).toEqual({ kind: 'unavailable' })
      expect(deps.recallStatus).not.toHaveBeenCalled()
    })
  })
})
