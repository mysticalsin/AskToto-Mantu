import { describe, expect, it } from 'vitest'
import { MeetingExtractionSchema, type MeetingExtraction } from '@shared/brain'
import { combineWindowExtractions, extractionWindowSize, verifyExtraction } from './extraction-normalization'

const size = (provider: string, model: string, operator = false): number => {
  const first = { provider, model, ...(operator ? { operatorTransport: { url: 'u', secret: 's' } } : {}) }
  return extractionWindowSize(first).size
}

describe('extractionWindowSize', () => {
  it.each([
    ['claude-cli', 'opus'],
    ['claude-cli', 'haiku'],
    ['anthropic', 'claude-opus-4-8'],
    ['openai', 'gpt-4o'],
    ['gemini', 'gemini-2.5-pro'],
    ['openrouter', 'anthropic/claude-sonnet-5']
  ])('reads a long meeting in one window with %s %s', (provider, model) => {
    expect(size(provider, model)).toBe(120_000)
  })

  it.each([
    ['groq', 'llama-3.3-70b-versatile'],
    ['cloudflare', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
    ['custom', 'gpt-4o'],
    ['codex-cli', ''],
    ['openai', 'some-unknown-model']
  ])('keeps the small window for %s %s', (provider, model) => {
    expect(size(provider, model)).toBe(24_000)
  })

  it('keeps the small window through the operator relay, whose request limit is unknown', () => {
    expect(size('anthropic', 'claude-opus-4-8', true)).toBe(24_000)
  })
})

const extraction = (patch: Record<string, unknown>): MeetingExtraction => MeetingExtractionSchema.parse(patch)

describe('combineWindowExtractions', () => {
  const promise = (due_hint: string): MeetingExtraction =>
    extraction({ commitments: [{ text: 'Send the contract', by: 'you', due_hint }] })

  it('keeps the timing said later for the same promise', () => {
    const out = combineWindowExtractions([promise('by June'), promise('by September')])
    expect(out.commitments.map((c) => c.due_hint)).toEqual(['by September'])
  })

  it('does not erase a timing with a later mention that has none', () => {
    const out = combineWindowExtractions([promise('by June'), promise('')])
    expect(out.commitments.map((c) => c.due_hint)).toEqual(['by June'])
  })
})

describe('verifyExtraction owner of a promise when two people share a first name', () => {
  const people = [{ name: 'Alex Norvane' }, { name: 'Alex Quillon' }]
  const owner = (quote: string, by: string, speaker = 'Them (Alex)'): string => {
    const x = extraction({ people, commitments: [{ text: 'Name two reviewers', by, quote }] })
    return verifyExtraction(x, `**[00:00:01] ${speaker}:** ${quote}`).commitments[0].by
  }

  it('keeps only the first name when nothing says which one spoke', () => {
    expect(owner('I will name two reviewers by Friday.', 'Alex Norvane')).toBe('Alex')
  })

  it('keeps the full name when the promise names it', () => {
    expect(owner('I, Alex Norvane, will open the access.', 'Alex Norvane')).toBe('Alex Norvane')
  })

  it('keeps the full name when the speaker label carries it', () => {
    expect(owner('I will name two reviewers.', 'Alex Quillon', 'Them (Alex Quillon)')).toBe('Alex Quillon')
  })

  it('keeps the full name when only that person of the two is in the speaker labels', () => {
    const x = extraction({ people, commitments: [{ text: 'a', by: 'Alex Norvane', quote: 'Alex will do it.' }] })
    const said = '**[00:00:01] Them (Alex Norvane):** Hello.\n**[00:00:09] You (Sam):** Alex will do it.'
    expect(verifyExtraction(x, said).commitments[0].by).toBe('Alex Norvane')
  })

  it('does not take the other one of the two on the strength of that label', () => {
    const x = extraction({ people, commitments: [{ text: 'a', by: 'Alex Quillon', quote: 'Alex will do it.' }] })
    const said = '**[00:00:01] Them (Alex Norvane):** Hello.\n**[00:00:09] You (Sam):** Alex will do it.'
    expect(verifyExtraction(x, said).commitments[0].by).toBe('Alex')
  })

  it('leaves a unique first name and the role labels alone', () => {
    const x = extraction({
      people: [{ name: 'Alex Norvane' }, { name: 'Sam Quillon' }],
      commitments: [
        { text: 'a', by: 'Alex Norvane', quote: 'I will do it.' },
        { text: 'b', by: 'them', quote: '' }
      ]
    })
    expect(verifyExtraction(x, 'Them: I will do it.').commitments.map((c) => c.by)).toEqual(['Alex Norvane', 'them'])
  })
})
