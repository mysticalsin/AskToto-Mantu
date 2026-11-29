import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  LISTEN_TO_ABSENT,
  audioChoiceLine,
  listenToChoicesAbsent,
  listenToSectionDesc,
  spellKnownNamesDesc,
  vocabCorrectionsNote,
  liveTranscriptDesc,
  instantSuggestionsNote,
  quietModeHelp,
  speakerSoundsAbsent,
  spokenLanguageHint,
  autoAnswerDesc,
  preloadScreenControl,
  preloadScreenOffHint,
  reviewTranscriptRow
} from './AudioTab'

describe('Auto-answer', () => {
  it('puts the blocker in the page when the switch cannot run', () => {
    const src = readFileSync(new URL('./AudioTab.tsx', import.meta.url), 'utf8')
    expect(src).toContain('Auto-answer. {autoAnswerDesc({ noMic: micKnown, canDraft })}')
    expect(src).toContain('Show live transcript. {liveTranscriptDesc(true)}')
    expect(src).toContain('Show full transcript in review. {review.desc}')
    expect(src).toContain('Instant suggestions. {instantNote}')
  })

  it('names one blocker, the microphone before the missing AI', () => {
    expect(autoAnswerDesc({ noMic: null, canDraft: true })).toBe(
      'Checking whether a microphone is connected.'
    )
    expect(autoAnswerDesc({ noMic: null, canDraft: true })).not.toContain('Draft a reply')
    expect(autoAnswerDesc({ noMic: true, canDraft: false })).toBe(
      'No microphone was found, so a reply cannot start.'
    )
    expect(autoAnswerDesc({ noMic: true, canDraft: true })).not.toContain('AI')
    expect(autoAnswerDesc({ noMic: false, canDraft: false })).toBe(
      'No AI is connected, so this cannot draft a reply.'
    )
    expect(autoAnswerDesc({ noMic: false, canDraft: true })).toBe(
      'Draft a reply the moment they ask a question.'
    )
  })
})

describe('Speaker sounds', () => {
  it('names the three sounds that cannot play', () => {
    expect(speakerSoundsAbsent()).toBe(
      'This computer has no speaker output, so the recording chime, sound cues, and interface sounds cannot play.'
    )
  })
})

describe('Quiet mode help', () => {
  it('follows the choice', () => {
    expect(quietModeHelp('off')).toBe('Métis does not stay quiet.')
    expect(quietModeHelp('always')).toBe('Métis stays quiet all the time.')
    expect(quietModeHelp('calls-and-screen-sharing')).toBe('Stay quiet during calls and screen sharing')
  })
})

describe('Instant suggestions', () => {
  it('names one blocker, the missing AI before the missing microphone', () => {
    expect(instantSuggestionsNote({ canPrepare: true, noMic: null })).toBe(
      'Checking whether a microphone is connected.'
    )
    expect(instantSuggestionsNote({ canPrepare: true, noMic: null })).not.toContain('meeting')
    expect(instantSuggestionsNote({ canPrepare: false, noMic: true })).toBe(
      'No AI is connected, so this cannot prepare a reply.'
    )
    expect(instantSuggestionsNote({ canPrepare: true, noMic: true })).toBe(
      'No microphone was found, so a live meeting cannot prepare a reply.'
    )
    expect(instantSuggestionsNote({ canPrepare: true, noMic: false })).toBeNull()
  })
})

describe('Spoken language hint', () => {
  it('does not describe a meeting when nothing can be heard', () => {
    expect(spokenLanguageHint('parakeet', true)).toBe(
      'No microphone or speaker was found, so there is no spoken language to detect.'
    )
    expect(spokenLanguageHint('whisper', true)).not.toContain('meeting')
  })

  it('keeps the engine explanation when something can be heard', () => {
    expect(spokenLanguageHint('parakeet', false)).toContain('that meeting uses Whisper')
    expect(spokenLanguageHint('whisper', false)).toContain('including during a meeting')
  })
})

describe('Listen to choices', () => {
  it('hides the three choices only when both devices are known to be missing', () => {
    expect(listenToChoicesAbsent(null)).toBe(false)
    expect(listenToChoicesAbsent({ input: 1, output: 0 })).toBe(false)
    expect(listenToChoicesAbsent({ input: 0, output: 1 })).toBe(false)
    expect(listenToChoicesAbsent({ input: 0, output: 0 })).toBe(true)
    expect(LISTEN_TO_ABSENT).toBe('No microphone or speaker was found, so there is no audio to choose.')
  })

  it('does not say vocabulary corrections are applied when there is no audio', () => {
    expect(vocabCorrectionsNote(true)).toBe(
      'No microphone or speaker was found, so these corrections are not applied to a meeting yet.'
    )
    expect(vocabCorrectionsNote(false)).toBeNull()
    expect(spellKnownNamesDesc(true)).not.toContain('Uses names from saved meetings')
    expect(spellKnownNamesDesc(true)).toContain('not used yet')
    expect(spellKnownNamesDesc(null)).toBe('Checking whether a microphone or speaker is connected.')
    expect(spellKnownNamesDesc(null)).not.toContain('Uses names from saved meetings')
    expect(spellKnownNamesDesc(false)).toContain('Uses names from saved meetings')
  })

  it('does not say a meeting is transcribed when there is no audio to choose', () => {
    expect(listenToSectionDesc(true)).toBe(LISTEN_TO_ABSENT)
    expect(listenToSectionDesc(true)).not.toContain('transcribes')
    expect(listenToSectionDesc(null)).toBe('Checking whether a microphone or speaker is connected.')
    expect(listenToSectionDesc(null)).not.toContain('transcribes')
    expect(listenToSectionDesc(false)).toBe('Whose audio Métis transcribes during a meeting.')
  })
})

describe('Listen to choice lines', () => {
  it('names a missing microphone or speaker instead of describing a capture that cannot run', () => {
    const none = { input: 0, output: 0 }
    expect(audioChoiceLine('both', 'Needs a microphone and this computer’s speaker output', none)).toBe(
      'No microphone or speaker was found.'
    )
    expect(audioChoiceLine('system', 'Uses this computer’s speaker output', none)).toBe('No speaker was found.')
    expect(audioChoiceLine('mic', 'Needs a microphone', none)).toBe('No microphone was found.')
  })

  it('keeps the requirement while the device list is still unknown or the devices are present', () => {
    expect(audioChoiceLine('system', 'Uses this computer’s speaker output', null)).toBe(
      'Uses this computer’s speaker output'
    )
    expect(audioChoiceLine('mic', 'Needs a microphone', { input: 1, output: 0 })).toBe('Needs a microphone')
    expect(audioChoiceLine('both', 'Needs Mic + Screen Recording', { input: 1, output: 1 })).toBe(
      'Needs Mic + Screen Recording'
    )
  })

  it('keeps the review transcript off when nothing can be heard, and does not call that an organisation lock', () => {
    const held = reviewTranscriptRow({ savedOn: true, noAudio: true, managed: false })
    expect(held).toEqual({
      on: false,
      disabled: true,
      managedChip: false,
      writes: false,
      desc: 'No microphone or speaker was found, so there is no transcript to show when a meeting ends.'
    })
    expect(reviewTranscriptRow({ savedOn: true, noAudio: true, managed: true }).managedChip).toBe(true)
    expect(reviewTranscriptRow({ savedOn: true, noAudio: null, managed: false }).desc).toBe(
      'Checking whether a microphone or speaker is connected.'
    )
    expect(reviewTranscriptRow({ savedOn: true, noAudio: null, managed: false }).on).toBe(false)
    expect(reviewTranscriptRow({ savedOn: true, noAudio: false, managed: false })).toEqual({
      on: true,
      disabled: false,
      managedChip: false,
      writes: true,
      desc: 'Shows the full transcript when the meeting ends. Off leaves the summary, with the transcript one click away.'
    })
    expect(reviewTranscriptRow({ savedOn: false, noAudio: false, managed: true })).toMatchObject({
      on: false,
      disabled: true,
      managedChip: true,
      writes: false
    })
  })

  it('does not offer a live transcript when nothing can be heard', () => {
    expect(liveTranscriptDesc(true)).toBe(
      'No microphone or speaker was found, so there is no live transcript to show.'
    )
    expect(liveTranscriptDesc(false)).toBe(
      'Shows the transcript next to suggested replies. Off leaves only the replies.'
    )
  })

  it('does not promise that preloading the screen will read it when there is no reader', () => {
    expect(preloadScreenOffHint(true)).toBe(
      'This stays off. The screen reader is not on this computer.'
    )
    expect(preloadScreenOffHint(false)).toMatch(/when you switch windows/)
  })

  it('keeps preload off when the reader is missing, and does not call that an organisation lock (COMPUTER-AC-24)', () => {
    const held = preloadScreenControl({ savedOn: true, readerOff: true, managed: false })
    expect(held).toEqual({ on: false, disabled: true, managedChip: false, writes: false })
    expect(preloadScreenOffHint(true)).toBe('This stays off. The screen reader is not on this computer.')
    expect(preloadScreenControl({ savedOn: true, readerOff: true, managed: true }).managedChip).toBe(true)
    expect(preloadScreenControl({ savedOn: true, readerOff: false, managed: false })).toEqual({
      on: true,
      disabled: false,
      managedChip: false,
      writes: true
    })
    expect(preloadScreenControl({ savedOn: false, readerOff: false, managed: true })).toEqual({
      on: false,
      disabled: true,
      managedChip: true,
      writes: true
    })
  })
})
