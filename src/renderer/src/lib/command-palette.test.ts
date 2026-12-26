import { describe, expect, it, vi } from 'vitest'
import {
  INITIAL_COMMAND_PALETTE_STATE,
  filterCommands,
  looksLikeCompanyQuery,
  parsePrepCommand,
  reduceCommandPalette,
  type CommandItem,
  type CommandPaletteState
} from './command-palette'

const cmd = (overrides: Partial<CommandItem> & Pick<CommandItem, 'id' | 'label'>): CommandItem => ({
  group: 'Meetings',
  run: vi.fn(),
  ...overrides
})

describe('reduceCommandPalette', () => {
  it('opens, closes, and toggles cleanly between closed and commands mode', () => {
    const opened = reduceCommandPalette(INITIAL_COMMAND_PALETTE_STATE, { type: 'open' })
    expect(opened).toEqual({ phase: 'open', mode: 'commands', query: '', activeIndex: 0 })

    const closed = reduceCommandPalette(opened, { type: 'close' })
    expect(closed).toEqual({ phase: 'closed' })

    const toggledOpen = reduceCommandPalette(closed, { type: 'toggle' })
    expect(toggledOpen).toEqual({ phase: 'open', mode: 'commands', query: '', activeIndex: 0 })

    const toggledClosed = reduceCommandPalette(toggledOpen, { type: 'toggle' })
    expect(toggledClosed).toEqual({ phase: 'closed' })
  })

  it('updates query and resets activeIndex to 0 in commands mode, and ignores set-query when closed or in prep', () => {
    const open = reduceCommandPalette(INITIAL_COMMAND_PALETTE_STATE, { type: 'open' })
    const moved = reduceCommandPalette(open, { type: 'move', delta: 1, count: 4 })
    expect(moved).toEqual({ phase: 'open', mode: 'commands', query: '', activeIndex: 1 })

    const typed = reduceCommandPalette(moved, { type: 'set-query', query: 'prep Airbus' })
    expect(typed).toEqual({ phase: 'open', mode: 'commands', query: 'prep Airbus', activeIndex: 0 })

    expect(reduceCommandPalette({ phase: 'closed' }, { type: 'set-query', query: 'x' })).toEqual({ phase: 'closed' })
    const prep: CommandPaletteState = { phase: 'open', mode: 'prep', company: 'Airbus' }
    expect(reduceCommandPalette(prep, { type: 'set-query', query: 'x' })).toBe(prep)
  })

  it('wraps activeIndex cleanly on move up and down, and clamps to 0 when count is 0', () => {
    let s: CommandPaletteState = { phase: 'open', mode: 'commands', query: '', activeIndex: 0 }
    s = reduceCommandPalette(s, { type: 'move', delta: -1, count: 3 })
    expect(s).toEqual({ phase: 'open', mode: 'commands', query: '', activeIndex: 2 })

    s = reduceCommandPalette(s, { type: 'move', delta: 1, count: 3 })
    expect(s).toEqual({ phase: 'open', mode: 'commands', query: '', activeIndex: 0 })

    s = reduceCommandPalette(s, { type: 'move', delta: 1, count: 3 })
    s = reduceCommandPalette(s, { type: 'move', delta: 1, count: 0 })
    expect(s).toEqual({ phase: 'open', mode: 'commands', query: '', activeIndex: 0 })
  })

  it('transitions into prep and coach-demo modes and returns to commands via back-to-commands', () => {
    const prep = reduceCommandPalette(INITIAL_COMMAND_PALETTE_STATE, {
      type: 'enter-prep',
      company: '  Airbus  '
    })
    expect(prep).toEqual({ phase: 'open', mode: 'prep', company: 'Airbus' })

    const emptyPrep = reduceCommandPalette(prep, { type: 'enter-prep' })
    expect(emptyPrep).toEqual({ phase: 'open', mode: 'prep', company: '' })

    const demo = reduceCommandPalette(prep, { type: 'enter-coach-demo' })
    expect(demo).toEqual({ phase: 'open', mode: 'coach-demo' })

    const back = reduceCommandPalette(demo, { type: 'back-to-commands' })
    expect(back).toEqual({ phase: 'open', mode: 'commands', query: '', activeIndex: 0 })

    expect(reduceCommandPalette({ phase: 'closed' }, { type: 'back-to-commands' })).toEqual({ phase: 'closed' })
  })
})

describe('parsePrepCommand', () => {
  it('recognizes prep and brief prefixes case-insensitively and trims company names', () => {
    expect(parsePrepCommand('prep Airbus')).toBe('Airbus')
    expect(parsePrepCommand('PREP   BNP Paribas ')).toBe('BNP Paribas')
    expect(parsePrepCommand('brief Microsoft')).toBe('Microsoft')
    expect(parsePrepCommand('  Brief  LVMH  ')).toBe('LVMH')
  })

  it('returns null when there is no company target or the prefix does not match', () => {
    expect(parsePrepCommand('')).toBeNull()
    expect(parsePrepCommand('prep')).toBeNull()
    expect(parsePrepCommand('prep   ')).toBeNull()
    expect(parsePrepCommand('brief ')).toBeNull()
    expect(parsePrepCommand('prepare Airbus')).toBeNull()
    expect(parsePrepCommand('Airbus')).toBeNull()
  })
})

describe('looksLikeCompanyQuery', () => {
  it('accepts clean short company names and rejects URLs, emails, and long sentences', () => {
    expect(looksLikeCompanyQuery('Airbus')).toBe(true)
    expect(looksLikeCompanyQuery('BNP Paribas')).toBe(true)
    expect(looksLikeCompanyQuery('A')).toBe(false)
    expect(looksLikeCompanyQuery('ann@acme.com')).toBe(false)
    expect(looksLikeCompanyQuery('https://acme.com')).toBe(false)
    expect(looksLikeCompanyQuery('one two three four five six')).toBe(false)
  })
})

describe('filterCommands', () => {
  it('returns all commands in original order when query is empty or whitespace', () => {
    const items = [cmd({ id: 'a', label: 'Start listening' }), cmd({ id: 'b', label: 'Open settings' })]
    expect(filterCommands(items, '').map((i) => i.id)).toEqual(['a', 'b'])
    expect(filterCommands(items, '   ').map((i) => i.id)).toEqual(['a', 'b'])
  })

  it('ranks exact prefix > word boundary > substring > ordered subsequence', () => {
    const items = [
      cmd({ id: 'subseq', label: 'Copy note recap' }), // c...o...n matches 'con' as subsequence
      cmd({ id: 'substr', label: 'Disconnect audio' }), // 'con' inside Disconnect
      cmd({ id: 'word', label: 'Audio console' }), // 'con' at word boundary
      cmd({ id: 'prefix', label: 'Connect calendar' }) // 'con' at exact prefix
    ]
    const result = filterCommands(items, 'con')
    expect(result.map((i) => i.id)).toEqual(['prefix', 'word', 'substr', 'subseq'])
  })

  it('matches keywords and multi-word queries deterministically', () => {
    const items = [
      cmd({ id: 'coach', label: 'Try Live Coach', group: 'Coach', keywords: ['demo', 'simulator', 'preview'] }),
      cmd({ id: 'privacy', label: 'Toggle privacy', group: 'Presence', keywords: ['stealth', 'hide'] }),
      cmd({ id: 'prep', label: 'Company prep', group: 'Prepare', keywords: ['brief', 'dossier', 'news'] })
    ]
    expect(filterCommands(items, 'stealth').map((i) => i.id)).toEqual(['privacy'])
    expect(filterCommands(items, 'coach preview').map((i) => i.id)).toEqual(['coach'])
    expect(filterCommands(items, 'dossier').map((i) => i.id)).toEqual(['prep'])
    expect(filterCommands(items, 'zzzzz')).toEqual([])
  })
})
