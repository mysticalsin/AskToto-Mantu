import type { MeetingSummary } from '@shared/ipc'

const ASK_AGAIN_MS = 5000

/** The first full read can end without the meeting list: its folder did not answer. Until a list arrives, the
 *  page's own ticks ask again, one question at a time and no closer than five seconds apart. */
export function createMeetingList(
  ask: () => Promise<MeetingSummary[]>,
  show: (list: MeetingSummary[]) => void
): { write(list: MeetingSummary[]): void; firstReadEnded(): void; askIfMissing(): void } {
  let arrived = false
  let due = false
  let asking = false
  let askedAt = 0
  const write = (list: MeetingSummary[]): void => {
    arrived = true
    show(list)
  }
  return {
    write,
    firstReadEnded: () => {
      due = true
    },
    askIfMissing: () => {
      if (!due || arrived || asking || Date.now() - askedAt < ASK_AGAIN_MS) return
      asking = true
      askedAt = Date.now()
      void ask()
        .then((list) => {
          // A full read that answered meanwhile is newer than this.
          if (!arrived) write(list)
        })
        .catch(() => undefined) // still unknown: a later tick asks again
        .finally(() => {
          asking = false
        })
    }
  }
}
