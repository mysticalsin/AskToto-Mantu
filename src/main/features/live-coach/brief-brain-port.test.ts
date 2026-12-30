import { describe, expect, it, vi } from 'vitest'
import { AccountEntitySchema, DealEntitySchema, PersonEntitySchema, type PersonEntity } from '@shared/brain'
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
  role_provenance: { value: 'VP Operations', source_file: 'kickoff.md', date: '2026-11-10' },
  meetings: [KICKOFF, SECRET],
  commitments: [
    { text: 'Send the security questionnaire', by: 'them', date: '2026-11-10', meeting: 'kickoff.md', status: 'open' },
    { text: 'Share the board numbers', by: 'them', date: '2026-11-12', meeting: 'secret.md', status: 'open' },
    { text: 'Already done', by: 'them', date: '2026-11-10', meeting: 'kickoff.md', status: 'kept' }
  ],
  stance_trail: [
    { meeting: 'kickoff.md', kind: 'objection', statement: 'Worried about rollout speed', said: true },
    { meeting: 'secret.md', kind: 'objection', statement: 'Board doubts the budget', said: true }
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
    expect(read.input.people).toEqual([{ name: 'Dana Reyes', role: 'VP Operations [Acme kickoff, 2026-11-10]' }])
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

  it('never calls the meeting under way the last meeting, and does not list the user', async () => {
    const invite = (subject: string, date: string, endMs: number) =>
      ({
        subject,
        date,
        endMs,
        orgs: ['acme'],
        attendees: [
          { name: 'Alex Martin', email: 'alex.martin@fabrikam.example' },
          { name: 'Tom Baker', email: 'tom@acme.example' }
        ]
      }) as never
    const port = createBrainBriefPort(
      io({
        self: () => ({ names: ['Alex'] }),
        agendaHistory: () => [invite('Acme today', '2026-12-01', Date.now() + 3_600_000)]
      })
    )
    const read = await port.read(QUERY)
    expect(read.kind).toBe('ready')
    if (read.kind !== 'ready') return
    expect(read.input.lastMeeting?.text).toBe('Acme board talk')
    expect(read.input.people.map((p) => p.name)).toEqual(['Dana Reyes'])

    const past = await createBrainBriefPort(
      io({
        self: () => ({ names: ['Alex'] }),
        agendaHistory: () => [invite('Acme pricing', '2026-12-01', Date.now() - 3_600_000)]
      })
    ).read(QUERY)
    expect(past.kind === 'ready' ? past.input.people.map((p) => p.name) : []).toEqual(['Dana Reyes', 'Tom Baker'])
    expect(past.kind === 'ready' ? past.input.people[1]?.role : '').toBe('tom@acme.example · last invited 2026-12-01')
  })

  it('matches on an attendee organisation when the title does not name the company', async () => {
    const read = await createBrainBriefPort(io()).read({ ...QUERY, title: 'Quarterly review', orgs: ['acme'] })
    expect(read.kind).toBe('ready')
  })

  describe('who a commitment belongs to', () => {
    async function ownersOf(owners: string[]) {
      const person = PersonEntitySchema.parse({
        id: 'dana',
        name: 'Dana Reyes',
        aliases: ['Dani'],
        meetings: [KICKOFF],
        commitments: owners.map((by, i) => ({
          text: `Item ${i}`,
          by,
          date: '2026-11-10',
          meeting: 'kickoff.md',
          status: 'open'
        }))
      })
      const read = await createBrainBriefPort(io({ person: async () => person, deal: async () => null })).read(QUERY)
      expect(read.kind).toBe('ready')
      return read.kind === 'ready' ? read.input.commitments.map((c) => [c.by, c.fact.text]) : []
    }

    it('you, and the first person in English, French and Portuguese, is yours in any case', async () => {
      expect(await ownersOf(['you', 'YOU', 'me', 'Me'])).toEqual([
        ['you', 'Item 0'],
        ['you', 'Item 1'],
        ['you', 'Item 2'],
        ['you', 'Item 3']
      ])
      expect(await ownersOf(['moi', 'Moi'])).toEqual([
        ['you', 'Item 0'],
        ['you', 'Item 1']
      ])
      expect(await ownersOf(['eu', 'voce', 'EU'])).toEqual([
        ['you', 'Item 0'],
        ['you', 'Item 1'],
        ['you', 'Item 2']
      ])
    })

    it('them, or the name or alias of a person read for this brief, is theirs', async () => {
      expect(await ownersOf(['them', 'Dana Reyes', 'dani', ' DANA REYES '])).toEqual([
        ['them', 'Item 0'],
        ['them', 'Item 1'],
        ['them', 'Item 2'],
        ['them', 'Item 3']
      ])
    })

    it('any other name stays a fact that shows the name, and owns no question', async () => {
      const rows = await ownersOf(['Lee Chen'])
      expect(rows).toEqual([['other', 'Lee Chen: Item 0']])
    })
  })

  it("leaves the signed-in user's own organisation out of the attendee organisations", async () => {
    const own = await createBrainBriefPort(io({ ownOrg: () => 'acme' })).read({
      ...QUERY,
      title: 'Quarterly review',
      orgs: ['acme']
    })
    expect(own).toEqual({ kind: 'empty' })
    const other = await createBrainBriefPort(io({ ownOrg: () => 'initech' })).read({
      ...QUERY,
      title: 'Quarterly review',
      orgs: ['acme', 'initech']
    })
    expect(other.kind).toBe('ready')
  })

  it('keeps the saved meeting as the last one when the calendar holds it too, also on a UTC day before', async () => {
    const zone = process.env.TZ
    process.env.TZ = 'Asia/Ho_Chi_Minh'
    try {
      // November 19, 06:00 there.
      const early = { file: 'early.md', date: '2026-11-18T23:00:00.000Z', title: 'Acme early call' }
      const read = await createBrainBriefPort(
        io({
          accounts: async () => [{ ...account, meetings: [...account.meetings, early] }],
          agendaHistory: () => [
            {
              subject: 'Acme early call',
              date: '2026-11-19',
              endMs: Date.parse('2026-11-19T00:00:00Z'),
              orgs: ['acme'],
              attendees: [{ name: 'Tom Baker', email: 'tom@acme.example' }]
            } as never
          ]
        })
      ).read(QUERY)
      expect(read.kind === 'ready' && read.input.lastMeeting).toEqual({
        text: 'Acme early call',
        source: 'Acme early call',
        date: early.date
      })
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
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

  describe('a role comes from its provenance, never from the plain mirror', () => {
    const personWith = (overrides: Record<string, unknown>) =>
      PersonEntitySchema.parse({ id: 'dana', name: 'Dana Reyes', meetings: [KICKOFF, SECRET], ...overrides })
    const rolesOf = async (person: PersonEntity, confidential: string[] = []) => {
      const read = await createBrainBriefPort(
        io({ person: async () => person, deal: async () => null, confidential: async () => new Set(confidential) })
      ).read(QUERY)
      expect(read.kind).toBe('ready')
      return read.kind === 'ready' ? read.input.people : []
    }

    it('a role learned only in a confidential meeting is not shown', async () => {
      const person = personWith({
        role: 'Chief Financial Officer',
        role_provenance: { value: 'Chief Financial Officer', source_file: 'secret.md', date: '2026-11-12' }
      })
      const people = await rolesOf(person, ['secret.md'])
      expect(people).toEqual([{ name: 'Dana Reyes', role: null }])
      expect(JSON.stringify(people)).not.toContain('Chief Financial Officer')
    })

    it('a role from a meeting that is not confidential is shown with its meeting and date', async () => {
      const person = personWith({
        role: 'IT Director',
        role_provenance: { value: 'IT Director', source_file: 'kickoff.md', date: '2026-11-10' }
      })
      expect(await rolesOf(person, ['secret.md'])).toEqual([
        { name: 'Dana Reyes', role: 'IT Director [Acme kickoff, 2026-11-10]' }
      ])
    })

    it('falls back to the newest earlier role from a meeting that is not confidential, with that citation', async () => {
      const person = personWith({
        role: 'Chief Financial Officer',
        role_provenance: {
          value: 'Chief Financial Officer',
          source_file: 'secret.md',
          date: '2026-11-12',
          superseded: [{ value: 'Controller', source_file: 'kickoff.md', date: '2026-11-10', confidence: 'EXTRACTED' }]
        }
      })
      expect(await rolesOf(person, ['secret.md'])).toEqual([
        { name: 'Dana Reyes', role: 'Controller [Acme kickoff, 2026-11-10]' }
      ])
    })

    it('a plain role with no provenance is not shown', async () => {
      expect(await rolesOf(personWith({ role: 'VP Operations' }))).toEqual([{ name: 'Dana Reyes', role: null }])
    })

    it('a guessed role that no one confirmed is not shown', async () => {
      const person = personWith({
        role: 'Advisor',
        role_provenance: { value: 'Advisor', source_file: 'kickoff.md', date: '2026-11-10', confidence: 'INFERRED' }
      })
      expect(await rolesOf(person)).toEqual([{ name: 'Dana Reyes', role: null }])
    })

    it('a role edited by you has no meeting and is shown as an edit', async () => {
      const person = personWith({
        role: 'Head of Ops',
        role_provenance: { value: 'Head of Ops', source_file: '', date: '2026-11-14', state: 'edited' }
      })
      expect(await rolesOf(person)).toEqual([{ name: 'Dana Reyes', role: 'Head of Ops [edited by you, 2026-11-14]' }])
    })

    it('a role with no recorded meeting that nobody typed is not shown as an edit', async () => {
      const person = personWith({
        role: 'Head of Ops',
        role_provenance: { value: 'Head of Ops', source_file: '', date: '2026-11-14', confidence: 'EXTRACTED' }
      })
      expect(await rolesOf(person)).toEqual([
        { name: 'Dana Reyes', role: 'Head of Ops [source not recorded, 2026-11-14]' }
      ])
    })
  })

  describe('the guard that a saved brief is stored under', () => {
    const guardOf = async (overrides: Partial<BrainBriefIo> = {}) => {
      const port = createBrainBriefPort(io(overrides))
      expect(port).toHaveProperty('guard')
      return port.guard()
    }

    it('is the same for the same recall status and confidential set, whatever the order', async () => {
      const a = await guardOf({ confidential: async () => new Set(['a.md', 'b.md']) })
      const b = await guardOf({ confidential: async () => new Set(['b.md', 'a.md']) })
      expect(a).not.toBeNull()
      expect(a).toBe(b)
    })

    it('changes when a meeting becomes confidential', async () => {
      const before = await guardOf({ confidential: async () => new Set(['a.md']) })
      const after = await guardOf({ confidential: async () => new Set(['a.md', 'secret.md']) })
      expect(before).not.toBeNull()
      expect(after).not.toBeNull()
      expect(after).not.toBe(before)
    })

    it('changes when the recall status changes between ok and partition-empty', async () => {
      const ok = await guardOf({ recallStatus: async () => 'ok' })
      const empty = await guardOf({ recallStatus: async () => 'partition-empty' })
      expect(ok).not.toBeNull()
      expect(empty).not.toBeNull()
      expect(empty).not.toBe(ok)
    })

    it('holds no meeting name', async () => {
      const guard = await guardOf({ confidential: async () => new Set(['secret.md']) })
      expect(guard).not.toBeNull()
      expect(guard).not.toContain('secret')
    })

    it.each<RecallStatus>([
      'locked',
      'unavailable',
      'signed-out',
      'stale'
    ])('is null for recall status %s, an unreadable confidential set, or no settings', async (status) => {
      expect(await guardOf({ recallStatus: async () => status })).toBeNull()
      expect(
        await guardOf({
          confidential: async () => {
            throw new Error('disk')
          }
        })
      ).toBeNull()
      expect(await guardOf({ settings: () => null })).toBeNull()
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

describe('a promise of someone whose company was never said', () => {
  const sam = PersonEntitySchema.parse({
    id: 'sam',
    name: 'Sam Field',
    meetings: [KICKOFF],
    commitments: [
      { text: 'Book the workshop room', by: 'Sam Field', date: '2026-11-10', meeting: 'kickoff.md', status: 'open' },
      { text: 'Call the other client', by: 'Sam Field', date: '2026-11-09', meeting: 'other.md', status: 'open' }
    ]
  })

  it('stays in the brief of the account meeting it was made in, marked', async () => {
    const unplaced = vi.fn(async () => [sam])
    const read = await createBrainBriefPort(io({ unplaced })).read(QUERY)
    expect(read.kind).toBe('ready')
    if (read.kind !== 'ready') return
    const others = read.input.commitments.filter((c) => c.by === 'other').map((c) => c.fact.text)
    expect(others).toEqual(['Sam Field (company not stated): Book the workshop room'])
  })

  it('stays out when that meeting is confidential', async () => {
    const read = await createBrainBriefPort(
      io({ unplaced: async () => [sam], confidential: async () => new Set(['kickoff.md']) })
    ).read(QUERY)
    expect(JSON.stringify(read)).not.toContain('Book the workshop room')
  })
})
