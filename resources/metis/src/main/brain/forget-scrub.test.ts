import { describe, expect, it } from 'vitest'
import { fold, formHash, makeHashMatcher, makeMatcher, scrubDeep, tallyTotal, type ScrubTally } from './forget-scrub'

const fresh = (): ScrubTally => ({ removed: 0, blanked: 0 })

describe('makeMatcher', () => {
  const m = makeMatcher(['Quentin Vale', 'q-vale', 'Zoë'])
  it('matches whole words, ignoring case and accents, and never a substring of another word', () => {
    expect(m('Quentin Vale said hello')).toBe(true)
    expect(m('QUENTIN VALE')).toBe(true)
    expect(m('the q-vale account')).toBe(true)
    expect(m('ZOE joined')).toBe(true)
    expect(m('Quentin Valentine')).toBe(false)
    expect(m('Valentine')).toBe(false)
    expect(m('')).toBe(false)
  })
  it('ignores forms too short to be safe, and an empty list matches nothing', () => {
    expect(makeMatcher(['Al', 'Jo'])('Al and Jo')).toBe(false)
    expect(makeMatcher([])('anything')).toBe(false)
  })
  it('does not treat regex characters in a name as syntax', () => {
    expect(makeMatcher(['A.B (Jr)'])('Meet A.B (Jr) today')).toBe(true)
    expect(makeMatcher(['A.B'])('AxB')).toBe(false)
  })
})

describe('salted hash matcher', () => {
  it('matches the same name forms by hash only, per salt, and never an unrelated word run', () => {
    const hashes = new Set([formHash('salt-1', 'Quentin Vale'), formHash('salt-1', 'qvale')])
    const m = makeHashMatcher('salt-1', hashes)
    expect(m('I spoke with quentin  VALE yesterday')).toBe(true)
    expect(m('Quentin and Vale')).toBe(false)
    expect(makeHashMatcher('salt-2', hashes)('Quentin Vale')).toBe(false)
    expect([...hashes].every((h) => !h.includes('quentin'))).toBe(true)
    expect(fold('Zoë')).toBe('zoe')
  })
})

describe('scrubDeep', () => {
  const m = makeMatcher(['Quentin Vale'])
  it('removes array elements that mention the person, at any depth, and blanks mentioning scalars', () => {
    const t = fresh()
    const out = scrubDeep(
      {
        title: 'Call with Quentin Vale',
        people: [{ name: 'Quentin Vale' }, { name: 'Dana' }],
        deep: { quotes: ['fine', 'Quentin Vale said no'], note: 'kept' }
      },
      m,
      t
    )
    expect(out).toEqual({ title: '', people: [{ name: 'Dana' }], deep: { quotes: ['fine'], note: 'kept' } })
    expect(t).toEqual({ removed: 2, blanked: 1 })
    expect(tallyTotal(t)).toBe(3)
  })

  it('leaves the identity fields of another entity alone, only at the top level', () => {
    const t = fresh()
    const out = scrubDeep(
      { id: 'acme', name: 'Acme', account: 'Acme', note: 'Quentin Vale' },
      m,
      t,
      new Set(['id', 'name', 'account'])
    )
    expect(out).toEqual({ id: 'acme', name: 'Acme', account: 'Acme', note: '' })
  })

  it('keeps meeting references and file keys: the title is blanked, the join key is untouched', () => {
    const t = fresh()
    const out = scrubDeep(
      {
        meetings: [{ file: '2026-06-01_quentin-vale-sync.md', date: '2026-06-01', title: 'Quentin Vale sync' }],
        reasons: [{ statement: 'Budget approved', quote: '', meeting: 'quentin vale call.md' }]
      },
      m,
      t
    )
    expect(out).toEqual({
      meetings: [{ file: '2026-06-01_quentin-vale-sync.md', date: '2026-06-01', title: '' }],
      reasons: [{ statement: 'Budget approved', quote: '', meeting: 'quentin vale call.md' }]
    })
    expect(t).toEqual({ removed: 0, blanked: 1 })
  })

  it('is a no-op (equal value, zero tally) when nothing mentions the person', () => {
    const t = fresh()
    const input = { a: ['x', { b: 'y' }], c: 3, d: null }
    expect(scrubDeep(input, m, t)).toEqual(input)
    expect(tallyTotal(t)).toBe(0)
  })
})
