import { describe, expect, it } from 'vitest'
import { applyQuestionInference } from './question-inference'

describe('question-inference (V3)', () => {
  it('infers question marks on tag questions', () => {
    expect(applyQuestionInference('We ship on Friday, right.')).toBe('We ship on Friday, right?')
    expect(applyQuestionInference('That matches the brief, correct.')).toBe('That matches the brief, correct?')
    expect(applyQuestionInference('You got the invite, okay')).toBe('You got the invite, okay?')
    expect(applyQuestionInference('Everything looks good, ok.')).toBe('Everything looks good, ok?')
    expect(applyQuestionInference('You saw the deck, yeah')).toBe('You saw the deck, yeah?')
  })

  it('infers question marks on inverted and noun-headed WH-questions while vetoing embedded predicates', () => {
    expect(applyQuestionInference('What is the latest status.')).toBe('What is the latest status?')
    expect(applyQuestionInference('Where are we meeting tomorrow')).toBe('Where are we meeting tomorrow?')
    expect(applyQuestionInference('When will the release ship.')).toBe('When will the release ship?')
    expect(applyQuestionInference('Why did the build fail.')).toBe('Why did the build fail?')
    expect(applyQuestionInference('How can we reduce latency.')).toBe('How can we reduce latency?')
    expect(applyQuestionInference('What time is the review.')).toBe('What time is the review?')
    expect(applyQuestionInference('How many people are joining.')).toBe('How many people are joining?')
    expect(applyQuestionInference('Which version should we deploy.')).toBe('Which version should we deploy?')
    expect(applyQuestionInference("What's the timeline.")).toBe("What's the timeline?")

    // Embedded predicates stay declarative
    expect(applyQuestionInference('What matters is speed.')).toBe('What matters is speed.')
    expect(applyQuestionInference('What we need is more time.')).toBe('What we need is more time.')
    expect(applyQuestionInference('What really counts is quality.')).toBe('What really counts is quality.')
    expect(applyQuestionInference('When the build finishes, let me know.')).toBe(
      'When the build finishes, let me know.'
    )
    expect(applyQuestionInference('What a great outcome.')).toBe('What a great outcome.')
  })

  it('infers question marks on positive auxiliary inversions and applies fail-closed vetoes', () => {
    expect(applyQuestionInference('Can you send the deck.')).toBe('Can you send the deck?')
    expect(applyQuestionInference('Could we move this to Thursday')).toBe('Could we move this to Thursday?')
    expect(applyQuestionInference('Will Alice join the call.')).toBe('Will Alice join the call?')
    expect(applyQuestionInference('Would that work for your team.')).toBe('Would that work for your team?')
    expect(applyQuestionInference('Should we ping finance.')).toBe('Should we ping finance?')
    expect(applyQuestionInference('Is the environment ready.')).toBe('Is the environment ready?')
    expect(applyQuestionInference('Are you free at noon')).toBe('Are you free at noon?')
    expect(applyQuestionInference('Did Tony approve the budget.')).toBe('Did Tony approve the budget?')
    expect(applyQuestionInference('Do you have the slides.')).toBe('Do you have the slides?')
    expect(applyQuestionInference('Have you reviewed the PR.')).toBe('Have you reviewed the PR?')
    expect(applyQuestionInference('May I ask a quick question.')).toBe('May I ask a quick question?')

    // Fail-closed vetoes
    expect(applyQuestionInference('Do it right away.')).toBe('Do it right away.')
    expect(applyQuestionInference('Do not merge yet.')).toBe('Do not merge yet.')
    expect(applyQuestionInference('Will Smith won an award.')).toBe('Will Smith won an award.')
    expect(applyQuestionInference('Will Smith is attending.')).toBe('Will Smith is attending.')
    expect(applyQuestionInference('May I need to restart.')).toBe('May I need to restart.')
    expect(applyQuestionInference("Don't you worry about it.")).toBe("Don't you worry about it.")
    expect(applyQuestionInference('Had the meeting earlier.')).toBe('Had the meeting earlier.')
    expect(applyQuestionInference('Have a great weekend.')).toBe('Have a great weekend.')
    expect(applyQuestionInference('Should you need help, call me.')).toBe('Should you need help, call me.')
  })

  it('infers question marks on uninverted WH-subject questions', () => {
    expect(applyQuestionInference('Who called.')).toBe('Who called?')
    expect(applyQuestionInference('What happened.')).toBe('What happened?')
    expect(applyQuestionInference('Who sent the proposal')).toBe('Who sent the proposal?')
    expect(applyQuestionInference('What caused the regression.')).toBe('What caused the regression?')
    expect(applyQuestionInference('What happened was unexpected.')).toBe('What happened was unexpected.')
  })

  it('preserves abbreviation periods, ellipses, and existing question or exclamation marks', () => {
    expect(applyQuestionInference('Are you in the U.S.')).toBe('Are you in the U.S.?')
    expect(applyQuestionInference('Did you bring pens, paper, etc.')).toBe('Did you bring pens, paper, etc.?')
    expect(applyQuestionInference('Is Dr. Smith available.')).toBe('Is Dr. Smith available?')
    expect(applyQuestionInference('Are you sure...')).toBe('Are you sure...')
    expect(applyQuestionInference('Are you sure..')).toBe('Are you sure..')
    expect(applyQuestionInference('Are you ready?')).toBe('Are you ready?')
    expect(applyQuestionInference('Can you believe it!')).toBe('Can you believe it!')
    expect(applyQuestionInference('Thanks for the update. Can you send the deck.')).toBe(
      'Thanks for the update. Can you send the deck?'
    )
  })
})
