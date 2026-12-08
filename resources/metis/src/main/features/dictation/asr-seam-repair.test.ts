import { describe, expect, it } from 'vitest'
import { repairCollapsedRuns, repairFragmentedWords, repairSeamCasing } from './asr-seam-repair'

describe('asr-seam-repair (C4)', () => {
  describe('repairCollapsedRuns', () => {
    it('repairs broken email domain spacing without gluing following sentences', () => {
      expect(repairCollapsedRuns('Send to mail@example. com')).toBe('Send to mail@example.com')
      expect(repairCollapsedRuns('Reach me at user@company. co. uk')).toBe('Reach me at user@company.co.uk')
      expect(repairCollapsedRuns('Email mail@example.com. Tomorrow we meet')).toBe(
        'Email mail@example.com. Tomorrow we meet'
      )
    })

    it('splits glued SentencePiece runs and glued email prefixes via DP word-break', () => {
      expect(repairCollapsedRuns('iwanttosendtheemail')).toBe('i want to send the email')
      expect(repairCollapsedRuns('Iwanttousemyemail@example.com')).toBe('I want to use my email@example.com')
      expect(repairCollapsedRuns('weshouldreviewthedeck today')).toBe('we should review the deck today')
    })

    it('skips URLs, paths, handles, camelCase identifiers, single long words, and CJK/Thai', () => {
      expect(repairCollapsedRuns('Visit https://iwanttosendtheemail.com/test')).toBe(
        'Visit https://iwanttosendtheemail.com/test'
      )
      expect(repairCollapsedRuns('Open /Users/iwanttosendtheemail/doc.txt')).toBe(
        'Open /Users/iwanttosendtheemail/doc.txt'
      )
      expect(repairCollapsedRuns('Ping @iwanttosendtheemail')).toBe('Ping @iwanttosendtheemail')
      expect(repairCollapsedRuns('Call getUserEmailAddress now')).toBe('Call getUserEmailAddress now')
      expect(repairCollapsedRuns('internationalization implementation')).toBe('internationalization implementation')
      expect(repairCollapsedRuns('我想要发送电子邮件今天晚上')).toBe('我想要发送电子邮件今天晚上')
      expect(repairCollapsedRuns('iwanttosendtheemail', ['iwanttosendtheemail'])).toBe('iwanttosendtheemail')
    })
  })

  describe('repairFragmentedWords', () => {
    it('merges common ASR subword splits and known terms', () => {
      expect(repairFragmentedWords('Check the trans cription and docu mentation')).toBe(
        'Check the transcription and documentation'
      )
      expect(repairFragmentedWords('Trans cription finished')).toBe('Transcription finished')
      expect(repairFragmentedWords('Deploy on kuber netes', ['Kubernetes'])).toBe('Deploy on Kubernetes')
      // Real two-word English phrase stays intact
      expect(repairFragmentedWords('flying in formation')).toBe('flying in formation')
    })

    it('drops clipped-prefix false starts while excluding a/i/o and uppercase labels', () => {
      expect(repairFragmentedWords('the t total is ready')).toBe('the total is ready')
      expect(repairFragmentedWords('we s should ship')).toBe('we should ship')
      expect(repairFragmentedWords('Plan B before launch')).toBe('Plan B before launch')
      expect(repairFragmentedWords('vitamin D deficiency')).toBe('vitamin D deficiency')
      expect(repairFragmentedWords('a apple and I imagine')).toBe('a apple and I imagine')
    })
  })

  describe('repairSeamCasing', () => {
    it('drops capitalized decode-window repeats', () => {
      expect(repairSeamCasing('how we How we built it')).toBe('how we built it')
      expect(repairSeamCasing('We should We should confirm')).toBe('We should confirm')
      expect(repairSeamCasing('this This works')).toBe('this works')
    })

    it('repairs stray mid-sentence capitals while preserving I, A, and consecutive Proper Nouns', () => {
      expect(repairSeamCasing('We talked About the plan For tomorrow')).toBe(
        'We talked about the plan for tomorrow'
      )
      expect(repairSeamCasing('I think A clear plan helps')).toBe('I think A clear plan helps')
      expect(repairSeamCasing('We met John Smith at Bank Of America')).toBe(
        'We met John Smith at Bank Of America'
      )
      expect(repairSeamCasing('Read The New York Times today')).toBe('Read The New York Times today')
    })
  })
})
