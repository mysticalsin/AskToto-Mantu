import { describe, it, expect, vi } from 'vitest'
import type { MeetingExtraction } from '@shared/brain'
import { cheapReadCandidate, readExtraction, stepUpReason, verifiedUnion } from './cheapest-first'
import { parseExtractionPayload, prepareMeetingWindows } from './extraction-normalization'

vi.mock('electron')

const PREPARED = [
  '**[14:00:00] Them:** I am Rosa Quill from Quillon Trading.',
  '**[14:00:07] You:** The pilot has 48 users.',
  '**[14:00:14] You:** I will send the checklist by Thursday.',
  '**[14:00:21] Them:** I will send the site volumes next week.'
].join('\n')

const reading = (over: object): MeetingExtraction => parseExtractionPayload(JSON.stringify(over))
const promise = (text: string, quote: string, by = 'you') => ({
  text,
  by,
  due_hint: '',
  quote,
  confidence: 'EXTRACTED'
})
const amount = (value: number, quote: string, kind = 'amount', unit = 'EUR') => ({
  kind,
  value,
  unit: unit || null,
  quote,
  confidence: 'EXTRACTED'
})

const CHECKLIST = promise('Send the checklist', 'I will send the checklist by Thursday.')
const VOLUMES = promise('Send the site volumes', 'I will send the site volumes next week.', 'them')
const USERS = amount(48, 'The pilot has 48 users.', 'headcount', '')
const GOOD = { commitments: [CHECKLIST], numeric_facts: [USERS] }
const PRICED = `${PREPARED}
**[14:00:28] You:** Wave one is two hundred and thirty thousand dollars.
**[14:00:35] You:** Sorry, I misread my sheet, it is two hundred and ten thousand.`
const INVENTED = {
  commitments: [promise('Fly to Lisbon', 'I will fly to Lisbon on Monday.')],
  numeric_facts: [amount(99000, 'The budget is 99,000 euros.')]
}

describe('which meetings are read on the cheap model first', () => {
  const none = { providerModels: {}, providerModelsThinking: {}, providerModelsDeep: {} }
  const first = { provider: 'claude-cli' as const, model: 'sonnet', key: '' }

  it('asks the provider cheapest model when nobody picked one', () => {
    expect(cheapReadCandidate(none, first, '')?.model).toBe('haiku')
    expect(cheapReadCandidate(none, { ...first, provider: 'anthropic', model: 'claude-sonnet-5-6' }, '')?.model).toBe(
      'claude-haiku-5-5'
    )
  })

  it('leaves a model picked by the person or the company alone', () => {
    for (const pick of ['providerModels', 'providerModelsThinking', 'providerModelsDeep'] as const) {
      expect(cheapReadCandidate({ ...none, [pick]: { 'claude-cli': 'opus' } }, first, '')).toBeNull()
    }
    expect(cheapReadCandidate(none, first, 'sonnet')).toBeNull()
  })

  it('keeps today route for providers that were not measured, the relay and on-device', () => {
    expect(cheapReadCandidate(none, { ...first, provider: 'openai', model: 'gpt-6.1-terra' }, '')).toBeNull()
    expect(cheapReadCandidate(none, { ...first, provider: 'local', model: 'm' }, '')).toBeNull()
    expect(
      cheapReadCandidate(none, { ...first, provider: 'anthropic', operatorTransport: { url: 'u', secret: 's' } }, '')
    ).toBeNull()
    expect(cheapReadCandidate(none, undefined, '')).toBeNull()
  })
})

describe('when the step-up model is asked', () => {
  it('is not asked for a reading whose facts pass the checks', () => {
    expect(stepUpReason(reading(GOOD), PREPARED)).toBeNull()
  })

  it('is asked when too many facts fail the checks', () => {
    expect(stepUpReason(reading(INVENTED), PREPARED)).toBe('rejected-facts')
  })

  it('is asked as soon as money is involved: only the step-up model states an amount', () => {
    // The transcript states it, whether the cheap reading does or not.
    expect(stepUpReason(reading(GOOD), PRICED)).toBe('amounts')
    for (const said of ['cent vingt mille', '48,000', '150 euros', '$90', 'two thousand a month']) {
      expect(stepUpReason(reading({}), `**[14:00:00] Them:** That is ${said}.`)).toBe('amounts')
    }
    // The cheap reading states it, in a language or a wording the transcript scan does not read.
    const spoken = 'Son doscientos mil.'
    expect(stepUpReason(reading({ numeric_facts: [amount(200000, spoken)] }), spoken)).not.toBeNull()
    const deal = { name: 'Pilot', stage: 'proposal', band_evidence: '', win_likelihood_band: null }
    const velocity = { signal: 'no-hard-date-found', evidence: '' }
    const priced = { ...deal, velocity, amount: { value: 48, currency: 'EUR', quote: 'The pilot has 48 users.' } }
    expect(stepUpReason(reading({ deal: priced }), PREPARED)).not.toBeNull()
  })

  it('is not asked for dates, years, percentages or small counts', () => {
    const text = `---\ndate: 2026-12-15T14:00:00.000Z\noffset_ms: [50400123,50407456]\n---\n${PREPARED}\n**[14:00:28] Them:** In 2027, 8 percent of 12 sites.`
    expect(stepUpReason(reading(GOOD), text)).toBeNull()
  })

  it('is asked when a long meeting gives nearly nothing, not when a short one does', () => {
    const long = `${PREPARED}\n${'**[14:01:00] Them:** we talked about the weather.\n'.repeat(700)}`
    expect(stepUpReason(reading({}), long)).toBe('nearly-nothing')
    expect(stepUpReason(reading({}), PREPARED)).toBeNull()
  })
})

describe('the verified union', () => {
  it('adds only what passes the checks and is not already there', () => {
    const strong = reading({ commitments: [CHECKLIST] })
    const cheap = reading({
      commitments: [
        promise('Send over the checklist', 'I will send the checklist by Thursday.'),
        VOLUMES,
        ...INVENTED.commitments
      ],
      numeric_facts: [...GOOD.numeric_facts, ...INVENTED.numeric_facts],
      people: [
        { name: 'Rosa Quill', role: null, org: null, confidence: 'EXTRACTED' },
        { name: 'Jo Nobody', role: null, org: null, confidence: 'EXTRACTED' }
      ]
    })
    const u = verifiedUnion(strong, cheap, PREPARED)
    expect(u.commitments.map((c) => c.text)).toEqual(['Send the checklist', 'Send the site volumes'])
    // A number only the cheap model read may be one that was corrected later: the step-up reading decides.
    expect(u.numeric_facts).toEqual([])
    expect(u.people.map((p) => p.name)).toEqual(['Rosa Quill'])
  })

  it('does not add a promise that states an amount only the cheap model read', () => {
    const line = 'I will send the quote at 230,000 dollars.'
    const cheap = reading({ commitments: [promise('Send the quote at 230,000 dollars', line)] })
    expect(verifiedUnion(reading({}), cheap, `${PRICED}\n**[14:00:42] You:** ${line}`).commitments).toEqual([])
  })

  it('sees one promise in two long quotes of the same words', () => {
    const line = 'I will send the integration checklist and the two site volumes to the whole team by Thursday.'
    const text = `${PREPARED}\n**[14:00:28] You:** Understood. ${line}`
    const strong = reading({ commitments: [promise('Send the checklist', line)] })
    const cheap = reading({ commitments: [promise('Share the list', `Understood. ${line}`)] })
    expect(verifiedUnion(strong, cheap, text).commitments).toHaveLength(1)
  })

  it('keeps the step-up model deal, never an amount only the cheap model read', () => {
    const deal = {
      name: 'Pilot',
      stage: 'proposal',
      win_likelihood_band: null,
      band_evidence: '',
      velocity: { signal: 'no-hard-date-found', evidence: '' }
    }
    const cheap = reading({
      deal: { ...deal, amount: { value: 48000, currency: 'EUR', quote: 'The pilot is priced at 48,000 euros.' } }
    })
    expect(verifiedUnion(reading({ deal }), cheap, PREPARED).deal?.amount).toBeUndefined()
    expect(verifiedUnion(reading({}), cheap, PREPARED).deal).toBeNull()
  })
})

describe('reading one meeting', () => {
  const run = (cheap: string | Error | null, strong: string | Error = JSON.stringify(GOOD), md = PREPARED) => {
    const calls: string[] = []
    const reply = (who: string, value: string | Error): Promise<string> => {
      calls.push(who)
      return value instanceof Error ? Promise.reject(value) : Promise.resolve(value)
    }
    const result = readExtraction({
      fit: { size: 120_000, local: false },
      transcriptMd: md,
      sourceFile: 'a.md',
      rules: '',
      prepare: (size) => prepareMeetingWindows(false, md, size),
      cheap: cheap === null ? null : () => reply('cheap', cheap),
      complete: async () => ({ text: await reply('strong', strong), provider: 'claude-cli' })
    })
    return { calls, result }
  }

  it('asks the cheap model once when its reading holds up', async () => {
    const { calls, result } = run(JSON.stringify(GOOD))
    expect((await result).extraction.commitments).toHaveLength(1)
    expect(calls).toEqual(['cheap'])
  })

  it('never keeps a corrected price the cheap model repeated', async () => {
    const stale = amount(230000, 'Wave one is two hundred and thirty thousand dollars.', 'amount', 'USD')
    const right = amount(210000, 'it is two hundred and ten thousand.', 'amount', 'USD')
    const { calls, result } = run(
      JSON.stringify({ numeric_facts: [stale, right] }),
      JSON.stringify({ numeric_facts: [right] }),
      PRICED
    )
    expect((await result).extraction.numeric_facts.map((f) => f.value)).toEqual([210000])
    expect(calls).toEqual(['cheap', 'strong'])
  })

  it('keeps today retry for the step-up model when the cheap reply was readable', async () => {
    const { calls, result } = run(JSON.stringify(GOOD), 'not json', PRICED)
    await expect(result).rejects.toThrow()
    expect(calls).toEqual(['cheap', 'strong', 'strong'])
  })

  it('asks the step-up model once when the cheap reply is unreadable or cut', async () => {
    for (const bad of ['not json', new Error('The AI reply was cut at its output limit.')]) {
      const { calls, result } = run(bad)
      await result
      expect(calls).toEqual(['cheap', 'strong'])
    }
  })

  it('keeps today route, retry included, when the cheap model never replied', async () => {
    const { calls, result } = run(new Error('404 model not found'), 'not json')
    await expect(result).rejects.toThrow()
    expect(calls).toEqual(['cheap', 'strong', 'strong'])
  })

  it('never asks the same model twice about the same text', async () => {
    const { calls, result } = run('not json', 'not json either')
    await expect(result).rejects.toThrow()
    expect(calls).toEqual(['cheap', 'strong'])
  })

  it('does not ask the step-up model after a cancel', async () => {
    const { calls, result } = run(new Error('Request aborted'))
    await expect(result).rejects.toThrow('aborted')
    expect(calls).toEqual(['cheap'])
  })

  it('keeps today reminder retry when there is no cheap model', async () => {
    const { calls, result } = run(null, 'not json')
    await expect(result).rejects.toThrow()
    expect(calls).toEqual(['strong', 'strong'])
  })
})
