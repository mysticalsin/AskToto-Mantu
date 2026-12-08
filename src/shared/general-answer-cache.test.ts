import { describe, expect, it } from 'vitest'
import {
  buildGeneralCacheKey,
  canonicalizeGeneralPrompt,
  estimateTokensForText,
  evaluateGeneralCacheEligibility,
  isCacheableGeneralAnswer,
  matchGeneralCacheEntry,
  type CachedGeneralAnswer,
  type GeneralCacheEligibilityInput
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

function makeEntry(prompt: string, answer: string, opts: { lang?: string; cav?: string; createdAt?: number } = {}): CachedGeneralAnswer {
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
    expect(evaluateGeneralCacheEligibility(baseInput({ provider: 'dust', askFollowUpMemory: true })).eligible).toBe(false)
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
      'Line one\nLine two pasted code',
      `Authorization ${['Bearer', 'abcdefghijkl'].join(' ')} for the docs`,
      `Decode ${['eyJ', 'aaaaaaaaaa', '.', 'bbbbbbbbbb'].join('')} please`,
      'Is 10.0.0.1 a private address in IPv4?',
      'What does https://example.test/doc?token=abc mean?'
    ]
    for (const prompt of blocked) {
      expect(evaluateGeneralCacheEligibility(baseInput({ prompt })).eligible, prompt).toBe(false)
    }
  })

  it('canonicalizes conversational wrappers and contractions consistently', () => {
    expect(canonicalizeGeneralPrompt("Hey Métis, can you tell me what's the difference between CAPEX and OPEX???")).toBe(
      'what is the difference between capex and opex'
    )
    expect(canonicalizeGeneralPrompt('Please explain REST vs GraphQL')).toBe('explain rest vs graphql')
  })
})

describe('general-answer-cache matching precision (zero false collisions)', () => {
  it('matches exact normalized repeats and polite wrapper variants in O(1)', () => {
    const entries = [makeEntry('What is the difference between CAPEX and OPEX?', 'CAPEX is capital expenditure; OPEX is operating expense.')]
    const q = buildGeneralCacheKey("Hey Metis, please tell me what's the difference between CAPEX and OPEX?", 'auto', 'off')
    const hit = matchGeneralCacheEntry(q, entries, 1_005_000)
    expect(hit?.matchKind).toBe('exact')
    expect(hit?.entry.answer).toContain('CAPEX')
  })

  it('matches close general paraphrases with identical entities', () => {
    const entries = [makeEntry('What is the difference between CAPEX and OPEX in accounting?', 'CAPEX vs OPEX explanation.')]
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
    expect(matchGeneralCacheEntry(buildGeneralCacheKey('What is the capital of Germany?', 'auto', 'off'), entries, 1_005_000)).toBeNull()
    expect(matchGeneralCacheEntry(buildGeneralCacheKey('What does HTTP 403 mean in REST APIs?', 'auto', 'off'), entries, 1_005_000)).toBeNull()
    expect(matchGeneralCacheEntry(buildGeneralCacheKey('What is mitosis in biology?', 'auto', 'off'), entries, 1_005_000)).toBeNull()
  })

  it('respects outputLanguage, caveman register, and TTL expiration', () => {
    const entries = [makeEntry('What is the difference between CAPEX and OPEX?', 'English answer', { lang: 'en', cav: 'off', createdAt: 1000 })]
    expect(matchGeneralCacheEntry(buildGeneralCacheKey('What is the difference between CAPEX and OPEX?', 'fr', 'off'), entries, 2000)).toBeNull()
    expect(matchGeneralCacheEntry(buildGeneralCacheKey('What is the difference between CAPEX and OPEX?', 'en', 'full'), entries, 2000)).toBeNull()
    // Expired after 30 days
    expect(
      matchGeneralCacheEntry(buildGeneralCacheKey('What is the difference between CAPEX and OPEX?', 'en', 'off'), entries, 1000 + 31 * 86_400_000)
    ).toBeNull()
  })

  it('rejects error, refusal, and empty answers at write time', () => {
    expect(isCacheableGeneralAnswer('')).toBe(false)
    expect(isCacheableGeneralAnswer('ok')).toBe(false)
    expect(isCacheableGeneralAnswer('Sorry, I cannot access external files right now.')).toBe(false)
    expect(isCacheableGeneralAnswer('Connection issue: try again later.')).toBe(false)
    expect(isCacheableGeneralAnswer('CAPEX covers long-term capital investments; OPEX covers day-to-day operating costs.')).toBe(true)
    expect(estimateTokensForText('hello world!')).toBe(3)
  })
})
