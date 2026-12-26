import { describe, expect, it } from 'vitest'
import {
  DICTATION_PASTE_APPS_MAX,
  normalizePasteApps,
  pasteInsteadForApp,
  resolveDictationPasteApps
} from './dictation-app-rules'
import { DEFAULT_DICTATION_SETTINGS, DictationSettingsSchema } from './dictation-options'

describe('per-app paste rules', () => {
  it('is empty by default: nothing changes for anyone who never opens the setting', () => {
    expect(DEFAULT_DICTATION_SETTINGS.pasteInApps).toEqual([])
    expect(DictationSettingsSchema.parse({}).pasteInApps).toEqual([])
    expect(resolveDictationPasteApps(undefined)).toEqual([])
    expect(pasteInsteadForApp([], 'com.microsoft.Word')).toBe(false)
  })

  it('normalizes a typed list: trims, drops blanks and control characters, de-duplicates ignoring case, caps it', () => {
    expect(normalizePasteApps(['  Word ', 'word', '', '   ', 'Terminal'])).toEqual(['Word', 'Terminal'])
    expect(normalizePasteApps(['bad\nname', 'ok\u0000x', 'fine'])).toEqual(['fine'])
    expect(normalizePasteApps(['x'.repeat(121), 'y'.repeat(120)])).toEqual(['y'.repeat(120)])
    expect(normalizePasteApps(Array.from({ length: 80 }, (_, i) => `app${i}`))).toHaveLength(DICTATION_PASTE_APPS_MAX)
    expect(normalizePasteApps('not a list')).toEqual([])
    expect(normalizePasteApps([1, null, { a: 1 }, 'Word'])).toEqual(['Word'])
  })

  it('matches a macOS bundle id exactly, or by its last part, ignoring case', () => {
    expect(pasteInsteadForApp(['com.microsoft.Word'], 'com.microsoft.word')).toBe(true)
    expect(pasteInsteadForApp(['Word'], 'com.microsoft.Word')).toBe(true)
    expect(pasteInsteadForApp(['Terminal'], 'com.apple.Terminal')).toBe(true)
  })

  it('matches a Windows process name with or without .exe, ignoring case', () => {
    expect(pasteInsteadForApp(['WINWORD'], 'winword.exe')).toBe(true)
    expect(pasteInsteadForApp(['WINWORD.EXE'], 'WINWORD')).toBe(true)
    expect(pasteInsteadForApp(['WINWORD'], 'win:WINWORD')).toBe(true)
    expect(pasteInsteadForApp(['wt'], 'WindowsTerminal.exe')).toBe(false)
  })

  it('does not match on a partial word or a different app', () => {
    expect(pasteInsteadForApp(['Word'], 'com.example.Password')).toBe(false)
    expect(pasteInsteadForApp(['Word'], 'com.example.Wordle')).toBe(false)
    expect(pasteInsteadForApp(['com.microsoft'], 'com.microsoft.Word')).toBe(false)
    expect(pasteInsteadForApp(['Word'], '')).toBe(false)
  })

  it('reads the stored list through the same normalization', () => {
    expect(resolveDictationPasteApps({ pasteInApps: [' Word ', 'word', 'Excel'] })).toEqual(['Word', 'Excel'])
  })
})
