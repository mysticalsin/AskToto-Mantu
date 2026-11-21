/**
 * Who wants to know that a saved meeting was deleted (by the user, the retention sweep or a cancelled import), so data
 * kept elsewhere under that meeting's file name goes with it. A listener's failure never fails a delete.
 */
type MeetingDeletedListener = (file: string) => void

const listeners = new Set<MeetingDeletedListener>()

export function onMeetingDeleted(listener: MeetingDeletedListener): void {
  listeners.add(listener)
}

export function notifyMeetingDeleted(file: string): void {
  for (const listener of listeners) {
    try {
      listener(file)
    } catch {
      // ignored on purpose
    }
  }
}
