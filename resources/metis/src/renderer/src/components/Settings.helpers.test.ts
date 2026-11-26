import { describe, it, expect } from 'vitest'
import { serializeAsrCorrections, parseAsrCorrections, sameAsrCorrections, searchSettingsTabs } from './Settings'
import { splitAsrCorrections, suggestedAsrNames } from '../lib/asr-corrections'
import { AsrCorrectionPairSchema, BaseSettingsSchema } from '@shared/ipc'
import { SHOW_BEYOND_MVP } from '../features/settings/mvp-scope'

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
    for (const n of out) expect(AsrCorrectionPairSchema.safeParse({ from: n.toLowerCase(), to: n }).success).toBe(true)
  })
})

/**
 * A setting outside the MVP scope (mvp-scope.ts): search finds it on its tab only while SHOW_BEYOND_MVP is on, and
 * never lands on that tab for it while the setting is hidden.
 */
function expectBeyondMvp(query: string, tab: string): void {
  const ids = searchSettingsTabs(query).map((m) => m.id)
  if (SHOW_BEYOND_MVP) expect(ids, `search "${query}"`).toContain(tab)
  else expect(ids, `search "${query}" (hidden in the MVP)`).not.toContain(tab)
}

describe('searchSettingsTabs — settings search must find real section titles, not just tab labels', () => {
  it('finds the Operator section (Privacy tab) by its exact title', () => {
    expect(searchSettingsTabs('Operator').map((m) => m.id)).toContain('privacy')
    expect(searchSettingsTabs('Operator URL').map((m) => m.id)).toContain('privacy')
  })

  it('finds the "Conversation memory" section (Privacy tab) by its exact title, outside the MVP only', () => {
    expectBeyondMvp('Conversation memory', 'privacy')
  })

  it('finds Conversation memory by its follow-up-question toggle wording too, outside the MVP only', () => {
    expectBeyondMvp('follow-up', 'privacy')
    expectBeyondMvp('memory', 'privacy')
  })

  it('finds the "CLI Integration" section (AI tab) by its exact title', () => {
    expect(searchSettingsTabs('CLI Integration').map((m) => m.id)).toContain('ai')
  })

  it('is case- and diacritic-insensitive, and empty for no match', () => {
    expect(searchSettingsTabs('RECORDING CONSENT').map((m) => m.id)).toContain('privacy')
    expect(searchSettingsTabs('metis').map((m) => m.id)).toContain('about') // "why métis" keyword
    expect(searchSettingsTabs('')).toEqual([])
    expect(searchSettingsTabs('zzz-not-a-real-setting')).toEqual([])
  })

  it('finds the Teams chat notice under Calendar', () => {
    expect(searchSettingsTabs('teams chat').map((m) => m.id)).toContain('calendar')
    expect(searchSettingsTabs('tell participants').map((m) => m.id)).toContain('calendar')
  })

  // MQA-131: caught by driving the real app — a `<Section title="…">` added without its title landing
  // in the owning tab's `keywords` is invisible to settings search (the INVARIANT documented above
  // TABS). Both task-manager connectors and the resilience card shipped that way.
  it('MQA-131: finds every connector section on the Intelligence tab by its exact title, outside the MVP only', () => {
    for (const title of ['Polo Pre-Sales', 'Plane', 'ClickUp']) expectBeyondMvp(title, 'intelligence')
  })

  it('Wave 5: Speech / Brain labels and consolidation search; routing mode is no longer a setting', () => {
    expect(searchSettingsTabs('Speech').map((m) => m.id)).toContain('audio')
    expectBeyondMvp('Brain', 'intelligence')
    expect(searchSettingsTabs('routing mode').map((m) => m.id)).not.toContain('ai')
    expectBeyondMvp('Brain consolidation', 'intelligence')
    expectBeyondMvp('batch index', 'intelligence')
  })

  it('V06: Voice actions is found on the Speech tab by its title and its words, outside the MVP only', () => {
    for (const query of [
      'Voice actions',
      'hold to talk',
      'talk shortcut',
      'Hey Métis',
      'hey metis',
      'wake word',
      'dictation'
    ]) {
      expectBeyondMvp(query, 'audio')
    }
  })

  it('MQA-131: finds "Backups & limits" (AI tab) and the hedge toggle that lives inside it', () => {
    expect(searchSettingsTabs('Backups & limits').map((m) => m.id)).toContain('ai')
    expect(searchSettingsTabs('Race a backup provider').map((m) => m.id)).toContain('ai')
  })

  it('finds the default NVIDIA NIM provider by name', () => {
    expect(searchSettingsTabs('NVIDIA').map((m) => m.id)).toContain('ai')
  })

  it('finds the Identity tab by member pass, serial, and license', () => {
    expect(searchSettingsTabs('Identity').map((m) => m.id)).toContain('profile')
    expectBeyondMvp('member pass', 'profile')
    expectBeyondMvp('serial', 'profile')
    expectBeyondMvp('About you', 'profile')
    expect(searchSettingsTabs('License').map((m) => m.id)).toContain('profile')
  })
})
