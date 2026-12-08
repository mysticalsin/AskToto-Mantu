import { describe, expect, it } from 'vitest'
import { assistPipelineOptions, createAssistTurnContext } from './dictation-assist-hooks'
import { runDictationPipeline } from './dictation-pipeline'
import { repairScreenNameSpelling } from './entity-spelling'
import { MAX_CONTACTS_NAME_ENTRIES, applySmartAutoLists, createContactsNameIndex } from './smart-lists'

describe('smart-lists & ContactsNameIndex (C6)', () => {
  describe('applySmartAutoLists', () => {
    it('formats spoken ordinal lists cleanly', () => {
      expect(applySmartAutoLists('first review the deck, second confirm pricing, third send the email')).toBe(
        '1. Review the deck\n2. Confirm pricing\n3. Send the email'
      )
      expect(applySmartAutoLists('first review the deck, second confirm pricing, and third send the email')).toBe(
        '1. Review the deck\n2. Confirm pricing\n3. Send the email'
      )
      expect(applySmartAutoLists('Action items: first check logs, second notify client')).toBe(
        'Action items:\n1. Check logs\n2. Notify client'
      )
    })

    it('formats spoken "number 1 ... number 2 ..." lists cleanly', () => {
      expect(applySmartAutoLists('number 1 check the logs, number 2 restart the service')).toBe(
        '1. Check the logs\n2. Restart the service'
      )
      expect(applySmartAutoLists('number one review scope, number two lock pricing')).toBe(
        '1. Review scope\n2. Lock pricing'
      )
    })

    it('skips multiline text, rejects long preambles (> 3 words), and rejects empty items', () => {
      expect(applySmartAutoLists('first review the deck\nsecond confirm pricing')).toBe(
        'first review the deck\nsecond confirm pricing'
      )
      expect(applySmartAutoLists('first second left')).toBe('first second left')
      expect(applySmartAutoLists('We should probably handle this first, second we can check later')).toBe(
        'We should probably handle this first, second we can check later'
      )
      expect(applySmartAutoLists('This is the first time we met')).toBe('This is the first time we met')
    })
  })

  describe('createContactsNameIndex', () => {
    it('deduplicates case-insensitively, enforces the 500-entry cap, and feeds entity-spelling', () => {
      const index = createContactsNameIndex()
      expect(MAX_CONTACTS_NAME_ENTRIES).toBe(500)
      expect(index.add('Kylie Moreau')).toBe(true)
      expect(index.add('  kylie   moreau  ')).toBe(false)
      expect(index.has('KYLIE MOREAU')).toBe(true)
      expect(index.lookup('kylie moreau')).toBe('Kylie Moreau')
      expect(index.size()).toBe(1)

      // Fill past 500 cap
      for (let i = 0; i < 600; i += 1) {
        index.add(`Person${i} Example${i}`)
      }
      expect(index.size()).toBe(500)

      // Feeds cleanly into repairScreenNameSpelling via matchVisibleNames
      const candidates = index.matchVisibleNames('Please email Kailee about the Q4 deck')
      expect(candidates).toContain('Kylie Moreau')
      expect(repairScreenNameSpelling('Please email Kailee about the Q4 deck', candidates)).toBe(
        'Please email Kylie about the Q4 deck'
      )
    })
  })

  describe('dictation-pipeline & assist-hooks wiring (C3/C4/C6)', () => {
    it('runs seamRepair, pause segmentation, and autoLists cleanly through runDictationPipeline', () => {
      const seams = runDictationPipeline('check the trans cription and iwanttosendtheemail to mail@example. com', {
        language: 'en',
        seamRepair: true
      })
      expect(seams.kind).toBe('text')
      if (seams.kind === 'text') {
        expect(seams.text).toBe('Check the transcription and i want to send the email to mail@example.com')
      }

      const list = runDictationPipeline('first review the deck, second confirm pricing, third send the email', {
        language: 'en',
        autoLists: true
      })
      expect(list.kind).toBe('text')
      if (list.kind === 'text') {
        expect(list.text).toBe('1. Review the deck\n2. Confirm pricing\n3. Send the email')
      }

      const paused = runDictationPipeline('hello team next topic', {
        language: 'en',
        wordTimings: [
          { word: 'hello', start: 0.0, end: 0.3 },
          { word: 'team', start: 0.35, end: 0.6 },
          { word: 'next', start: 2.5, end: 2.8 },
          { word: 'topic', start: 2.85, end: 3.1 }
        ]
      })
      expect(paused.kind).toBe('text')
      if (paused.kind === 'text') {
        expect(paused.text).toBe('Hello team.\n\nNext topic')
      }
    })

    it('enables autoLists and seamRepair in assistPipelineOptions except on verbatim or explicit opt-out', () => {
      const ctx = createAssistTurnContext(
        'turn-1',
        1000,
        {
          appId: 'com.microsoft.Outlook',
          processInstanceId: 'pid-1',
          windowId: 'w-1',
          elementId: 'e-1',
          focusRevision: 1,
          selectionRevision: 1,
          documentRevision: 'd-1',
          editable: true,
          secure: false,
          observedAtMs: 1000
        },
        'en'
      )
      const contacts = createContactsNameIndex()
      contacts.add('Kylie Moreau')

      const enabled = assistPipelineOptions(
        { contactsIndex: contacts, readSettings: () => ({ autoLists: true }) },
        ctx
      )
      expect(enabled.autoLists).toBe(true)
      expect(enabled.seamRepair).toBe(true)
      expect(enabled.visibleNames).toEqual(['Kylie Moreau'])

      const optedOut = assistPipelineOptions(
        { readSettings: () => ({ autoLists: false }) },
        ctx
      )
      expect(optedOut.autoLists).toBeUndefined()
      expect(optedOut.seamRepair).toBeUndefined()

      const verbatim = assistPipelineOptions(
        { readSettings: () => ({ autoLists: true, polishLevels: { email: 'verbatim' } }) },
        ctx
      )
      expect(verbatim.autoLists).toBeUndefined()
      expect(verbatim.seamRepair).toBeUndefined()
    })
  })
})
