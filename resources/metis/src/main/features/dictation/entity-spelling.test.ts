import { describe, expect, it } from 'vitest'
import { applyLearnedCasing, repairScreenNameSpelling, soundKey } from './entity-spelling'

describe('entity-spelling (V5): repairScreenNameSpelling', () => {
  it('computes phonetic sound keys across diacritics and consonant equivalences', () => {
    expect(soundKey('Stéphane')).toBe(soundKey('Stefane'))
    expect(soundKey('Nick')).toBe(soundKey('Nik'))
    expect(soundKey('Chloe')).toBe(soundKey('Khloe'))
    expect(soundKey('Steven')).toBe(soundKey('Stephen'))
    expect(soundKey('Quentin')).toBe(soundKey('Kwentin'))
    expect(soundKey('Zoe')).toBe(soundKey('Soe'))
  })

  it('repairs close and extended phonetic name variants (Sean/Shawn, Geoff/Jeff, Chloe/Khloe, Kylie/Kailee)', () => {
    expect(repairScreenNameSpelling('Ask Sean to review it.', ['Shawn Miller'])).toBe('Ask Shawn to review it.')
    expect(repairScreenNameSpelling('Ask Geoff to join.', ['Jeff Martin'])).toBe('Ask Jeff to join.')
    expect(repairScreenNameSpelling('Send Chloe the deck.', ['Khloe Laurent'])).toBe('Send Khloe the deck.')
    expect(repairScreenNameSpelling('Ping Kylie about Q4.', ['Kailee Brooks'])).toBe('Ping Kailee about Q4.')
    expect(repairScreenNameSpelling('Ask Stephane to sign.', ['Stéphane Moreau'])).toBe('Ask Stéphane to sign.')
    expect(repairScreenNameSpelling('Ask Nick Patel about it.', ['Nik Patel'])).toBe('Ask Nik Patel about it.')
  })

  it('enforces crowded-screen gate (>6 people), single unambiguous match, surname consistency, and 12-replacement cap', () => {
    // Crowded-screen gate: 7 visible people disables repair
    const sevenPeople = [
      'Nik Patel',
      'Khloe Laurent',
      'Shawn Miller',
      'Jeff Martin',
      'Kailee Brooks',
      'Stéphane Moreau',
      'Sara Chen'
    ]
    expect(repairScreenNameSpelling('Ask Nick about it.', sevenPeople)).toBe('Ask Nick about it.')
    // 6 people is allowed
    expect(repairScreenNameSpelling('Ask Nick about it.', sevenPeople.slice(0, 6))).toBe('Ask Nik about it.')

    // Ambiguous match between Sean and Shawn stays untouched
    expect(repairScreenNameSpelling('Ask Shon about it.', ['Sean Miller', 'Shawn Davis'])).toBe(
      'Ask Shon about it.'
    )

    // Surname consistency check: "Nick Johnson" never becomes "Nik Johnson" from "Nik Patel"
    expect(repairScreenNameSpelling('Ask Nick Johnson about it.', ['Nik Patel'])).toBe(
      'Ask Nick Johnson about it.'
    )
    expect(repairScreenNameSpelling('Ask Nick about it.', ['Nik Patel'])).toBe('Ask Nik about it.')

    // Common English words are not turned into names
    expect(repairScreenNameSpelling('Seen the update today.', ['Sean Miller'])).toBe('Seen the update today.')

    // Max 12 replacements cap
    const repeated = Array.from({ length: 15 }, () => 'Nick').join(' ')
    const repaired = repairScreenNameSpelling(repeated, ['Nik Patel']).split(' ')
    expect(repaired.filter((w) => w === 'Nik')).toHaveLength(12)
    expect(repaired.filter((w) => w === 'Nick')).toHaveLength(3)
  })
})

describe('entity-spelling (V5): applyLearnedCasing', () => {
  it('restores learned casing longest-key-first across word boundaries', () => {
    const terms = ['iOS', 'ExCom', 'GraphQL', 'Mantu', 'Mantu Group', 'Métis']
    expect(
      applyLearnedCasing('We ship ios and graphql inside metis for excom at mantu group and mantu.', terms)
    ).toBe('We ship iOS and GraphQL inside Métis for ExCom at Mantu Group and Mantu.')
  })

  it('skips domains, emails, URLs, and @handles', () => {
    const terms = ['iOS', 'ExCom', 'GraphQL', 'Mantu', 'Métis']
    const text =
      'Visit https://graphql.org/docs or mantu.com, email dev@mantu.com, or ping @excom and @ios_team on graphql.'
    expect(applyLearnedCasing(text, terms)).toBe(
      'Visit https://graphql.org/docs or mantu.com, email dev@mantu.com, or ping @excom and @ios_team on GraphQL.'
    )
  })

  it('never lowercases sentence-initial capitalized words', () => {
    expect(applyLearnedCasing('Npm runs scripts. We use npm daily.', ['npm'])).toBe(
      'Npm runs scripts. We use npm daily.'
    )
    expect(applyLearnedCasing('Ios ships today. Use ios now.', ['iOS'])).toBe(
      'Ios ships today. Use iOS now.'
    )
    expect(applyLearnedCasing('Excom meets today.', ['ExCom'])).toBe('ExCom meets today.')
  })
})
