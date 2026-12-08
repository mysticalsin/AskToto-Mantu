import { afterEach, describe, expect, it, vi } from 'vitest'
import { runDictationPipeline } from './dictation-pipeline'
import {
  FINISHING_BUDGET_MS,
  guardWordBoundaries,
  raceFinishingBudget,
  stripAssistantPreamble
} from './quality-guard'

describe('quality-guard (V6): guardWordBoundaries', () => {
  it('detects accidental multi-word fusion and restores the safe text', () => {
    const before = 'Send the quarterly report tomorrow morning'
    expect(guardWordBoundaries(before, 'Send the quarterlyreport tomorrow morning')).toBe(before)

    const longWord = 'a'.repeat(45)
    expect(guardWordBoundaries('hello world', `hello ${longWord}`)).toBe('hello world')

    const manyWords = 'one two three four five six seven eight nine ten'
    expect(guardWordBoundaries(manyWords, 'onetwothreefourfivesixseveneightnineten')).toBe(manyWords)
  })

  it('allows legitimate fusion when the fused term is in knownTerms', () => {
    expect(guardWordBoundaries('Use graph ql today', 'Use GraphQL today', ['GraphQL'])).toBe(
      'Use GraphQL today'
    )
    expect(guardWordBoundaries('Meet ex com tomorrow', 'Meet ExCom tomorrow', ['ExCom'])).toBe(
      'Meet ExCom tomorrow'
    )
  })

  it('detects single-word shredding (>=3 pieces) and allows normal 2-part compounds', () => {
    expect(guardWordBoundaries('authentication failed', 'au then ti ca tion failed')).toBe(
      'authentication failed'
    )
    expect(guardWordBoundaries('unbelievable result', 'un be liev able result')).toBe(
      'unbelievable result'
    )
    expect(guardWordBoundaries('workflow updated', 'work flow updated')).toBe('work flow updated')
  })

  it('preserves CJK space-joining without false fusion triggers', () => {
    expect(guardWordBoundaries('私は 田中 さん に 会いました', '私は田中さんに会いました')).toBe(
      '私は田中さんに会いました'
    )
  })
})

describe('quality-guard (V6): stripAssistantPreamble', () => {
  it('strips assistant preambles when not spoken by the user and repairs numeric idioms', () => {
    expect(stripAssistantPreamble("Here's the cleaned text: Ship on Friday.", 'ship on friday')).toBe(
      'Ship on Friday.'
    )
    expect(stripAssistantPreamble('Final version: "Send the deck."', 'send the deck')).toBe('Send the deck.')
    expect(stripAssistantPreamble('Try 1 more time before closing.', 'try one more time before closing')).toBe(
      'Try one more time before closing.'
    )
    expect(stripAssistantPreamble('This is 1 of the key priorities.', 'this is one of the key priorities')).toBe(
      'This is one of the key priorities.'
    )
    expect(stripAssistantPreamble('Go 1 by 1 through the list.', 'go one by one through the list')).toBe(
      'Go one by one through the list.'
    )
  })

  it('keeps text untouched when the user actually spoke the preamble', () => {
    expect(stripAssistantPreamble('Final version: ship Friday.', 'Final version: ship Friday')).toBe(
      'Final version: ship Friday.'
    )
  })
})

describe('quality-guard (V6): raceFinishingBudget', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('exposes the exact mode budgets and returns work result when completed inside the deadline', async () => {
    expect(FINISHING_BUDGET_MS).toEqual({ fast: 1500, balanced: 8000, thorough: 12000 })
    const result = await raceFinishingBudget(async () => 'polished', 'fallback', 'fast')
    expect(result).toBe('polished')
  })

  it('falls back immediately at the mode deadline without hanging or leaking rejections', async () => {
    vi.useFakeTimers()

    const fastPromise = raceFinishingBudget(
      () => new Promise<string>(() => undefined),
      'local-fast',
      'fast'
    )
    await vi.advanceTimersByTimeAsync(1500)
    expect(await fastPromise).toBe('local-fast')

    const balancedPromise = raceFinishingBudget(
      () => new Promise<string>(() => undefined),
      'local-balanced',
      'balanced'
    )
    await vi.advanceTimersByTimeAsync(7999)
    await vi.advanceTimersByTimeAsync(1)
    expect(await balancedPromise).toBe('local-balanced')

    const thoroughPromise = raceFinishingBudget(
      () => new Promise<string>(() => undefined),
      'local-thorough',
      'thorough'
    )
    await vi.advanceTimersByTimeAsync(12000)
    expect(await thoroughPromise).toBe('local-thorough')

    // Rejected work falls back cleanly
    const failed = await raceFinishingBudget(
      async () => {
        throw new Error('model timeout')
      },
      'safe-fallback',
      'fast'
    )
    expect(failed).toBe('safe-fallback')
  })
})

describe('dictation-pipeline integration across V1-V6 modules', () => {
  it('runs the full canonical text-intelligence pipeline end to end when enabled', () => {
    const result = runDictationPipeline(
      'um meet Nick Tuesday, I mean Wednesday, for 120 5 euros new paragraph can you check graphql and ios',
      {
        language: 'en',
        selfCorrections: true,
        numberStyling: true,
        spokenCommands: true,
        learnedCasing: ['GraphQL', 'iOS'],
        visibleNames: ['Nik Patel'],
        questionInference: true
      }
    )
    expect(result.kind).toBe('text')
    if (result.kind !== 'text') return
    expect(result.text).toBe('Meet Nik Wednesday, for €125\n\ncan you check GraphQL and iOS?')
    expect(result.revisions.raw).toContain('120 5 euros')
  })

  it('guards options.refine against assistant preambles and accidental word fusion', () => {
    const preambleStripped = runDictationPipeline('send it to mantu', {
      language: 'en',
      refine: () => "Here's the cleaned text: send it to Mantu"
    })
    expect(preambleStripped.kind === 'text' && preambleStripped.text).toBe('Send it to Mantu')

    const fusionBlocked = runDictationPipeline('send the report tomorrow', {
      language: 'en',
      refine: () => 'sendthereport tomorrow'
    })
    expect(fusionBlocked.kind === 'text' && fusionBlocked.text).toBe('Send the report tomorrow')
  })

  it('drops an utterance fully retracted by a strong self-correction cue', () => {
    const dropped = runDictationPipeline('send that email to Bob, scratch that.', {
      language: 'en',
      selfCorrections: true
    })
    expect(dropped).toEqual({ kind: 'dropped', reason: 'silence' })
  })
})
