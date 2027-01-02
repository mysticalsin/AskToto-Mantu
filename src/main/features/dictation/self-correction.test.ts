import { describe, expect, it } from 'vitest'
import { applySelfCorrections } from './self-correction'

describe('self-correction (V2)', () => {
  it('handles guarded inline 1-word repairs', () => {
    expect(applySelfCorrections('Meet Tuesday or Wednesday, sorry.')).toBe('Meet Wednesday.')
    expect(applySelfCorrections('Send it Monday, or rather Tuesday.')).toBe('Send it Tuesday.')
    expect(applySelfCorrections('Meet Tuesday, I mean Wednesday.')).toBe('Meet Wednesday.')
    expect(applySelfCorrections('Send Tuesday, no, Wednesday.')).toBe('Send Wednesday.')
    expect(applySelfCorrections('Ship Tuesday. Actually no Wednesday.')).toBe('Ship Wednesday.')
    expect(applySelfCorrections('Ship Tuesday. Actually no, Wednesday morning.')).toBe('Ship Wednesday morning.')
    expect(applySelfCorrections('By Friday, I mean Saturday, we need to ship.')).toBe('By Saturday, we need to ship.')
  })

  it('enforces false-positive vetoes on inline repairs', () => {
    // Identical X == Y
    expect(applySelfCorrections('Meet Monday, I mean Monday.')).toBe('Meet Monday, I mean Monday.')
    // Enumeration "yes, no, maybe"
    expect(applySelfCorrections('Answer yes, no, maybe.')).toBe('Answer yes, no, maybe.')
    // Multi-word noun phrase "red folder, I mean blue folder"
    expect(applySelfCorrections('Open the red folder, I mean blue folder.')).toBe(
      'Open the red folder, I mean blue folder.'
    )
    // Definitional "when I say X, I mean Y" and non-deadline "By X, I mean Y"
    expect(applySelfCorrections('When I say fast, I mean reliable.')).toBe('When I say fast, I mean reliable.')
    expect(applySelfCorrections('By fast, I mean reliable.')).toBe('By fast, I mean reliable.')
    // Cross-sentence boundary with >2 trailing words after Y
    expect(applySelfCorrections('Ship Tuesday. Actually no Wednesday is when we review the plan.')).toBe(
      'Ship Tuesday. Actually no Wednesday is when we review the plan.'
    )
    // Bare "no" without comma ("Sorry, no problem")
    expect(applySelfCorrections('Sorry, no problem at all.')).toBe('Sorry, no problem at all.')
  })

  it('collapses strictly whitelisted adjacent stutters while preserving non-whitelisted repeats and proper nouns', () => {
    expect(applySelfCorrections('the the report is ready')).toBe('the report is ready')
    expect(applySelfCorrections('The the report is ready')).toBe('The report is ready')
    expect(applySelfCorrections('a a an an example')).toBe('a an example')
    expect(applySelfCorrections("I I think we're we're ready and that's that's good")).toBe(
      "I think we're ready and that's good"
    )
    expect(applySelfCorrections('my my your your he he she she it it they they we we')).toBe(
      'my your he she it they we'
    )

    // Preserved non-whitelisted words and proper-noun case transitions
    expect(applySelfCorrections('She had had enough.')).toBe('She had had enough.')
    expect(applySelfCorrections('That was very very clear.')).toBe('That was very very clear.')
    expect(applySelfCorrections('No no please stay.')).toBe('No no please stay.')
    expect(applySelfCorrections('I watched the The Office episode.')).toBe('I watched the The Office episode.')
  })

  it('applies strong and weak phrase retractions with >=2 substantive words required for weak cues', () => {
    expect(applySelfCorrections('Send the draft to Bob, scratch that, send it to Alice.')).toBe('Send it to Alice.')
    expect(applySelfCorrections('Book Paris, strike that, book Lyon.')).toBe('Book Lyon.')
    expect(applySelfCorrections('Call legal, scrap that, call finance.')).toBe('Call finance.')
    expect(applySelfCorrections('Ship Monday, never mind, ship Wednesday.')).toBe('Ship Wednesday.')
    expect(applySelfCorrections('Deploy now, cancel that, deploy tomorrow.')).toBe('Deploy tomorrow.')
    expect(applySelfCorrections('Use plan A, forget that, use plan B.')).toBe('Use plan B.')

    // Preserves earlier sentences before the retracted one
    expect(applySelfCorrections('Hi team. Send the budget Monday, scratch that, send the forecast Tuesday.')).toBe(
      'Hi team. Send the forecast Tuesday.'
    )

    // Strong cue with nothing after retracts the clause cleanly
    expect(applySelfCorrections('Hi team. Send it to Bob, scratch that.')).toBe('Hi team.')
    // Leading "Never mind" with nothing before it stays intact
    expect(applySelfCorrections('Never mind, I found the file.')).toBe('Never mind, I found the file.')

    // A cue inside an ordinary sentence is not a command: the words stay.
    for (const sentence of [
      'Please do not scratch that paint when you move it.',
      'If we cancel that order we lose the discount.',
      'Do not forget that the report is due on Friday.',
      'I will never mind a short delay.',
      'Legal asked us to strike that clause from the contract.',
      'They plan to scrap that project next quarter.',
      'Thanks for the update. Please cancel that subscription today.',
      'It is hard to forget that meeting.',
      'I will never forget that.',
      'There is no wait at the counter today.'
    ]) {
      expect(applySelfCorrections(sentence)).toBe(sentence)
    }

    // Weak cues: >=2 substantive replacement words
    expect(applySelfCorrections("Let's meet at the cafe, no wait, let's stay in the office.")).toBe(
      "Let's stay in the office."
    )
    expect(applySelfCorrections('Leave at five, wait actually, leave at six thirty.')).toBe('Leave at six thirty.')
    expect(applySelfCorrections('Pick option A, sorry no, pick option B instead.')).toBe('Pick option B instead.')
    // Weak cue with only 1 replacement word does NOT retract the whole clause
    expect(applySelfCorrections('We should ship today, no wait, tomorrow.')).toBe(
      'We should ship today, no wait, tomorrow.'
    )
  })
})
