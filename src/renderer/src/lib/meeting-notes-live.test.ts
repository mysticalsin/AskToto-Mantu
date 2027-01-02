import { afterEach, describe, expect, it, vi } from 'vitest'
import { meetingNotes } from './meeting-notes-live'

const sent: Array<{ startedAt: number; notes: string[] }> = []
const main = (ok: boolean): void => {
  vi.stubGlobal('window', {
    toto: {
      meetingNotesSet: async (report: { startedAt: number; notes: string[] }) => {
        sent.push(report)
        return ok
      }
    }
  })
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => {
  meetingNotes.leave()
  sent.length = 0
  vi.unstubAllGlobals()
})

describe('the scratchpad of a meeting', () => {
  it('keeps a note written between meetings for the next one, and is empty after it', async () => {
    main(true)
    meetingNotes.add('bring the price list')
    expect(meetingNotes.get()).toEqual({ notes: ['bring the price list'], saved: false })
    expect(sent).toEqual([])
    meetingNotes.attach(100)
    await settle()
    expect(sent).toEqual([{ startedAt: 100, notes: ['bring the price list'] }])
    expect(meetingNotes.get().saved).toBe(true)
    meetingNotes.leave()
    expect(meetingNotes.get().notes).toEqual([])
    meetingNotes.attach(200)
    expect(meetingNotes.get().notes).toEqual([])
    expect(sent).toHaveLength(1)
  })

  it('says saved only when main has the notes, and sends again at the next tick', async () => {
    main(false)
    meetingNotes.attach(300)
    meetingNotes.add('one')
    await settle()
    expect(meetingNotes.get().saved).toBe(false)
    main(true)
    meetingNotes.attach(300)
    await settle()
    expect(meetingNotes.get().saved).toBe(true)
  })

  it('gives a meeting its own notes back when its listening starts again', () => {
    main(true)
    meetingNotes.attach(400)
    meetingNotes.add('first')
    meetingNotes.leave()
    meetingNotes.attach(400)
    meetingNotes.add('second')
    expect(sent.at(-1)).toEqual({ startedAt: 400, notes: ['first', 'second'] })
    meetingNotes.remove(0)
    expect(sent.at(-1)).toEqual({ startedAt: 400, notes: ['second'] })
  })
})
