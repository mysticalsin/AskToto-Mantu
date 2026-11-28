import { describe, expect, it } from 'vitest'
import {
  ANNOUNCEMENT_LANGS,
  botDisplayName,
  buildAnnouncement,
  normalizeLang,
  sanitizeHostName
} from './announcement'
import { detectObjection } from './objection'

describe('announcement', () => {
  it('builds the default English text with the host name twice', () => {
    const t = buildAnnouncement('en', 'Ada Example')
    expect(t.startsWith('Métis notes for Ada Example is recording')).toBe(true)
    expect(t).toContain('quality assurance')
    expect(t).toContain('do not consent')
    expect(t).toContain("type 'stop recording'")
  })

  const STOP: Record<string, string> = {
    en: 'stop recording',
    fr: "arrête l'enregistrement",
    pt: 'pare de gravar',
    es: 'deja de grabar',
    de: 'Aufnahme stoppen'
  }
  for (const lang of ANNOUNCEMENT_LANGS) {
    it(`${lang}: the stop instruction it gives is one the detector honours`, () => {
      const t = buildAnnouncement(lang, 'Ada Example')
      expect(t).toContain('Ada Example')
      expect(t.toLowerCase()).toContain(STOP[lang].toLowerCase())
      expect(detectObjection(STOP[lang])?.lang).toBe(lang)
    })
  }

  it('is localised: the languages differ', () => {
    const all = new Set(ANNOUNCEMENT_LANGS.map((l) => buildAnnouncement(l, 'X')))
    expect(all.size).toBe(ANNOUNCEMENT_LANGS.length)
  })

  it('falls back to English for unknown or missing languages and accepts locale tags', () => {
    expect(normalizeLang('xx')).toBe('en')
    expect(normalizeLang(undefined)).toBe('en')
    expect(normalizeLang('pt-BR')).toBe('pt')
    expect(normalizeLang('DE_de')).toBe('de')
  })

  it('inserts hostile host names safely', () => {
    expect(sanitizeHostName('$& $1 $`')).not.toContain('`')
    expect(buildAnnouncement('en', '$& and $1')).toContain('$& and $1 is recording')
    expect(sanitizeHostName('@everyone <b>hi</b>')).toBe('everyone bhi/b')
    expect(sanitizeHostName('Ada\n\r\tExample\u202e')).toBe('Ada Example')
    expect(sanitizeHostName('see https://evil.example/x?p=1 now')).toBe('see now')
    expect(sanitizeHostName('   ')).toBe('the organiser')
    expect(Array.from(sanitizeHostName('é'.repeat(200))).length).toBe(60)
  })

  it('names the bot after the host', () => {
    expect(botDisplayName('Ada Example')).toBe('Métis notes for Ada Example')
  })
})
