import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from './ipc'
import type { TranscriptLine } from './ipc'
import { applySpeakerNames, clusterNamePairsFromAlignment, type VttEntry } from './transcript-align'
import { TRANSCRIPT_LINE_KEYS, TranscriptLineSchema } from './transcript-line'

/**
 * Tony's rule, owned by this verifier file: a name auto-confirms only when two independent clues
 * agree. A Teams cue and an in-conversation address such as "Hi Tony" are the two clues. One clue
 * stays a suggestion. The oracle below is the spec, not a copy of the implementation.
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

function cluesAgree(teamsName: string, token: string | null): boolean {
  if (!token) return false
  const parts = teamsName.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return false
  const addressed = token.trim().toLowerCase()
  return addressed === parts.join(' ') || parts.includes(addressed)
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

  it('property: confirmation happens only when a Teams clue and an address clue agree', () => {
    for (const teamsName of TEAMS_NAMES) {
      for (const phrase of ADDRESS_PHRASES) {
        const token = addressedToken(phrase)
        const text = phrase ? `${phrase} ${ROADMAP}` : ROADMAP
        const before = line('them', text, 10, 'Speaker 1')
        const agreed = cluesAgree(teamsName, token)

        const named = applySpeakerNames([before], [entry(teamsName, ROADMAP)])
        expect(named.lines[0].name, `${teamsName} / ${phrase || '(no address)'}`).toBe(teamsName)
        expect(named.lines[0].nameState).toBe(agreed ? 'confirmed' : 'suggestion')
        expect(named.lines[0].speaker).toBe('them')
        expect(clusterNamePairsFromAlignment([before], named.lines)).toEqual(
          agreed ? [{ clusterLabel: 'Speaker 1', name: teamsName }] : []
        )

        const greetingOnly = applySpeakerNames([line('them', text)], [])
        expect(greetingOnly.lines[0].name).toBeUndefined()
        expect(greetingOnly.lines[0].nameState).toBeUndefined()
        expect(greetingOnly.named).toBe(0)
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

  it('boundary: an address on another line confirms the Teams match and does not rename the greeter', () => {
    const greeter = line('them', 'Hi Tony, welcome in today', 2, 'Speaker 2')
    const speaker = line('them', ROADMAP, 12, 'Speaker 1')
    const out = applySpeakerNames([greeter, speaker], [entry('Tony Almeida', ROADMAP, 12)])
    expect(out.lines[0].name).toBe('Speaker 2')
    expect(out.lines[0].nameState).toBeUndefined()
    expect(out.lines[1]).toMatchObject({ name: 'Tony Almeida', nameState: 'confirmed', speaker: 'them' })
    expect(clusterNamePairsFromAlignment([greeter, speaker], out.lines)).toEqual([
      { clusterLabel: 'Speaker 1', name: 'Tony Almeida' }
    ])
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
      const out = applySpeakerNames([line('them', `${phrase} ${ROADMAP}`)], [entry('tony', ROADMAP)])
      expect(out.lines[0].nameState, phrase).toBe('confirmed')
      expect(out.lines[0].name).toBe('tony')
    }
  })

  it('boundary: an apostrophe in the addressed name can confirm that token', () => {
    const text = `Hi O'Neil ${ROADMAP}`
    const out = applySpeakerNames([line('them', text)], [entry("O'Neil", ROADMAP)])
    expect(out.lines[0].nameState).toBe('confirmed')
    expect(out.lines[0].name).toBe("O'Neil")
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

  it('persists suggestion and confirmed as line state, and nothing else', () => {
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
    expect(TranscriptLineSchema.safeParse({ speaker: 'them', text: 'x', t: 1, nameState: 'locked' }).success).toBe(
      false
    )
  })
})
