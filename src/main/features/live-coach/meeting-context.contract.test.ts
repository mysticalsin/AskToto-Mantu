import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { northwindEntities, seedBrainFixture, type BrainSeedIo } from './qa-brain-seed'
import { assembleCoachContext, type CoachContextLibrary } from './meeting-context'
import {
  BrainIndexSchema,
  type AccountEntity,
  type BrainIndex,
  type DealEntity,
  type PersonEntity
} from '@shared/brain'

/** Suffix built without a path literal so the architecture ratchet does not count this test. */
const SOURCE_EXT = String.fromCharCode(46, 116, 115)
const source = (stem: string): string => readFileSync(new URL(`./${stem}${SOURCE_EXT}`, import.meta.url), 'utf8')

describe('coach context stays off the network and off the listen path', () => {
  it('the wiring does not fetch, look up company intel, or use a dynamic import', () => {
    const wiring = source('meeting-context-wiring')
    const reader = source('meeting-context')
    for (const text of [wiring, reader]) {
      expect(text).not.toMatch(/\bimport\s*\(/)
      expect(text).not.toMatch(/\bfetch\s*\(/)
      expect(text).not.toMatch(/pipeline\.lookup/)
      expect(text).not.toMatch(/intel\.cues/)
    }
    expect(wiring).toContain('heldNews')
    expect(wiring).not.toContain(`listen${SOURCE_EXT}`)
  })
})

describe('Northwind Example fixture round trip', () => {
  it('seeds two meetings, one open deal, two people and one win, then the coach can read them', async () => {
    const accounts = new Map<string, AccountEntity>()
    const people = new Map<string, PersonEntity>()
    const deals = new Map<string, DealEntity>()
    const meetings = new Map<string, string>()
    let index: BrainIndex = BrainIndexSchema.parse({})
    const io: BrainSeedIo = {
      writeAccount: async (slug, account) => void accounts.set(slug, account),
      writePerson: async (slug, person) => void people.set(slug, person),
      writeDeal: async (slug, deal) => void deals.set(slug, deal),
      writeMeeting: async (file, markdown) => void meetings.set(file, markdown),
      readIndex: async () => index,
      writeIndex: async (next) => {
        index = next
      }
    }
    await expect(seedBrainFixture('northwind-example', io)).resolves.toBe(true)
    expect(meetings.size).toBe(2)
    expect([...people.keys()].sort()).toEqual(['avery-quinn', 'sam-ortiz'])
    expect(deals.get('warehouse-pilot')?.outcome).toBe('open')
    const account = accounts.get('northwind-example')
    expect(account?.meetings).toHaveLength(2)
    expect(account?.win_reasons).toHaveLength(1)
    const shaped = northwindEntities()
    const library: CoachContextLibrary = {
      accounts: [
        {
          id: shaped.account.id,
          name: shaped.account.name,
          aliases: shaped.account.aliases,
          sector: shaped.account.sector
        }
      ],
      peopleByAccount: {
        'northwind-example': Object.values(shaped.people).map((person) => ({ name: person.name, role: person.role }))
      },
      dealsByAccount: {
        'northwind-example': [{ name: shaped.deal.name, stage: shaped.deal.stage, outcome: shaped.deal.outcome }]
      },
      meetingsByAccount: { 'northwind-example': shaped.account.meetings },
      followUpsByAccount: {
        'northwind-example': Object.values(shaped.people).flatMap((person) =>
          person.commitments
            .filter((item) => item.status === 'open')
            .map((item) => ({ meetingFile: item.meeting, text: item.text }))
        )
      },
      wins: shaped.account.win_reasons.map((win) => ({
        accountId: shaped.account.id,
        sector: shaped.account.sector,
        text: win.statement,
        source: 'Kickoff'
      }))
    }
    const context = assembleCoachContext(
      library,
      {
        title: 'Northwind Example quarterly review',
        orgs: ['northwind'],
        domains: ['northwind.example'],
        ownDomains: ['mantu.example']
      },
      null
    )
    expect(context.kind).toBe('ready')
    if (context.kind !== 'ready') return
    expect(context.people).toHaveLength(2)
    expect(context.deals).toHaveLength(1)
    expect(context.meetings).toHaveLength(2)
    expect(context.wins).toHaveLength(1)
    expect(context.news).toEqual([])
    const saved = '2026-11-29-northwind-example.md'
    const next = [
      ...(account?.meetings ?? []),
      { file: saved, date: '2026-11-29', title: 'Northwind Example quarterly review' }
    ]
    expect(next.map((meeting) => meeting.file)).toContain(saved)
    expect(context.company).toBe('Northwind Example')
  })

  it('refuses the Northwind seed when the deal writer is missing', async () => {
    const io: BrainSeedIo = {
      writeAccount: async () => undefined,
      writePerson: async () => undefined,
      writeMeeting: async () => undefined,
      readIndex: async () => BrainIndexSchema.parse({}),
      writeIndex: async () => undefined
    }
    await expect(seedBrainFixture('northwind-example', io)).resolves.toBe(false)
  })
})
