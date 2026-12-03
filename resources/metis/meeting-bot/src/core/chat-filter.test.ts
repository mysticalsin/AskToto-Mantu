import { describe, expect, it } from 'vitest'
import { ANNOUNCEMENT_LANGS, buildAnnouncement, isMetisBotName, matchesAnnouncement, stripAnnouncements } from './announcement'
import { detectChatObjection } from './chat-filter'
import type { Participant } from './types'

const human = (name = 'Ben Sample'): Participant => ({ id: 'p-ben', name, isHost: false, isBot: false })
const flaggedBot: Participant = { id: 'bot-2', name: 'Métis notes for Ben Sample', isHost: false, isBot: true }
// A provider that does NOT flag the other Métis bot: the filter must still recognise it by name and by text.
const unflaggedBot: Participant = { id: 'bot-2', name: 'Métis notes for Ben Sample', isHost: false, isBot: false }

describe('announcement recognition', () => {
  it.each(ANNOUNCEMENT_LANGS)('recognises the %s template for any host name', (lang) => {
    for (const host of ['Ada Example', 'Ben Sample', "O'Neil & Sons", 'Équipe Zoë']) {
      expect(matchesAnnouncement(buildAnnouncement(lang, host))).toBe(true)
    }
  })

  it('survives case, accents, whitespace and punctuation changes', () => {
    const text = buildAnnouncement('fr', 'Ada Example').toUpperCase().replace(/é/gi, 'e').replace(/ /g, '  ')
    expect(matchesAnnouncement(`\n${text}\n`)).toBe(true)
  })

  it('does not match ordinary chat or the bare phrase', () => {
    expect(matchesAnnouncement('please stop recording')).toBe(false)
    expect(matchesAnnouncement('Métis notes for Ada is a nice feature')).toBe(false)
  })

  it('cuts the announcement out and keeps the words around it', () => {
    const rest = stripAnnouncements(`${buildAnnouncement('en', 'Ada Example')} please stop recording`)
    expect(rest).toBe('please stop recording')
  })

  it('knows Métis bot display names', () => {
    expect(isMetisBotName('Métis NoteTaker')).toBe(true)
    expect(isMetisBotName('Métis notes for Ada Example')).toBe(true)
    expect(isMetisBotName('METIS NOTES FOR  Ada')).toBe(true)
    expect(isMetisBotName('Metis notes pour Ada')).toBe(true)
    expect(isMetisBotName('Ben Sample')).toBe(false)
    expect(isMetisBotName('Notes for Metis')).toBe(false)
  })
})

describe('detectChatObjection', () => {
  const other = buildAnnouncement('en', 'Ben Sample')

  it('ignores any Métis announcement from a flagged bot, any host, any language', () => {
    for (const lang of ANNOUNCEMENT_LANGS) {
      expect(detectChatObjection(flaggedBot, buildAnnouncement(lang, 'Cleo Demo'))).toBeNull()
    }
  })

  it('ignores another bot announcement even when the provider does not flag the bot', () => {
    for (const lang of ANNOUNCEMENT_LANGS) {
      expect(detectChatObjection(unflaggedBot, buildAnnouncement(lang, 'Cleo Demo'))).toBeNull()
    }
  })

  it('ignores an announcement from a sender that already left the roster', () => {
    expect(detectChatObjection(undefined, other)).toBeNull()
  })

  it('a human typing a plain stop wins', () => {
    expect(detectChatObjection(human(), 'please stop recording')).toMatchObject({ lang: 'en' })
    expect(detectChatObjection(human(), "Arrête l'enregistrement")).toMatchObject({ lang: 'fr' })
  })

  it('a human quoting the phrase in a sentence is an objection (recall beats precision)', () => {
    expect(detectChatObjection(human(), 'Did somebody say stop recording?')).toMatchObject({ lang: 'en' })
  })

  it('a human typing exactly the announcement text is considered, so it stops the bot', () => {
    expect(detectChatObjection(human(), other)).toMatchObject({ lang: 'en' })
    expect(detectChatObjection(human('Dee Person'), buildAnnouncement('de', 'Ada Example'))).toMatchObject({ lang: 'de' })
  })

  it('a stop added after an announcement still wins, for a person who left the roster or renamed themselves', () => {
    expect(detectChatObjection(undefined, `${other} stop recording`)).toMatchObject({ lang: 'en' })
    expect(detectChatObjection(unflaggedBot, `${other}\nPlease STOP recording!`)).toMatchObject({ lang: 'en' })
  })

  it('a flagged bot is ignored even for a bare phrase', () => {
    expect(detectChatObjection(flaggedBot, 'stop recording')).toBeNull()
  })

  it('a Métis-named participant that is not flagged and types a bare stop is still an objection', () => {
    expect(detectChatObjection(unflaggedBot, 'stop recording')).toMatchObject({ lang: 'en' })
  })

  it('ordinary chat is not an objection', () => {
    expect(detectChatObjection(human(), 'Can you share the recording link afterwards?')).toBeNull()
    expect(detectChatObjection(undefined, 'hello')).toBeNull()
  })
})
