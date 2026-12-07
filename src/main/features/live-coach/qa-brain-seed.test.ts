import { describe, expect, it, vi } from 'vitest'
import { BrainIndexSchema, type AccountEntity, type BrainIndex, type PersonEntity } from '@shared/brain'
import { acmeCalendar, seedBrainFixture, type BrainSeedIo } from './qa-brain-seed'

function recorder(fail = false) {
  const accounts = new Map<string, AccountEntity>()
  const people = new Map<string, PersonEntity>()
  const meetings = new Map<string, string>()
  let index: BrainIndex = BrainIndexSchema.parse({})
  const io: BrainSeedIo = {
    writeAccount: async (slug, a) => void accounts.set(slug, a),
    writePerson: async (slug, p) => {
      if (fail) throw new Error('disk')
      people.set(slug, p)
    },
    writeMeeting: async (file, md) => void meetings.set(file, md),
    readIndex: async () => index,
    writeIndex: async (next) => {
      index = next
    }
  }
  return { io, accounts, people, meetings, index: () => index }
}

describe('QA brain seed', () => {
  it('writes one account, two people, one past meeting with two commitments and one objection', async () => {
    const r = recorder()
    await expect(seedBrainFixture('acme-account', r.io)).resolves.toBe(true)
    expect([...r.accounts.keys()]).toEqual(['acme-corp'])
    expect([...r.people.keys()].sort()).toEqual(['dana-reyes', 'lee-chen'])
    expect(r.meetings.size).toBe(1)
    const commitments = [...r.people.values()].flatMap((p) => p.commitments)
    expect(commitments.map((c) => [c.by, c.status])).toEqual(
      expect.arrayContaining([
        ['them', 'open'],
        ['you', 'open']
      ])
    )
    expect(commitments).toHaveLength(2)
    expect([...r.people.values()].flatMap((p) => p.stance_trail.filter((s) => s.kind === 'objection'))).toHaveLength(1)
    expect(r.accounts.get('acme-corp')!.people).toEqual(['dana-reyes', 'lee-chen'])
  })

  it('records the meeting as ingested so the brain reads as ok, and bumps the revision', async () => {
    const r = recorder()
    await seedBrainFixture('acme-account', r.io)
    const [file] = [...r.meetings.keys()]
    expect(r.index().ingested[file!]?.ok).toBe(true)
    expect(r.index().revision).toBe(1)
  })

  it('the meeting is plain unless the confidential fixture is asked for', async () => {
    const plain = recorder()
    await seedBrainFixture('acme-account', plain.io)
    expect(plain.meetings.size).toBe(1)
    expect([...plain.meetings.values()][0] ?? '').not.toMatch(/confidential/)
    const marked = recorder()
    await seedBrainFixture('acme-account-confidential', marked.io)
    expect(marked.meetings.size).toBe(1)
    expect([...marked.meetings.values()][0] ?? '').toMatch(/^---\n[\s\S]*confidential: true\n---/)
  })

  it('answers false when a write fails, and does not throw', async () => {
    const r = recorder(true)
    await expect(seedBrainFixture('acme-account', r.io)).resolves.toBe(false)
  })

  it('writes only through the io it was given', async () => {
    const r = recorder()
    const spy = vi.spyOn(r.io, 'writeAccount')
    await seedBrainFixture('acme-account', r.io)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('the stand-in calendar has one unrestricted meeting a few minutes away', () => {
    const [event, ...rest] = acmeCalendar(1_700_000_000_000)
    expect(rest).toEqual([])
    expect(event?.sensitivity).toBe('normal')
    expect(event?.subject).toMatch(/Acme/)
    const lead = (event?.startMs ?? 0) - 1_700_000_000_000
    expect(lead).toBeGreaterThan(0)
    expect(lead).toBeLessThanOrEqual(10 * 60_000)
  })
})
