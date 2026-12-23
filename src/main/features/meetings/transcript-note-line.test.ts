import { describe, expect, it } from 'vitest'
import { participantsFromLines } from './transcript-format'

describe("the app's own note in a transcript", () => {
  it('is not a participant', () => {
    expect(
      participantsFromLines([
        { speaker: 'you' },
        { speaker: 'unknown', name: 'Note' },
        { speaker: 'them', name: 'Alex Norvane' }
      ])
    ).toEqual(['You', 'Them (Alex Norvane)'])
  })

  it('leaves a person whose name is Note alone', () => {
    expect(participantsFromLines([{ speaker: 'them', name: 'Note' }])).toEqual(['Them (Note)'])
  })
})
