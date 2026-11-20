import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from './ipc'
import type { TranscriptLine } from './ipc'
import { applySpeakerNames, clusterNamePairsFromAlignment, type VttEntry } from './transcript-align'
import { TRANSCRIPT_LINE_KEYS, TranscriptLineSchema } from './transcript-line'

/**
 * Tony's rule, owned by this verifier file: a name auto-confirms only when two independent clues
 * agree. A Teams display name and an address such as "Hi Tony" are the two clues. The address counts
 * only from a different speaker, on an adjacent turn (at most 2 turns and 20 seconds), when the
 * addressed person speaks next. One clue stays a suggestion. The oracle below is the spec, not a
 * copy of the implementation.
 */

const T0 = 1_700_000_000_000
const ROADMAP = "Let's lock the Q3 roadmap today"

const line = (speaker: TranscriptLine['speaker'], text: string, secondsIn = 10, name?: string): TranscriptLine => ({
  speaker,
  text,
  t: T0 + secondsIn * 1000,
  ...(name ? { name } : {})
})

const entry = (name: string, text: string, secondsIn = 10): VttEntry => ({
  name,
  text,
  tSec: T0 / 1000 + secondsIn
})

const NOT_A_NAME = new Set(['there', 'everyone', 'all', 'team', 'folks', 'guys', 'you', 'friend', 'friends'])

/** Spec oracle: the addressed token, or null when the words are not an in-conversation name clue. */
function addressedToken(phrase: string): string | null {
  const match = phrase.match(/(?:^|[\s.!?])(?:hi|hey|hello)\b[,!]?\s+([\p{L}][\p{L}'-]*)/iu)
  const token = match?.[1]?.trim() ?? ''
  if (token.length < 2) return null
  if (NOT_A_NAME.has(token.toLowerCase())) return null
  return token
}

/** Full given name (the first display-name word), or that word when it is the whole name. A later word is not agreement. */
function cluesAgree(teamsName: string, token: string | null): boolean {
  if (!token) return false
  const parts = teamsName.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return false
  return token.trim().toLowerCase() === parts[0]
}

const TEAMS_NAMES = ['Tony', 'Tony Almeida', 'Ada Lovelace'] as const
const ADDRESS_PHRASES = [
  '',
  'Hi Tony',
  'hi tony',
  'Hey Ada',
  'Hello everyone',
  'Hi T',
  'Thanks. Hi Tony, welcome'
] as const

describe('two independent clues confirm a speaker name', () => {
  it('keeps speaker naming on by default', () => {
    expect(DEFAULT_SETTINGS.speakerId.enabled).toBe(true)
  })

  it('property: confirmation happens only when a Teams clue and an independent address agree', () => {
    for (const teamsName of TEAMS_NAMES) {
      for (const phrase of ADDRESS_PHRASES) {
        const token = addressedToken(phrase)
        const text = phrase ? `${phrase} ${ROADMAP}` : ROADMAP
        const before = line('them', text, 12, 'Speaker 1')
        const agreed = cluesAgree(teamsName, token)
        const label = `${teamsName} / ${phrase || '(no address)'}`

        const named = applySpeakerNames([before], [entry(teamsName, ROADMAP, 12)])
        expect(named.lines[0].name, label).toBe(teamsName)
        expect(named.lines[0].nameState, label).toBe('suggestion')
        expect(named.lines[0].speaker).toBe('them')
        expect(clusterNamePairsFromAlignment([before], named.lines), label).toEqual([])

        const greetingOnly = applySpeakerNames([line('them', text)], [])
        expect(greetingOnly.lines[0].name).toBeUndefined()
        expect(greetingOnly.lines[0].nameState).toBeUndefined()
        expect(greetingOnly.named).toBe(0)

        const pair = [
          line('them', phrase || 'Good morning', 10, 'Speaker 2'),
          line('them', ROADMAP, 12, 'Speaker 1')
        ]
        const independent = applySpeakerNames(pair, [entry(teamsName, ROADMAP, 12)])
        expect(independent.lines[0].name, label).toBe('Speaker 2')
        expect(independent.lines[0].nameState, label).toBeUndefined()
        expect(independent.lines[1].name, label).toBe(teamsName)
        expect(independent.lines[1].nameState, label).toBe(agreed ? 'confirmed' : 'suggestion')
        expect(independent.lines[1].speaker).toBe('them')
        expect(clusterNamePairsFromAlignment(pair, independent.lines), label).toEqual(
          agreed ? [{ clusterLabel: 'Speaker 1', name: teamsName }] : []
        )
      }
    }
  })

  it('boundary: one Teams cue is a suggestion, including repeated cues of the same kind', () => {
    const only = applySpeakerNames([line('them', ROADMAP)], [entry('Tony', ROADMAP)])
    expect(only.lines[0].name).toBe('Tony')
    expect(only.lines[0].nameState).toBe('suggestion')
    expect(only.named).toBe(1)

    const repeated = applySpeakerNames(
      [line('them', ROADMAP, 10, 'Speaker 1')],
      [entry('Tony', ROADMAP, 9), entry('Tony', "Let's lock the Q3 roadmap", 11)]
    )
    expect(repeated.lines[0].name).toBe('Tony')
    expect(repeated.lines[0].nameState).toBe('suggestion')
    expect(clusterNamePairsFromAlignment([line('them', ROADMAP, 10, 'Speaker 1')], repeated.lines)).toEqual([])
  })

  it('boundary: an address on another line confirms only when that speaker addresses the next turn', () => {
    const greeter = line('them', 'Hi Tony, welcome in today', 2, 'Speaker 2')
    const speaker = line('them', ROADMAP, 12, 'Speaker 1')
    const out = applySpeakerNames([greeter, speaker], [entry('Tony Almeida', ROADMAP, 12)])
    expect(out.lines[0].name).toBe('Speaker 2')
    expect(out.lines[0].nameState).toBeUndefined()
    expect(out.lines[1]).toMatchObject({ name: 'Tony Almeida', nameState: 'confirmed', speaker: 'them' })
    expect(clusterNamePairsFromAlignment([greeter, speaker], out.lines)).toEqual([
      { clusterLabel: 'Speaker 1', name: 'Tony Almeida' }
    ])

    const spokenByTheMatch = line('them', `Hi Tony, welcome in today ${ROADMAP}`, 12, 'Speaker 1')
    const forged = applySpeakerNames([spokenByTheMatch], [entry('Tony Almeida', ROADMAP, 12)])
    expect(forged.lines[0].name).toBe('Tony Almeida')
    expect(forged.lines[0].nameState).toBe('suggestion')
    expect(clusterNamePairsFromAlignment([spokenByTheMatch], forged.lines)).toEqual([])
  })

  it('boundary: a greeting that names someone else does not confirm the Teams name', () => {
    const before = line('them', `Hi Ada ${ROADMAP}`, 10, 'Speaker 1')
    const out = applySpeakerNames([before], [entry('Tony', ROADMAP)])
    expect(out.lines[0].name).toBe('Tony')
    expect(out.lines[0].nameState).toBe('suggestion')
    expect(clusterNamePairsFromAlignment([before], out.lines)).toEqual([])
  })

  it('boundary: generic greetings and a one-letter token are not a second clue', () => {
    for (const phrase of ['Hi everyone', 'Hey there', 'Hello all', 'Hi T', 'Hi']) {
      const out = applySpeakerNames([line('them', `${phrase} ${ROADMAP}`)], [entry('Tony', ROADMAP)])
      expect(out.lines[0].nameState, phrase).toBe('suggestion')
    }
  })

  it('boundary: Hello Tony! and Hi, Tony agree with Tony, including case', () => {
    for (const phrase of ['Hello Tony!', 'Hi, Tony', 'HEY TONY']) {
      const out = applySpeakerNames(
        [line('them', phrase, 10, 'Speaker 2'), line('them', ROADMAP, 12, 'Speaker 1')],
        [entry('tony', ROADMAP, 12)]
      )
      expect(out.lines[1].nameState, phrase).toBe('confirmed')
      expect(out.lines[1].name, phrase).toBe('tony')
      expect(out.lines[0].name, phrase).toBe('Speaker 2')
    }
  })

  it('boundary: an apostrophe in the addressed name can confirm that token', () => {
    const out = applySpeakerNames(
      [line('them', "Hi O'Neil", 10, 'Speaker 2'), line('them', ROADMAP, 12, 'Speaker 1')],
      [entry("O'Neil", ROADMAP, 12)]
    )
    expect(out.lines[1].nameState).toBe('confirmed')
    expect(out.lines[1].name).toBe("O'Neil")
    expect(out.lines[0].name).toBe('Speaker 2')
  })

  it('boundary: competing Teams names still abstain, even when one of them was addressed', () => {
    const lines = [line('them', `Hi Tony ${ROADMAP}`)]
    const entries = [entry('Tony', ROADMAP, 9), entry('Ada', ROADMAP, 11)]
    expect(applySpeakerNames(lines, entries)).toEqual({ lines, named: 0 })
  })

  it('attributes local-mic audio to the operator even when Teams and a greeting name someone else', () => {
    const lines = [line('you', `Hi Tony ${ROADMAP}`)]
    const out = applySpeakerNames(lines, [entry('Tony', ROADMAP)], { operatorName: 'Ada' })
    expect(out.named).toBe(1)
    expect(out.lines[0].speaker).toBe('you')
    expect(out.lines[0].name).toBe('Ada')
    expect(out.lines[0].nameState).toBeUndefined()
  })

  it('does not invent an operator name when setup left it blank', () => {
    const lines = [line('you', ROADMAP)]
    const out = applySpeakerNames(lines, [], { operatorName: '   ' })
    expect(out).toEqual({ lines, named: 0 })
  })

  it('persists suggestion, confirmed, and a user correction, and nothing else', () => {
    expect(TRANSCRIPT_LINE_KEYS.has('nameState')).toBe(true)
    const confirmed = TranscriptLineSchema.parse({
      speaker: 'them',
      text: ROADMAP,
      t: 1,
      name: 'Tony',
      nameState: 'confirmed'
    })
    expect(confirmed.nameState).toBe('confirmed')
    const suggestion = TranscriptLineSchema.parse({
      speaker: 'them',
      text: ROADMAP,
      t: 1,
      name: 'Tony',
      nameState: 'suggestion'
    })
    expect(suggestion.nameState).toBe('suggestion')
    const corrected = TranscriptLineSchema.parse({
      speaker: 'them',
      text: ROADMAP,
      t: 1,
      name: 'Ada Lovelace',
      nameState: 'corrected-by-user'
    })
    expect(corrected.nameState).toBe('corrected-by-user')
    expect(TranscriptLineSchema.safeParse({ speaker: 'them', text: 'x', t: 1, nameState: 'locked' }).success).toBe(
      false
    )
  })

  it('a self-greeting does not confirm the speaker who said it', () => {
    const before = line('them', `Hi Tony Almeida ${ROADMAP}`, 12, 'Speaker 1')
    const out = applySpeakerNames([before], [entry('Tony Almeida', ROADMAP, 12)])
    expect(out.lines[0].name).toBe('Tony Almeida')
    expect(out.lines[0].nameState).toBe('suggestion')
    expect(clusterNamePairsFromAlignment([before], out.lines)).toEqual([])
  })

  it('a far-away greeting does not confirm', () => {
    const greeter = line('them', 'Hi Tony Almeida', 0, 'Speaker 2')
    const speaker = line('them', ROADMAP, 45, 'Speaker 1')
    const out = applySpeakerNames([greeter, speaker], [entry('Tony Almeida', ROADMAP, 45)])
    expect(out.lines[1].name).toBe('Tony Almeida')
    expect(out.lines[1].nameState).toBe('suggestion')
    expect(out.lines[0].name).toBe('Speaker 2')
    expect(clusterNamePairsFromAlignment([greeter, speaker], out.lines)).toEqual([])
  })

  it('stops confirming once the greeting is outside the 20 second adjacent window', () => {
    const atEdge = applySpeakerNames(
      [line('them', 'Hi Tony', 0, 'Speaker 2'), line('them', ROADMAP, 20, 'Speaker 1')],
      [entry('Tony Almeida', ROADMAP, 20)]
    )
    expect(atEdge.lines[1].nameState).toBe('confirmed')
    const past = applySpeakerNames(
      [line('them', 'Hi Tony', 0, 'Speaker 2'), line('them', ROADMAP, 21, 'Speaker 1')],
      [entry('Tony Almeida', ROADMAP, 21)]
    )
    expect(past.lines[1].name).toBe('Tony Almeida')
    expect(past.lines[1].nameState).toBe('suggestion')
  })

  it('a greeting more than two turns back does not confirm', () => {
    const lines = [
      line('them', 'Hi Tony', 10, 'Speaker 2'),
      line('them', 'One short bridge about the budget plan', 11, 'Speaker 3'),
      line('them', 'Another bridge about the launch plan', 12, 'Speaker 4'),
      line('them', ROADMAP, 13, 'Speaker 1')
    ]
    const out = applySpeakerNames(lines, [entry('Tony Almeida', ROADMAP, 13)])
    expect(out.lines[3].name).toBe('Tony Almeida')
    expect(out.lines[3].nameState).toBe('suggestion')
    expect(clusterNamePairsFromAlignment(lines, out.lines)).toEqual([])
  })

  it('does not confirm when another person speaks before the named speaker', () => {
    const lines = [
      line('them', 'Hi Tony Almeida', 10, 'Speaker 2'),
      line('them', 'I can cover the budget review tomorrow', 11, 'Speaker 3'),
      line('them', ROADMAP, 12, 'Speaker 1')
    ]
    const out = applySpeakerNames(lines, [entry('Tony Almeida', ROADMAP, 12)])
    expect(out.lines[2].name).toBe('Tony Almeida')
    expect(out.lines[2].nameState).toBe('suggestion')
    expect(out.lines[0].name).toBe('Speaker 2')
    expect(out.lines[1].name).toBe('Speaker 3')
  })

  it('the same speaker cannot supply both clues', () => {
    const lines = [
      line('them', 'Hi Tony Almeida', 10, 'Speaker 1'),
      line('them', ROADMAP, 12, 'Speaker 1')
    ]
    const out = applySpeakerNames(lines, [entry('Tony Almeida', ROADMAP, 12)])
    expect(out.lines[0].name).toBe('Speaker 1')
    expect(out.lines[1].name).toBe('Tony Almeida')
    expect(out.lines[1].nameState).toBe('suggestion')
    expect(clusterNamePairsFromAlignment(lines, out.lines)).toEqual([])
  })

  it('an ambiguous surname is only a suggestion', () => {
    const silva = applySpeakerNames(
      [line('them', 'Hi Silva', 10, 'Speaker 2'), line('them', ROADMAP, 12, 'Speaker 1')],
      [entry('Ana Silva', ROADMAP, 12)]
    )
    expect(silva.lines[1].name).toBe('Ana Silva')
    expect(silva.lines[1].nameState).toBe('suggestion')
    expect(
      clusterNamePairsFromAlignment(
        [line('them', 'Hi Silva', 10, 'Speaker 2'), line('them', ROADMAP, 12, 'Speaker 1')],
        silva.lines
      )
    ).toEqual([])

    const almeida = applySpeakerNames(
      [line('them', 'Hi Almeida', 10, 'Speaker 2'), line('them', ROADMAP, 12, 'Speaker 1')],
      [entry('Tony Almeida', ROADMAP, 12)]
    )
    expect(almeida.lines[1].nameState).toBe('suggestion')

    const reversed = applySpeakerNames(
      [line('them', 'Hi Almeida Tony', 10, 'Speaker 2'), line('them', ROADMAP, 12, 'Speaker 1')],
      [entry('Tony Almeida', ROADMAP, 12)]
    )
    expect(reversed.lines[1].nameState).toBe('suggestion')

    const given = applySpeakerNames(
      [line('them', 'Hi Silva', 10, 'Speaker 2'), line('them', ROADMAP, 12, 'Speaker 1')],
      [entry('Silva Costa', ROADMAP, 12)]
    )
    expect(given.lines[1]).toMatchObject({ name: 'Silva Costa', nameState: 'confirmed' })

    const both = applySpeakerNames(
      [line('them', 'Hi Ana Silva', 10, 'Speaker 2'), line('them', ROADMAP, 12, 'Speaker 1')],
      [entry('Ana Silva', ROADMAP, 12)]
    )
    expect(both.lines[1]).toMatchObject({ name: 'Ana Silva', nameState: 'confirmed' })
  })

  it('extended generic greetings are not a second clue', () => {
    for (const phrase of ['Hi buddy', 'Hey pal', 'Hello colleague', 'Hi sir', 'Hello everyone']) {
      const out = applySpeakerNames(
        [line('them', phrase, 10, 'Speaker 2'), line('them', ROADMAP, 12, 'Speaker 1')],
        [entry('Buddy Holiday', ROADMAP, 12)]
      )
      expect(out.lines[1].name, phrase).toBe('Buddy Holiday')
      expect(out.lines[1].nameState, phrase).toBe('suggestion')
    }
  })

  it('backfill after a correction keeps the corrected name and clears the suggestion', () => {
    const saved = applySpeakerNames(
      [line('them', ROADMAP, 12, 'Speaker 1')],
      [entry('Tony Almeida', ROADMAP, 12)]
    )
    expect(saved.lines[0]).toMatchObject({ name: 'Tony Almeida', nameState: 'suggestion' })
    const corrected = { ...saved.lines[0], name: 'Ada Lovelace' }
    const before = [line('them', 'Hi Tony Almeida', 10, 'Speaker 2'), corrected]
    const backfill = applySpeakerNames(before, [entry('Tony Almeida', ROADMAP, 12)])
    expect(backfill.lines[0].name).toBe('Speaker 2')
    expect(backfill.lines[1]).toMatchObject({
      name: 'Ada Lovelace',
      nameState: 'corrected-by-user',
      speaker: 'them'
    })
    expect(clusterNamePairsFromAlignment(before, backfill.lines)).toEqual([])
  })

  it('backfill still upgrades an uncorrected suggestion when an independent address agrees', () => {
    const saved = applySpeakerNames(
      [line('them', ROADMAP, 12, 'Speaker 1')],
      [entry('Tony Almeida', ROADMAP, 12)]
    )
    expect(saved.lines[0].nameState).toBe('suggestion')
    const before = [line('them', 'Hi Tony Almeida', 10, 'Speaker 2'), saved.lines[0]]
    const backfill = applySpeakerNames(before, [entry('Tony Almeida', ROADMAP, 12)])
    expect(backfill.lines[1]).toMatchObject({ name: 'Tony Almeida', nameState: 'confirmed', speaker: 'them' })
    expect(backfill.lines[0].name).toBe('Speaker 2')
  })

  it('property: no transcript where only one speaker contributes both clues ever reaches confirmed', () => {
    const displays = ['Tony', 'Tony Almeida', 'Ana Silva', 'Ada Lovelace'] as const
    const greetings = [
      'Hi Tony',
      'Hi Tony Almeida',
      'Hey Ada',
      'Hello Silva',
      'Hi Ana',
      'Hi Ana Silva',
      'Hello everyone',
      ''
    ] as const
    const gaps = [0, 1, 19, 21] as const
    for (const display of displays) {
      for (const greeting of greetings) {
        for (const gap of gaps) {
          const said = greeting ? `${greeting} ${ROADMAP}` : ROADMAP
          const label = `${display} / ${greeting || '(none)'} / ${gap}s`
          const solo = [line('them', said, 30, 'Speaker 1')]
          expect(
            applySpeakerNames(solo, [entry(display, ROADMAP, 30)]).lines.some((l) => l.nameState === 'confirmed'),
            `solo ${label}`
          ).toBe(false)

          const same = [
            line('them', greeting || 'Good morning', 30 - gap, 'Speaker 1'),
            line('them', ROADMAP, 30, 'Speaker 1')
          ]
          expect(
            applySpeakerNames(same, [entry(display, ROADMAP, 30)]).lines.some((l) => l.nameState === 'confirmed'),
            `same ${label}`
          ).toBe(false)

          const otherTalks = [
            line('them', 'The weekly numbers can wait until Friday', 30 - gap, 'Speaker 2'),
            line('them', said, 30, 'Speaker 1')
          ]
          expect(
            applySpeakerNames(otherTalks, [entry(display, ROADMAP, 30)]).lines.some((l) => l.nameState === 'confirmed'),
            `other ${label}`
          ).toBe(false)
        }
      }
    }
  })
})
