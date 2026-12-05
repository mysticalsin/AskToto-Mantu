import { describe, expect, it } from 'vitest'
import {
  applyLiveSpokenAttendeeBindings,
  resolveLiveSpokenAttendeeBindings,
  type LiveSpokenClueLine
} from './live-speaker-clues'

const T0 = 1_796_050_000_000
const ATTENDEES = ['Nia Quill', 'Orin Pell', 'Sera Voss']

function turn(
  speaker: 'you' | 'them',
  text: string,
  sec: number,
  name?: string,
  extra: Partial<LiveSpokenClueLine> = {}
): LiveSpokenClueLine {
  return { speaker, text, t: T0 + sec * 1_000, ...(name ? { name } : {}), ...extra }
}

describe('resolveLiveSpokenAttendeeBindings', () => {
  it('binds a speaker cluster when greeted or addressed by name and they reply next', () => {
    const lines = [
      turn('you', 'Hi Orin, can you share the timeline?', 0),
      turn('them', 'Sure, Q3 is on track.', 3, 'Speaker 2')
    ]
    const bindings = resolveLiveSpokenAttendeeBindings(lines, ATTENDEES)
    expect(bindings).toEqual(new Map([['Speaker 2', 'Orin Pell']]))

    const applied = applyLiveSpokenAttendeeBindings(lines, ATTENDEES)
    expect(applied.lines[1]?.name).toBe('Orin Pell')
  })

  it('supports Thanks and trailing/leading vocative addresses against known attendees', () => {
    const lines = [
      turn('you', 'What do you think, Nia?', 0),
      turn('them', 'Looks solid to me.', 4, 'Speaker 1'),
      turn('them', 'Thanks Sera, appreciate the update.', 8, 'Speaker 1'),
      turn('them', 'Happy to help!', 11, 'Speaker 2'),
      turn('you', 'Orin, do you have the numbers?', 15),
      turn('them', 'Sending them now.', 19, 'Speaker 3')
    ]
    const bindings = resolveLiveSpokenAttendeeBindings(lines, ATTENDEES)
    expect(bindings).toEqual(
      new Map([
        ['Speaker 1', 'Nia Quill'],
        ['Speaker 2', 'Sera Voss'],
        ['Speaker 3', 'Orin Pell']
      ])
    )
  })

  it('refuses ambiguous first names when two attendees share the given name', () => {
    const lines = [
      turn('you', 'Hi Nia, could you walk us through this?', 0),
      turn('them', 'Sure, starting with slide one.', 2, 'Speaker 1')
    ]
    expect(resolveLiveSpokenAttendeeBindings(lines, ['Nia Quill', 'Nia Moss'])).toEqual(new Map())
  })

  it('respects the 20s and 2-turn adjacent window and ignores intervened turns', () => {
    const tooLate = [turn('you', 'Hi Orin, ready?', 0), turn('them', 'Yes, ready.', 25, 'Speaker 2')]
    expect(resolveLiveSpokenAttendeeBindings(tooLate, ATTENDEES)).toEqual(new Map())

    const intervened = [
      turn('you', 'Hi Orin, ready?', 0),
      turn('them', 'Wait one second.', 2, 'Speaker 1'),
      turn('them', 'Go ahead.', 4, 'Speaker 2')
    ]
    // Speaker 1 answered first, not Speaker 2.
    expect(resolveLiveSpokenAttendeeBindings(intervened, ATTENDEES).get('Speaker 2')).toBeUndefined()
  })

  it('never overrides user-locked speakers or steals an already-assigned attendee name', () => {
    const lockedByState = [
      turn('you', 'Hi Orin, can you share?', 0),
      turn('them', 'Actually this is me.', 3, 'Speaker 2', { nameState: 'corrected-by-user' })
    ]
    expect(resolveLiveSpokenAttendeeBindings(lockedByState, ATTENDEES)).toEqual(new Map())

    const lockedBySet = [turn('you', 'Hi Orin, can you share?', 0), turn('them', 'Sure thing.', 3, 'Speaker 2')]
    expect(resolveLiveSpokenAttendeeBindings(lockedBySet, ATTENDEES, new Set(['Speaker 2']))).toEqual(new Map())

    const alreadyAssigned = [
      turn('them', 'Morning everyone.', 0, 'Orin Pell'),
      turn('you', 'Thanks Orin, anything else?', 3),
      turn('them', 'One quick point.', 5, 'Speaker 2')
    ]
    expect(resolveLiveSpokenAttendeeBindings(alreadyAssigned, ATTENDEES)).toEqual(new Map())
  })

  it('resolves multilingual self-intros from Turn 1, French handoffs, ad-hoc calls, and live N-1 elimination', () => {
    // Ad-hoc call without calendar attendees still resolves Turn-1 self-intro immediately
    const adHoc = [turn('them', "Hi everyone, I'm Sarah Chen. Let's get started.", 0, 'Speaker 1')]
    expect(resolveLiveSpokenAttendeeBindings(adHoc, [])).toEqual(new Map([['Speaker 1', 'Sarah Chen']]))

    // French 3-speaker meeting: self-intro + French Merci/à toi handoff + live N-1 elimination
    const frAttendees = ['Amélie Tremblay', 'Thomas Lefèvre', 'Jacques Moreau']
    const frLines = [
      turn('them', 'Bonjour à tous, je suis Amélie. On commence le point projet.', 0, 'Speaker 1'),
      turn('them', 'Merci Thomas, à toi pour la latence audio.', 6, 'Speaker 1'),
      turn('them', 'La latence est nulle en direct.', 10, 'Speaker 2'),
      turn('them', 'Aucune empreinte vocale externe sur le disque.', 16, 'Speaker 3')
    ]
    expect(resolveLiveSpokenAttendeeBindings(frLines, frAttendees)).toEqual(
      new Map([
        ['Speaker 1', 'Amélie Tremblay'],
        ['Speaker 2', 'Thomas Lefèvre'],
        ['Speaker 3', 'Jacques Moreau']
      ])
    )
  })
})
