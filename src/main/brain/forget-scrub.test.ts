import { describe, expect, it } from 'vitest'
import {
  fold,
  formHash,
  formHashes,
  makeHashMatcher,
  makeMatcher,
  scrubDeep,
  tallyTotal,
  type ScrubTally
} from './forget-scrub'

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
  it('ignores forms too short to be safe inside a longer text, and an empty list matches nothing', () => {
    expect(makeMatcher(['Al', 'Jo'])('Al and Jo')).toBe(false)
    expect(makeMatcher([])('anything')).toBe(false)
  })
  it('does not treat regex characters in a name as syntax', () => {
    expect(makeMatcher(['A.B (Jr)'])('Meet A.B (Jr) today')).toBe(true)
    expect(makeMatcher(['A.B'])('AxB')).toBe(false)
  })
})

describe('a name as it is spelled elsewhere', () => {
  const matchers = (name: string) => [makeMatcher([name]), makeHashMatcher('salt', new Set(formHashes('salt', name)))]
  it.each([
    ['Jean-Pierre Dupont', 'Jean Pierre Dupont'],
    ['Jean-Pierre Dupont', 'JEAN\u2011PIERRE  DUPONT'],
    ["Sean O'Brien", 'Sean O\u2019Brien'],
    ['Maria Eduarda dos Santos Silva', 'Maria Eduarda dos Santos Silva'],
    ['Juan Carlos de la Cruz Rodr\u00edguez', 'Juan Carlos de la Cruz Rodriguez'],
    ['J.P. Dupont', 'J. P. Dupont'],
    ['Jean Dupont', 'jean.dupont'],
    ['Jean Dupont', 'jean@dupont.example'],
    ['Jean Dupont', 'jean+dupont@acme.example'],
    ['Martin Sample Jr', 'Martin Sample, Jr.'],
    ['Martin Sample, Jr.', 'Martin Sample Jr'],
    ['Jean \u{1F680} Dupont', 'Jean Dupont'],
    ['Jean Dupont', 'Jean \u{1F680} Dupont'],
    ['Jean Dupont', 'Jean\u2122 Dupont'],
    ['Jean Dupont', 'Jean \u{1F1EB}\u{1F1F7} Dupont'],
    ['Jean Dupont', 'Jean \u{1F469}\u{1F3FD}\u200D\u{1F4BB} Dupont'],
    ['Jean Dupont (Acme)', 'Jean Dupont (Acme)'],
    ['jean-pierre.de.la.fontaine@mail.acme-group.com', 'Jean-Pierre.de.la.Fontaine@mail.acme-group.com']
  ])('%s is found in a text that says %s', (name, spelled) => {
    for (const m of matchers(name)) {
      expect(m(`Call ${name}, please`)).toBe(true)
      expect(m(`Call ${spelled}, please`)).toBe(true)
    }
  })
  it.each([
    ['Jean-Pierre', 'Invite Jean, Pierre and Luc'],
    ['Grace Hope', 'We agreed with grace. Hope that works'],
    ['Bill May', 'Send the bill; may slip'],
    ['Mark Price', 'Left a mark\nPrice stays'],
    ['Mark Sr', 'Left a mark, Sriram stays'],
    ['Jean Dupont', 'Jean + Dupont @ Acme'],
    ['Jean Dupont', 'Jean \u{1F680}, Dupont'],
    ['A.J.', 'Plan A, J and K']
  ])('%s is not found where its words only follow each other: %s', (name, text) => {
    for (const m of matchers(name)) expect(m(text)).toBe(false)
  })
  it('is found with the sign that makes a short name long enough', () => {
    for (const m of matchers('Bo \u{1F680}')) {
      expect(m('Call Bo \u{1F680} back')).toBe(true)
      expect(m('Call Bo back')).toBe(false)
    }
  })
  it.each([
    'An',
    'Li',
    '\u674e\u4f1f'
  ])('%s, too short to be safe in a sentence, is found where it stands alone', (name) => {
    for (const m of matchers(name)) {
      expect(m(name)).toBe(true)
      expect(m(` ${name.toUpperCase()} \u{1F680}`)).toBe(true)
      expect(m(`We need ${name} offer`)).toBe(false)
      expect(m('')).toBe(false)
    }
  })
  it('is not found in part of a name, or in its words in another order', () => {
    for (const m of matchers('Jean-Pierre Dupont')) {
      expect(m('Jean Dupont')).toBe(false)
      expect(m('Pierre Dupont')).toBe(false)
      expect(m('Dupont, Jean-Pierre')).toBe(false)
      expect(m('Jean-Pierre Dupontel')).toBe(false)
    }
  })
  it('is found by a list of an older version, which holds the spelled name only', () => {
    const m = makeHashMatcher('salt', new Set([formHash('salt', 'Jean-Pierre Dupont')]))
    expect(m('Jean-Pierre Dupont called')).toBe(true)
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
