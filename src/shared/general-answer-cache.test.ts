import { describe, expect, it } from 'vitest'
import {
  buildGeneralCacheKey,
  canonicalizeGeneralPrompt,
  estimateTokensForText,
  evaluateGeneralCacheEligibility,
  isCacheableGeneralAnswer,
  matchGeneralCacheEntry,
  type CachedGeneralAnswer,
  type GeneralCacheEligibilityInput,
  standsAlone,
  typedScreenUse
} from './general-answer-cache'

function baseInput(over: Partial<GeneralCacheEligibilityInput> = {}): GeneralCacheEligibilityInput {
  return {
    enabled: true,
    mode: 'answer',
    prompt: 'What is the difference between CAPEX and OPEX?',
    listeningActive: false,
    historyLength: 0,
    hasAttachments: false,
    hasImage: false,
    hasVisionEvidence: false,
    wantsScreenContext: false,
    hasScreenContext: false,
    hasTranscript: false,
    hasMeetingContext: false,
    hasBrainContext: false,
    hasResearchContext: false,
    conversationMode: 'general',
    hasCustomSystemPrompt: false,
    hasCustomModePrompt: false,
    hasGeneralContextDocs: false,
    provider: 'anthropic',
    askFollowUpMemory: true,
    outputLanguage: 'auto',
    askCaveman: 'off',
    ...over
  }
}

function makeEntry(
  prompt: string,
  answer: string,
  opts: { lang?: string; cav?: string; createdAt?: number } = {}
): CachedGeneralAnswer {
  const k = buildGeneralCacheKey(prompt, opts.lang ?? 'auto', opts.cav ?? 'off')
  return {
    ...k,
    answer,
    savedInputTokens: 420,
    savedOutputTokens: 180,
    createdAt: opts.createdAt ?? 1_000_000,
    lastHitAt: opts.createdAt ?? 1_000_000,
    hitCount: 0
  }
}

describe('general-answer-cache eligibility and safety guards', () => {
  it('accepts clean standalone general-knowledge questions', () => {
    const res = evaluateGeneralCacheEligibility(baseInput())
    expect(res.eligible).toBe(true)
    if (res.eligible) {
      expect(res.key.canonicalPrompt).toBe('what is the difference between capex and opex')
    }
  })

  it('rejects disabled, bypassCache, non-answer modes, deeper, factcheck, and overrides', () => {
    expect(evaluateGeneralCacheEligibility(baseInput({ enabled: false })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ bypassCache: true })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ mode: 'vision' })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ mode: 'suggest' })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ mode: 'recap' })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ depth: 'deeper' })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ kind: 'factcheck' })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ agentOverride: 'agent-1' })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ providerOverride: 'openai' })).eligible).toBe(false)
  })

  it('rejects live meetings, multi-turn follow-ups, screen, attachments, brain, and custom personas', () => {
    expect(evaluateGeneralCacheEligibility(baseInput({ listeningActive: true })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ historyLength: 2 })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ hasAttachments: true })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ hasImage: true })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ wantsScreenContext: true })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ hasScreenContext: true })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ hasTranscript: true })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ hasBrainContext: true })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ hasResearchContext: true })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ conversationMode: 'sales' })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ hasCustomSystemPrompt: true })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ hasCustomModePrompt: true })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ hasGeneralContextDocs: true })).eligible).toBe(false)
    expect(evaluateGeneralCacheEligibility(baseInput({ provider: 'dust', askFollowUpMemory: true })).eligible).toBe(
      false
    )
  })

  it('rejects time-sensitive, personal/deictic, multiline, and PII/secret prompts', () => {
    const blocked = [
      'What is the weather in Paris today?',
      'What is the current stock price of Nvidia?',
      'What time is it right now?',
      'Summarize this slide for me',
      'What is in my calendar tomorrow?',
      'Email john.doe@mantu.com about the proposal',
      'Check key sk-ant-api03-1234567890abcdef',
      'Account 123456789 details',
      'Line one\nLine two pasted code'
    ]
    for (const prompt of blocked) {
      expect(evaluateGeneralCacheEligibility(baseInput({ prompt })).eligible, prompt).toBe(false)
    }
  })

  it('canonicalizes conversational wrappers and contractions consistently', () => {
    expect(
      canonicalizeGeneralPrompt("Hey Métis, can you tell me what's the difference between CAPEX and OPEX???")
    ).toBe('what is the difference between capex and opex')
    expect(canonicalizeGeneralPrompt('Please explain REST vs GraphQL')).toBe('explain rest vs graphql')
  })
})

describe('general-answer-cache matching precision (zero false collisions)', () => {
  it('matches exact normalized repeats and polite wrapper variants in O(1)', () => {
    const entries = [
      makeEntry(
        'What is the difference between CAPEX and OPEX?',
        'CAPEX is capital expenditure; OPEX is operating expense.'
      )
    ]
    const q = buildGeneralCacheKey(
      "Hey Metis, please tell me what's the difference between CAPEX and OPEX?",
      'auto',
      'off'
    )
    const hit = matchGeneralCacheEntry(q, entries, 1_005_000)
    expect(hit?.matchKind).toBe('exact')
    expect(hit?.entry.answer).toContain('CAPEX')
  })

  it('matches close general paraphrases with identical entities', () => {
    const entries = [
      makeEntry('What is the difference between CAPEX and OPEX in accounting?', 'CAPEX vs OPEX explanation.')
    ]
    const q = buildGeneralCacheKey('Explain the difference between CAPEX and OPEX in accounting', 'auto', 'off')
    const hit = matchGeneralCacheEntry(q, entries, 1_005_000)
    expect(hit).not.toBeNull()
    expect(hit?.entry.answer).toBe('CAPEX vs OPEX explanation.')
  })

  it('NEVER collides across different entities, countries, HTTP codes, or numbers', () => {
    const entries = [
      makeEntry('What is the capital of France?', 'Paris is the capital of France.'),
      makeEntry('What does HTTP 401 mean in REST APIs?', 'HTTP 401 means Unauthorized.'),
      makeEntry('What is photosynthesis in biology?', 'Photosynthesis converts light into chemical energy.')
    ]
    expect(
      matchGeneralCacheEntry(buildGeneralCacheKey('What is the capital of Germany?', 'auto', 'off'), entries, 1_005_000)
    ).toBeNull()
    expect(
      matchGeneralCacheEntry(
        buildGeneralCacheKey('What does HTTP 403 mean in REST APIs?', 'auto', 'off'),
        entries,
        1_005_000
      )
    ).toBeNull()
    expect(
      matchGeneralCacheEntry(buildGeneralCacheKey('What is mitosis in biology?', 'auto', 'off'), entries, 1_005_000)
    ).toBeNull()
  })

  it('respects outputLanguage, caveman register, and TTL expiration', () => {
    const entries = [
      makeEntry('What is the difference between CAPEX and OPEX?', 'English answer', {
        lang: 'en',
        cav: 'off',
        createdAt: 1000
      })
    ]
    expect(
      matchGeneralCacheEntry(
        buildGeneralCacheKey('What is the difference between CAPEX and OPEX?', 'fr', 'off'),
        entries,
        2000
      )
    ).toBeNull()
    expect(
      matchGeneralCacheEntry(
        buildGeneralCacheKey('What is the difference between CAPEX and OPEX?', 'en', 'full'),
        entries,
        2000
      )
    ).toBeNull()
    // Expired after 30 days
    expect(
      matchGeneralCacheEntry(
        buildGeneralCacheKey('What is the difference between CAPEX and OPEX?', 'en', 'off'),
        entries,
        1000 + 31 * 86_400_000
      )
    ).toBeNull()
  })

  it('rejects error, refusal, and empty answers at write time', () => {
    expect(isCacheableGeneralAnswer('')).toBe(false)
    expect(isCacheableGeneralAnswer('ok')).toBe(false)
    expect(isCacheableGeneralAnswer('Sorry, I cannot access external files right now.')).toBe(false)
    expect(isCacheableGeneralAnswer('Connection issue: try again later.')).toBe(false)
    expect(
      isCacheableGeneralAnswer('CAPEX covers long-term capital investments; OPEX covers day-to-day operating costs.')
    ).toBe(true)
    expect(estimateTokensForText('hello world!')).toBe(3)
  })

  it('keeps an answer that is one short fact, and nothing short that is not one', () => {
    for (const answer of ['Canberra', 'Canberra.', '**Canberra**', 'Buenos Aires', '330 m'])
      expect(isCacheableGeneralAnswer(answer), answer).toBe(true)
    for (const answer of ['Yes', 'No.', 'Sure', 'Not sure', 'Which one?', 'Unknown', 'It depends', 'The', 'canber'])
      expect(isCacheableGeneralAnswer(answer), answer).toBe(false)
  })

  it('takes the capital of a place with a two-word name for a place, not a person', () => {
    expect(typedScreenUse('What is the capital of New Zealand?')).toBe('no')
    expect(typedScreenUse("What's the capital city of the United Kingdom?")).toBe('no')
    expect(typedScreenUse('What is Priya Raman working on?')).toBe('may')
    expect(typedScreenUse('What is the capital of the account Priya Raman runs?')).toBe('may')
  })
})

describe('nothing wrong is served (v2 rules)', () => {
  const saved = (prompt: string) => [makeEntry(prompt, 'A saved answer about it.')]
  const match = (stored: string, asked: string) =>
    matchGeneralCacheEntry(buildGeneralCacheKey(asked, 'auto', 'off'), saved(stored), 1_005_000)

  it('misses the same words in another order, another question word or another language', () => {
    const pairs: [string, string][] = [
      ['How do I convert dollars to euros', 'How do I convert euros to dollars'],
      ['How does Docker container networking work', 'Why does Docker container networking work'],
      ['Explain Docker container networking', 'Explique Docker container networking'],
      ['Is TCP faster than UDP for video', 'Is UDP faster than TCP for video']
    ]
    for (const [stored, asked] of pairs) expect(match(stored, asked), asked).toBeNull()
  })

  it('rejects changing facts, in English and French', () => {
    const changing = [
      'Who is the CEO of a large bank?',
      'Who leads the World Health Organization?',
      'How much does a transatlantic flight cost?',
      'Quel est le prix du baril de pétrole ?',
      'Qui est le président de la République ?',
      'Quelle est la météo à Lyon ?'
    ]
    for (const prompt of changing) {
      expect(evaluateGeneralCacheEligibility(baseInput({ prompt })).eligible, prompt).toBe(false)
    }
  })

  it('rejects words that point at something not in the question', () => {
    for (const prompt of ['What does it mean in accounting?', 'Explain why they chose Kafka', 'Que veut dire cela ?']) {
      expect(evaluateGeneralCacheEligibility(baseInput({ prompt })).eligible, prompt).toBe(false)
    }
  })

  it('keeps a named person out of the general cache but allows them in an answer from meetings', () => {
    for (const prompt of ['What does Jane Doe do at work?', 'Who is Marie in the team?']) {
      expect(evaluateGeneralCacheEligibility(baseInput({ prompt })).eligible, prompt).toBe(false)
      expect(evaluateGeneralCacheEligibility(baseInput({ prompt, fromMeetings: true })).eligible, prompt).toBe(true)
    }
  })

  it('keeps an answer for 7 days at most', () => {
    const entries = saved('What is the difference between CAPEX and OPEX?')
    const key = buildGeneralCacheKey('What is the difference between CAPEX and OPEX?', 'auto', 'off')
    expect(matchGeneralCacheEntry(key, entries, 1_000_000 + 8 * 86_400_000)).toBeNull()
  })
})

describe('nothing wrong is served (review)', () => {
  const key = (prompt: string) => buildGeneralCacheKey(prompt, 'auto', 'off').exactKey

  it('keeps the case of a unit, where it changes the amount', () => {
    const pairs: [string, string][] = [
      ['How many bytes in 100 MB?', 'How many bytes in 100 Mb?'],
      ['Convert 100MB per second to hours', 'Convert 100Mb per second to hours'],
      ['Explain a 5 mW laser pointer', 'Explain a 5 MW laser pointer'],
      ['What does a budget of 5M buy', 'What does a budget of 5m buy']
    ]
    for (const [a, b] of pairs) expect(key(a), b).not.toBe(key(b))
  })

  it('treats relative periods and running totals as time-sensitive, even in an answer from meetings', () => {
    for (const prompt of [
      'What did Acme promise in the past week',
      'What did Acme promise the previous month',
      'What did Acme ask for in the coming weeks',
      'What has Acme paid so far',
      'How many days until the Acme renewal',
      'Qu’a-t-on promis à Acme la semaine passée'
    ]) {
      expect(evaluateGeneralCacheEligibility(baseInput({ prompt, fromMeetings: true })).eligible, prompt).toBe(false)
    }
  })

  it('treats a French "them" or "that one" as pointing elsewhere', () => {
    for (const prompt of ['Et pour eux, on fait comment ?', 'Explique plutôt celui de droite']) {
      expect(evaluateGeneralCacheEligibility(baseInput({ prompt })).eligible, prompt).toBe(false)
    }
  })
})

describe('typedScreenUse: which typed questions take the screen along', () => {
  it.each([
    'What is the capital of Australia?',
    'Explain the difference between TCP and UDP',
    "Qu'est-ce que la photosynthèse ?"
  ])('leaves the screen out of %s', (prompt) => expect(typedScreenUse(prompt)).toBe('no'))
  it.each([
    'What is this error?',
    'Summarize the slide',
    'What is on my screen?',
    'Explique ce tableau'
  ])('reads %s as asking about the screen', (prompt) => expect(typedScreenUse(prompt)).toBe('asks'))
  it.each(['How much is our renewal?', 'What did Maria Silva say?'])('lets the screen help with %s', (prompt) =>
    expect(typedScreenUse(prompt)).toBe('may'))
})

describe('a typed question that leaves out what it is about', () => {
  it.each([
    "What's the total?",
    'Translate to French',
    'Who is the author?',
    'Summarize the key risks',
    'What should I reply?',
    'Which option should I pick?'
  ])('takes the screen along for %s', (prompt) => expect(typedScreenUse(prompt)).toBe('may'))
  it.each(['Why is the sky blue?', 'What is Kubernetes?'])('leaves the screen out of %s', (prompt) =>
    expect(typedScreenUse(prompt)).toBe('no'))
})

describe('standsAlone: which questions mean the same whatever was said before', () => {
  it.each([
    'What is the capital of Australia?',
    'Explain the difference between TCP and UDP',
    'Can you tell me how DNS resolution works?',
    'What is a decorator in Python?',
    "Qu'est-ce que la photosynthèse chez les plantes ?"
  ])('%s', (prompt) => expect(standsAlone(prompt)).toBe(true))
  it.each([
    'What is the capital?',
    'What are the main risks?',
    'And what is a generator in Python?',
    'What else does Kubernetes do well?',
    'How does the payment flow work?',
    'Explain generators too please',
    'Why?',
    'Give me an example in Python',
    'How do I sort arrays?',
    'Why is latency high?',
    'What are the pros and cons?',
    'Explain best practices',
    'Explain in plain English',
    "Explain like I'm five",
    'Explain to a new hire',
    'Explain with a code sample',
    'Describe a concrete example',
    'What are some counter arguments?',
    'What is a typical timeline?',
    'What are your thoughts?',
    'What is a good follow up?',
    'Explique avec un exemple concret',
    'Explique en anglais simple'
  ])('not %s', (prompt) => expect(standsAlone(prompt)).toBe(false))
})

describe('a short reply is not a saved answer', () => {
  it.each([
    'Absolutely',
    'Certainly.',
    'Correct',
    'Probably',
    'Nope',
    'Nothing',
    'Thanks',
    'Bonjour',
    'Absolument'
  ])('does not keep "%s"', (reply) => expect(isCacheableGeneralAnswer(reply)).toBe(false))
})
