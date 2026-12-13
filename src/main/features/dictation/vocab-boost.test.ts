import { describe, expect, it } from 'vitest'
import { boostDomainVocabulary, vocabSoundKey } from './vocab-boost'

describe('vocab-boost', () => {
  const dictionary = ['Amaris', 'ExCom', 'MEDDPICC', 'Mantu', 'Métis', 'iOS']
  const brainEntities = ['Mantu Group', 'GraphQL', 'Amaris Consulting']

  it('repairs split-token ASR errors across dictionary and Brain terms', () => {
    expect(boostDomainVocabulary('We presented am aris at the ex com review', { dictionary })).toBe(
      'We presented Amaris at the ExCom review'
    )
    expect(boostDomainVocabulary('Run med pic before bidding', { dictionary })).toBe('Run MEDDPICC before bidding')
    expect(boostDomainVocabulary('Run med pick qualification today', { dictionary })).toBe(
      'Run MEDDPICC qualification today'
    )
    expect(boostDomainVocabulary('Welcome to mantu group and amaris consulting', { brainEntities })).toBe(
      'Welcome to Mantu Group and Amaris Consulting'
    )
  })

  it('repairs single-token near-homophones and restores canonical casing', () => {
    expect(boostDomainVocabulary('Check with amarys and exkom on medpicc', { dictionary })).toBe(
      'Check with Amaris and ExCom on MEDDPICC'
    )
    expect(boostDomainVocabulary('Metis uses graphql locally', { dictionary, brainEntities })).toBe(
      'Métis uses GraphQL locally'
    )
  })

  it('protects URLs, emails, handles, common prose, and ambiguous matches', () => {
    const urlText = 'Email amarys@amaris.com or visit https://excom.example.com and ping @amarys'
    expect(boostDomainVocabulary(urlText, { dictionary })).toBe(urlText)

    // Ambiguous near-homophones stay untouched instead of guessing.
    expect(boostDomainVocabulary('Ask katrin about the plan', { dictionary: ['Karyn', 'Karin'] })).toBe(
      'Ask katrin about the plan'
    )

    // Common prose words are never hijacked by near-homophone rules.
    expect(boostDomainVocabulary('Check the market report in the meeting', { dictionary: ['Markt', 'Meetyng'] })).toBe(
      'Check the market report in the meeting'
    )
  })

  it('respects short-term length guard and sentence-initial capitalization', () => {
    expect(boostDomainVocabulary('Ios works fine', { dictionary: ['iOS'] })).toBe('Ios works fine')
    expect(boostDomainVocabulary('Graphql runs fast', { dictionary: ['graphql'] })).toBe('Graphql runs fast')
    expect(vocabSoundKey('MEDDPICC')).toBe(vocabSoundKey('medpic'))
  })
})
