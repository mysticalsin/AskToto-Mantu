import { describe, expect, it } from 'vitest'
import { extractAddressHandoffNames, extractSelfIntroName, resolveClusterDisplayNames } from './speaker-name-resolver'

describe('Multi-signal real speaker name resolver', () => {
  it('extracts EN, FR, and ES self-introductions accurately without false positives on common words', () => {
    expect(extractSelfIntroName("Hi everyone, I'm Sarah Chen from engineering.")).toBe('Sarah Chen')
    expect(extractSelfIntroName('Bonjour, je suis Marc Dubois.')).toBe('Marc Dubois')
    expect(extractSelfIntroName("Salut à tous, je m'appelle Sophie.")).toBe('Sophie')
    expect(extractSelfIntroName('Hola, soy Carlos.')).toBe('Carlos')
    // Must not misidentify common adjectives/fillers as names
    expect(extractSelfIntroName("Hi everyone, I'm good thanks.")).toBeNull()
    expect(extractSelfIntroName("Hello, I'm ready to start.")).toBeNull()
  })

  it('extracts direct-address handoff names in English and French', () => {
    expect(extractAddressHandoffNames('Thanks Marc, over to you.')).toContain('Marc')
    expect(extractAddressHandoffNames('Merci Sophie, à toi.')).toContain('Sophie')
    expect(extractAddressHandoffNames('David, can you walk us through Q4?')).toContain('David')
  })

  it.each([
    'Bonjour, notre équipe se réunit lundi.',
    'Bonjour Notre équipe se réunit lundi.',
    'Bonjour, alors on commence.',
    'Bonjour, voici le plan.',
    'Bonjour, c’est notre plan.',
    'Hello, our team meets on Monday.',
    'Hi, my question is about the plan.',
    'Hi, quick update.',
    'Hey, what about the budget?',
    'Hola, nuestro equipo se reúne.',
    'Hola, entonces empezamos.',
    'Gracias, ahora el plan.',
    'Olá, nosso time se reúne.',
    'Olá, então vamos começar.',
    'Obrigado, agora o plano.'
  ])('takes no name from the ordinary word after a greeting: %s', (text) => {
    expect(extractAddressHandoffNames(text)).toEqual([])
    expect(extractSelfIntroName(text)).toBeNull()
  })

  it('keeps Elle as a name and leaves the pronoun alone', () => {
    expect(extractAddressHandoffNames('Thanks, Elle, over to you.')).toEqual(['Elle'])
    expect(extractAddressHandoffNames('Bonjour, elle arrive bientôt.')).toEqual([])
  })

  it('keeps the name before a lowercase question', () => {
    expect(extractAddressHandoffNames('hey sarah what do you think')).toEqual(['Sarah'])
  })

  it('fuses screen OCR, self-intro, address handoff, calendar expansion, and N-1 elimination cleanly', () => {
    const t0 = 1_700_000_000_000
    const res = resolveClusterDisplayNames({
      operatorName: 'Tony Walteur',
      callMatched: true,
      attendees: ['Sarah Chen', 'Marc Dubois', 'David Moreau'],
      knownBindings: new Map([['Speaker 1', 'Sarah Chen']]),
      turns: [
        { speaker: 'you', text: 'Hey everyone, let us kick off. Thanks Marc, over to you.', t: t0 },
        { speaker: 'them', name: 'Speaker 2', text: 'Sure, here is the Q4 pipeline update.', t: t0 + 4_000 },
        { speaker: 'them', name: 'Speaker 1', text: 'Adding one detail on the enterprise rollout.', t: t0 + 12_000 },
        // Speaker 3 never states their name, but 2 of 3 calendar attendees are already locked -> N-1 elimination!
        { speaker: 'them', name: 'Speaker 3', text: 'The security audit passed this morning.', t: t0 + 20_000 }
      ]
    })

    expect(res.mapping.get('Speaker 1')).toBe('Sarah Chen')
    expect(res.sources.get('Speaker 1')).toBe('screen-ocr')
    expect(res.mapping.get('Speaker 2')).toBe('Marc Dubois')
    expect(res.sources.get('Speaker 2')).toBe('address-clue')
    expect(res.mapping.get('Speaker 3')).toBe('David Moreau')
    expect(res.sources.get('Speaker 3')).toBe('calendar-elimination')
  })

  it('resolves self-intro on imported audio even without any calendar attendees', () => {
    const t0 = 1_700_000_000_000
    const res = resolveClusterDisplayNames({
      turns: [
        { speaker: 'unknown', name: 'Speaker 1', text: "Hi, I'm Alice.", t: t0 },
        {
          speaker: 'unknown',
          name: 'Speaker 2',
          text: 'Thanks Alice, nice to meet you. My name is Bob speaking from Paris.',
          t: t0 + 5_000
        }
      ]
    })
    expect(res.mapping.get('Speaker 1')).toBe('Alice')
    expect(res.mapping.get('Speaker 2')).toBe('Bob')
  })

  it('prevents two different clusters from colliding onto the same person and never assigns operator name', () => {
    const t0 = 1_700_000_000_000
    const res = resolveClusterDisplayNames({
      operatorName: 'Tony Walteur',
      callMatched: true,
      attendees: ['Sarah Chen', 'Marc Dubois'],
      knownBindings: new Map([['Speaker 1', 'Sarah Chen']]),
      turns: [
        { speaker: 'them', name: 'Speaker 1', text: 'Hello.', t: t0 },
        // Even if someone says "Thanks Tony" before Speaker 2 speaks, Tony is the operator -> ignored!
        { speaker: 'them', name: 'Speaker 1', text: 'Thanks Tony, great point.', t: t0 + 2_000 },
        { speaker: 'them', name: 'Speaker 2', text: 'Indeed.', t: t0 + 4_000 }
      ]
    })
    expect(res.mapping.get('Speaker 1')).toBe('Sarah Chen')
    // Speaker 2 deduced as Marc Dubois via N-1 elimination, NEVER Tony!
    expect(res.mapping.get('Speaker 2')).toBe('Marc Dubois')
  })

  it('resolves real-world ASR phonetic first-name drift (Mark -> Marc Laurent) against calendar roster', () => {
    const t0 = 1_700_000_000_000
    const res = resolveClusterDisplayNames({
      callMatched: true,
      attendees: ['Claire Martin', 'Marc Laurent', 'Nicolas Dupont'],
      turns: [
        { speaker: 'them', name: 'Speaker 1', text: "Hello everyone I'm Clare welcome to the review.", t: t0 },
        { speaker: 'them', name: 'Speaker 2', text: "Hi everyone I'm Mark leading infrastructure.", t: t0 + 5_000 },
        { speaker: 'them', name: 'Speaker 3', text: 'Confirmed, I will send the matrix.', t: t0 + 10_000 }
      ]
    })
    expect(res.mapping.get('Speaker 1')).toBe('Claire Martin')
    expect(res.mapping.get('Speaker 2')).toBe('Marc Laurent')
    expect(res.mapping.get('Speaker 3')).toBe('Nicolas Dupont')
  })
})
