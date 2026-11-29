import { describe, it, expect } from 'vitest'
import { serializeAsrCorrections, parseAsrCorrections, sameAsrCorrections, searchSettingsTabs } from './Settings'
import { splitAsrCorrections, suggestedAsrNames, vocabSuggestionEmptyCopy } from '../lib/asr-corrections'
import { AsrCorrectionPairSchema, BaseSettingsSchema } from '@shared/ipc'

describe('vocabulary-corrections helpers', () => {
  it('serializes one "heard => correct" line per correction, in order', () => {
    expect(
      serializeAsrCorrections([
        { from: 'Mantoo', to: 'Mantu' },
        { from: 'Bizioux', to: 'Bisiou' }
      ])
    ).toBe('Mantoo => Mantu\nBizioux => Bisiou')
    expect(serializeAsrCorrections([])).toBe('')
  })

  it('round-trips serialize → parse', () => {
    const items = [
      { from: 'Acme Corp', to: 'Acme' },
      { from: 'L Oreal', to: 'L’Oréal' }
    ]
    expect(parseAsrCorrections(serializeAsrCorrections(items))).toEqual(items)
  })

  it('parse tolerates in-progress edits (blank lines, lines with no "=>" yet, empty "from")', () => {
    // This is the crux of the fix: typing Enter (a trailing blank line) or a half-typed line must not
    // corrupt the committed set — those lines are simply "not a correction yet" and are dropped.
    expect(parseAsrCorrections('a => b\n\nnotyet\n => c\nx => y')).toEqual([
      { from: 'a', to: 'b' },
      { from: 'x', to: 'y' }
    ])
    expect(parseAsrCorrections('a => b\n')).toEqual([{ from: 'a', to: 'b' }]) // trailing newline mid-typing
    expect(parseAsrCorrections('   =>   ')).toEqual([]) // whitespace-only from → not a correction
  })

  it('parse trims and allows an empty replacement (delete a word)', () => {
    expect(parseAsrCorrections('  uh  =>  ')).toEqual([{ from: 'uh', to: '' }])
  })

  it('parse caps at 100 corrections', () => {
    const raw = Array.from({ length: 150 }, (_, i) => `f${i} => t${i}`).join('\n')
    expect(parseAsrCorrections(raw)).toHaveLength(100)
  })

  it('sameAsrCorrections is value-equal and order-sensitive', () => {
    const a = [
      { from: 'a', to: 'b' },
      { from: 'c', to: 'd' }
    ]
    expect(
      sameAsrCorrections(a, [
        { from: 'a', to: 'b' },
        { from: 'c', to: 'd' }
      ])
    ).toBe(true)
    expect(
      sameAsrCorrections(a, [
        { from: 'c', to: 'd' },
        { from: 'a', to: 'b' }
      ])
    ).toBe(false) // order matters
    expect(sameAsrCorrections(a, [{ from: 'a', to: 'b' }])).toBe(false)
  })

  it('parse drops a pair over 80 characters on either side so the saved list always passes the settings schema', () => {
    const raw = ['acme => Acme', `${'x'.repeat(81)} => y`, `a => ${'y'.repeat(81)}`].join('\n')
    expect(parseAsrCorrections(raw)).toEqual([{ from: 'acme', to: 'Acme' }])
    expect(BaseSettingsSchema.shape.asrCorrections.safeParse(parseAsrCorrections(raw)).success).toBe(true)
    // Boundary: 80 on a side is the schema's own limit and is kept.
    expect(parseAsrCorrections(`${'x'.repeat(80)} => y\na => ${'y'.repeat(80)}`)).toHaveLength(2)
  })

  it('names the refused lines by the number the user sees in the textarea', () => {
    const raw = ['acme => Acme', '', `${'x'.repeat(81)} => y`, 'b => c', `q => ${'z'.repeat(90)}`, 'notyet'].join('\n')
    expect(splitAsrCorrections(raw)).toEqual({
      kept: [
        { from: 'acme', to: 'Acme' },
        { from: 'b', to: 'c' }
      ],
      overLong: [3, 5]
    })
  })

  it('suggests only names that fit a correction pair, so every chip can be saved', () => {
    const long = 'A'.repeat(81)
    const edge = 'B'.repeat(80)
    const names = ['Acme', long, edge, 'Mantu']
    const out = suggestedAsrNames(names, [{ from: 'mantu', to: 'Mantu' }])
    expect(out).toEqual(['Acme', edge])
    expect(vocabSuggestionEmptyCopy(0)).toBe('No meeting names to suggest.')
    expect(vocabSuggestionEmptyCopy(2)).toBe('No new names to suggest from your meetings.')
    for (const n of out) expect(AsrCorrectionPairSchema.safeParse({ from: n.toLowerCase(), to: n }).success).toBe(true)
  })
})

describe('searchSettingsTabs — settings search must find real section titles, not just tab labels', () => {
  it('finds the Operator section (Privacy tab) by its exact title', () => {
    expect(searchSettingsTabs('Operator').map((m) => m.id)).toContain('privacy')
    expect(searchSettingsTabs('Operator URL').map((m) => m.id)).toContain('privacy')
  })

  it('finds the "Conversation memory" section (Privacy tab) by its exact title', () => {
    const matches = searchSettingsTabs('Conversation memory')
    expect(matches.map((m) => m.id)).toContain('privacy')
  })

  it('finds Conversation memory by its follow-up-question toggle wording too', () => {
    expect(searchSettingsTabs('follow-up').map((m) => m.id)).toContain('privacy')
    expect(searchSettingsTabs('memory').map((m) => m.id)).toContain('privacy')
  })

  it('finds the "CLI Integration" section (AI tab) by its exact title', () => {
    expect(searchSettingsTabs('CLI Integration').map((m) => m.id)).toContain('ai')
  })

  it('is case- and diacritic-insensitive, and empty for no match', () => {
    expect(searchSettingsTabs('CONVERSATION MEMORY').map((m) => m.id)).toContain('privacy')
    expect(searchSettingsTabs('metis').map((m) => m.id)).toContain('about') // "why métis" keyword
    expect(searchSettingsTabs('')).toEqual([])
    expect(searchSettingsTabs('zzz-not-a-real-setting')).toEqual([])
  })

  // MQA-131: caught by driving the real app — a `<Section title="…">` added without its title landing
  // in the owning tab's `keywords` is invisible to settings search (the INVARIANT documented above
  // TABS). Both task-manager connectors and the resilience card shipped that way.
  it('MQA-131: finds every connector section on the Intelligence tab by its exact title', () => {
    for (const title of ['Polo Pre-Sales', 'Plane', 'ClickUp']) {
      expect(
        searchSettingsTabs(title).map((m) => m.id),
        `search "${title}"`
      ).toContain('intelligence')
    }
  })

  it('Wave 5: Speech / Brain labels and consolidation search; routing mode is no longer a setting', () => {
    expect(searchSettingsTabs('Speech').map((m) => m.id)).toContain('audio')
    expect(searchSettingsTabs('Brain').map((m) => m.id)).toContain('intelligence')
    expect(searchSettingsTabs('routing mode').map((m) => m.id)).not.toContain('ai')
    expect(searchSettingsTabs('Brain consolidation').map((m) => m.id)).toContain('intelligence')
    expect(searchSettingsTabs('batch index').map((m) => m.id)).toContain('intelligence')
  })

  it('V06: Voice actions is found on the Speech tab by its title and by the words people use for it', () => {
    for (const query of ['Voice actions', 'hold to talk', 'talk shortcut', 'dictation']) {
      expect(
        searchSettingsTabs(query).map((m) => m.id),
        `search "${query}"`
      ).toContain('audio')
    }
    for (const query of ['Hey Métis', 'hey metis', 'wake word', 'test dictation', 'when métis speaks up']) {
      expect(
        searchSettingsTabs(query).map((m) => m.id),
        `search "${query}"`
      ).not.toContain('audio')
    }
  })

  it('MQA-131: finds "Backups & limits" on the AI tab', () => {
    expect(searchSettingsTabs('Backups & limits').map((m) => m.id)).toContain('ai')
    expect(searchSettingsTabs('Failover order')).toEqual([])
    expect(searchSettingsTabs('Race a backup provider').map((m) => m.id)).not.toContain('ai')
  })

  it('does not promise NVIDIA when that name is not on the page', () => {
    expect(searchSettingsTabs('NVIDIA')).toEqual([])
    expect(searchSettingsTabs('nim')).toEqual([])
  })

  it('finds the Identity tab by member pass, serial, and license', () => {
    expect(searchSettingsTabs('Identity').map((m) => m.id)).toContain('profile')
    expect(searchSettingsTabs('member pass').map((m) => m.id)).toContain('profile')
    expect(searchSettingsTabs('serial').map((m) => m.id)).toContain('profile')
    expect(searchSettingsTabs('About you').map((m) => m.id)).toContain('profile')
    expect(searchSettingsTabs('License').map((m) => m.id)).toContain('profile')
  })
})
